import {
  fetchWithRetry,
  isFinMindBlocked,
  tripFinMindCircuitBreaker,
} from './httpClient.js';
import { MonthlyRevenueRow, store } from './store.js';

export interface FinMindMonthlyRevenueRecord {
  date?: string;
  stock_id?: string;
  revenue?: number | string;
  revenue_month?: number | string;
  revenue_year?: number | string;
}

const inFlightHistoryFetch = new Map<string, Promise<MonthlyRevenueRow[]>>();
let inFlightMopsRevenueFallback: Promise<void> | null = null;

/**
 * 檢查月營收序列是否已包含連續至少 targetCount 個最近月份
 */
export function hasConsecutiveRecentMonths(
  rows: MonthlyRevenueRow[],
  targetCount = 24
): boolean {
  if (rows.length < targetCount) return false;
  const sorted = [...rows].sort((a, b) => (b.year !== a.year ? b.year - a.year : b.month - a.month));
  for (let i = 0; i < targetCount - 1; i++) {
    const cur = sorted[i].year * 12 + sorted[i].month;
    const prev = sorted[i + 1].year * 12 + sorted[i + 1].month;
    if (cur - prev !== 1) return false;
  }
  return true;
}

function ymIndex(year: number, month: number): number {
  return year * 12 + month;
}

function fromYmIndex(idx: number): { year: number; month: number } {
  const year = Math.floor((idx - 1) / 12);
  const month = idx - year * 12;
  return { year, month };
}

/**
 * 將 FinMind TaiwanStockMonthRevenue (單位: 元) 正規化並與既有 TWSE 月營收 (單位: 千元) 合併，
 * 精確計算去年同月營收、年增率 (YoY%)、月增率 (MoM%) 與年度累計營收 (YTD)。
 */
export function normalizeFinMindMonthlyRevenues(
  stockId: string,
  companyName: string,
  finmindRows: FinMindMonthlyRevenueRecord[],
  existingRows: MonthlyRevenueRow[] = []
): MonthlyRevenueRow[] {
  const sid = stockId.trim();
  const byYm = new Map<number, MonthlyRevenueRow>();

  for (const r of existingRows) {
    const yr = Number(r.year);
    const mo = Number(r.month);
    if (!Number.isInteger(yr) || !Number.isInteger(mo) || mo < 1 || mo > 12) continue;
    byYm.set(ymIndex(yr, mo), { ...r });
  }

  // FinMind 營收單位為「元」，轉換為與 TWSE OpenAPI 一致的「千元」
  const finmindByYm = new Map<number, { year: number; month: number; revThousands: number }>();
  for (const raw of finmindRows) {
    const yr = Number(raw.revenue_year);
    const mo = Number(raw.revenue_month);
    const revNtd = Number(raw.revenue);
    if (!Number.isInteger(yr) || yr < 1990 || !Number.isInteger(mo) || mo < 1 || mo > 12) continue;
    if (!Number.isFinite(revNtd) || revNtd < 0) continue;
    finmindByYm.set(ymIndex(yr, mo), {
      year: yr,
      month: mo,
      revThousands: Math.round(revNtd / 1000),
    });
  }

  for (const [idx, fm] of finmindByYm.entries()) {
    if (!byYm.has(idx)) {
      byYm.set(idx, {
        stock_id: sid,
        year: fm.year,
        month: fm.month,
        data_ym: `${fm.year - 1911}${String(fm.month).padStart(2, '0')}`,
        rev_month: fm.revThousands,
        rev_ytd: 0,
        rev_last_year: 0,
        rev_month_ly: 0,
        rev_yoy_pct: 0,
        rev_mom_pct: 0,
        company_name: companyName,
      });
    }
  }

  // 重新補算缺漏的 YoY / MoM / YTD（保留 TWSE OpenAPI 原生欄位若已存在）
  const indices = Array.from(byYm.keys()).sort((a, b) => a - b);
  for (const idx of indices) {
    const row = byYm.get(idx)!;
    const { year, month } = fromYmIndex(idx);

    const lyRow = byYm.get(ymIndex(year - 1, month));
    if ((!row.rev_last_year || row.rev_last_year <= 0) && lyRow && lyRow.rev_month > 0) {
      row.rev_last_year = lyRow.rev_month;
      row.rev_month_ly = lyRow.rev_month;
    }
    if (row.rev_last_year > 0 && row.rev_yoy_pct === 0) {
      row.rev_yoy_pct = ((row.rev_month - row.rev_last_year) / row.rev_last_year) * 100;
    }

    const prevMonthRow = byYm.get(idx - 1);
    if (prevMonthRow && prevMonthRow.rev_month > 0 && row.rev_mom_pct === 0) {
      row.rev_mom_pct = ((row.rev_month - prevMonthRow.rev_month) / prevMonthRow.rev_month) * 100;
    }

    if (!row.rev_ytd || row.rev_ytd <= 0) {
      let allPrevInYearExist = true;
      let ytdSum = 0;
      for (let m = 1; m <= month; m++) {
        const mr = byYm.get(ymIndex(year, m));
        if (!mr) {
          allPrevInYearExist = false;
          break;
        }
        ytdSum += Math.max(0, Number(mr.rev_month) || 0);
      }
      if (allPrevInYearExist && ytdSum > 0) {
        row.rev_ytd = ytdSum;
      }
    }
  }

  return Array.from(byYm.values())
    .sort((a, b) => (b.year !== a.year ? b.year - a.year : b.month - a.month))
    .slice(0, 36);
}

async function runMopsBatchRevenueFallback(months = 36): Promise<void> {
  if (inFlightMopsRevenueFallback) return inFlightMopsRevenueFallback;
  inFlightMopsRevenueFallback = (async () => {
    try {
      const { syncBatchMopsMonthlyRevenues } = await import('./mopsBatchFetcher.js');
      await syncBatchMopsMonthlyRevenues({ months });
    } catch (err) {
      console.warn('[RevenueHistory] MOPS t21sc03 fallback failed:', (err as Error).message);
    } finally {
      inFlightMopsRevenueFallback = null;
    }
  })();
  return inFlightMopsRevenueFallback;
}

/**
 * 確保個股具備至少近 targetMonths 個月真實連續月營收資料：
 * 若 FinMind 正常可用，向 FinMind 查詢近 36 個月；若 FinMind 遭遇 403/429 封鎖或無回傳，
 * 在非批次單檔查詢模式下自動切換為 MOPS 官方 t21sc03 月營收彙總批次補齊（一次覆蓋全市場並持久化）。
 */
export async function ensureMonthlyRevenueHistory(
  stockId: string,
  forceRefresh = false,
  targetMonths = 24,
  opts: { allowMopsBatchFallback?: boolean } = {}
): Promise<MonthlyRevenueRow[]> {
  const sid = stockId.trim();
  const existing = store.monthlyRevenues.get(sid) ?? [];
  const allowFallback = opts.allowMopsBatchFallback !== false;

  if (!forceRefresh && hasConsecutiveRecentMonths(existing, targetMonths)) {
    return existing;
  }

  const inflight = inFlightHistoryFetch.get(sid);
  if (inflight) return inflight;

  const task = (async (): Promise<MonthlyRevenueRow[]> => {
    try {
      if (!isFinMindBlocked()) {
        const startYear = new Date().getFullYear() - 4;
        const startDate = `${startYear}-01-01`;
        const url = `https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockMonthRevenue&data_id=${encodeURIComponent(
          sid
        )}&start_date=${startDate}`;

        const resp = await fetchWithRetry(
          url,
          { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' } },
          { timeoutMs: 10000, retries: 1, baseDelayMs: 300, hostKey: 'api.finmindtrade.com' }
        );
        if (resp.status === 403 || resp.status === 429) {
          tripFinMindCircuitBreaker(20 * 60 * 1000, `HTTP ${resp.status}`);
        } else if (resp.ok) {
          const json = (await resp.json()) as {
            msg?: string;
            status?: number;
            data?: FinMindMonthlyRevenueRecord[];
          };
          if (json?.status === 403 || json?.status === 429) {
            tripFinMindCircuitBreaker(20 * 60 * 1000, json.msg || `status ${json.status}`);
          } else if (Array.isArray(json?.data) && json.data.length > 0) {
            const comp = store.companies.get(sid);
            const cname = comp?.short_name || comp?.company_name || existing[0]?.company_name || '';
            const merged = normalizeFinMindMonthlyRevenues(sid, cname, json.data, existing);
            if (merged.length > existing.length || forceRefresh) {
              store.monthlyRevenues.set(sid, merged);
              store.db.upsertMonthlyRevenues(merged);
              store.bumpBenchmarkVersion();
            }
            return merged;
          }
        }
      }

      if (allowFallback) {
        await runMopsBatchRevenueFallback(Math.max(36, targetMonths + 6));
        return store.monthlyRevenues.get(sid) ?? existing;
      }

      return existing;
    } catch (err) {
      console.warn(`[RevenueHistory] fetch failed for ${sid}:`, (err as Error).message);
      if (allowFallback) {
        await runMopsBatchRevenueFallback(Math.max(36, targetMonths + 6));
        return store.monthlyRevenues.get(sid) ?? existing;
      }
      return existing;
    } finally {
      inFlightHistoryFetch.delete(sid);
    }
  })();

  inFlightHistoryFetch.set(sid, task);
  return task;
}
