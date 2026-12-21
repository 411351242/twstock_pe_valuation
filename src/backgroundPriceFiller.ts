import { parseListedYearsAgo, resolveDesiredHistoryDepth } from './completeness.js';
import {
  fetchTwseFmnptkAllAnnualPrices,
  fetchTwseFmnptkAnnualPricesWithMeta,
} from './financialHistoryFetcher.js';
import { AnnualPriceRow, getCompanyList, store } from './store.js';
import { isMopsBatchRunning, isScannerWorkflowRunning } from './syncCoordinator.js';
import { fetchAnnualPricesViaYfinanceBatch } from './yfinanceFallback.js';

const STARTUP_DELAY_MS = 10_000;
const STEP_INTERVAL_MS = 1_200;
const PAUSE_RETRY_MS = 5_000;
const IDLE_RECHECK_MS = 30 * 60 * 1000;

let startupTimer: NodeJS.Timeout | null = null;
let stepTimer: NodeJS.Timeout | null = null;
let running = false;
let stopRequested = false;
let fmnptkAllCheckedForYear: number | null = null;
const attemptedStockIds = new Set<string>();

function mergeAnnualRows(existing: AnnualPriceRow[], incoming: AnnualPriceRow[]): AnnualPriceRow[] {
  const merged = new Map<number, AnnualPriceRow>(existing.map((r) => [r.year, { ...r }]));
  for (const row of incoming) {
    const cur = merged.get(row.year);
    if (cur) {
      merged.set(row.year, {
        ...cur,
        price_high: Math.max(cur.price_high || 0, row.price_high),
        price_low: cur.price_low > 0 ? Math.min(cur.price_low, row.price_low) : row.price_low,
        avg_close: cur.avg_close > 0 ? cur.avg_close : row.avg_close,
        trade_volume: Math.max(cur.trade_volume || 0, row.trade_volume),
      });
    } else {
      merged.set(row.year, row);
    }
  }
  return Array.from(merged.values())
    .sort((a, b) => b.year - a.year)
    .slice(0, 12);
}

/**
 * 以單一請求抓取 TWSE OpenAPI FMNPTK_ALL，立即補齊全市場最新完整年度（例如 114 年 / 2025）高低均價。
 */
export async function applyFmnptkAllBatch(): Promise<number> {
  const companies = getCompanyList();
  if (!companies.length) return 0;

  const priorYear = new Date().getFullYear() - 1;
  const missingPriorCount = companies.filter((c) => {
    const rows = store.annualPrices.get(c.stock_id) ?? [];
    return !rows.some((r) => r.year === priorYear && r.price_high > 0);
  }).length;

  if (missingPriorCount < 10) {
    fmnptkAllCheckedForYear = priorYear;
    return 0;
  }

  const batchMap = await fetchTwseFmnptkAllAnnualPrices();
  fmnptkAllCheckedForYear = priorYear;
  if (!batchMap.size) return 0;

  const toPersist: AnnualPriceRow[] = [];
  let updatedStocks = 0;

  for (const c of companies) {
    const incoming = batchMap.get(c.stock_id);
    if (!incoming) continue;
    const existing = store.annualPrices.get(c.stock_id) ?? [];
    const nextList = mergeAnnualRows(existing, [incoming]);
    const hadYear = existing.some((r) => r.year === incoming.year && r.price_high > 0);
    if (!hadYear || nextList.length > existing.length) {
      store.annualPrices.set(c.stock_id, nextList);
      toPersist.push(incoming);
      updatedStocks += 1;
    }
  }

  if (toPersist.length > 0) {
    store.db.upsertAnnualPrices(toPersist);
    store.bumpBenchmarkVersion();
  }
  return updatedStocks;
}

/**
 * 找出本地資料庫尚缺歷年年度股價（< minPriceYears 或缺少去年）的個股清單，優先處理自選清單與高市值標的。
 */
export function findStocksNeedingAnnualPrices(excludeIds: Set<string> = new Set()): string[] {
  const companies = getCompanyList();
  if (!companies.length) return [];

  const watchlistIds = new Set(store.db.getWatchlist().map((w) => w.stock_id));
  const priorYear = new Date().getFullYear() - 1;

  const candidates: Array<{ stock_id: string; isWatch: boolean; marketCap: number }> = [];
  for (const c of companies) {
    if (excludeIds.has(c.stock_id)) continue;
    const rows = store.annualPrices.get(c.stock_id) ?? [];
    const depth = resolveDesiredHistoryDepth(c.stock_id);
    const hasPrior = rows.some((r) => r.year === priorYear && r.price_high > 0);
    if (rows.length >= depth.desiredPriceYears && hasPrior) continue;

    const cp = store.dailyBwibbu.get(c.stock_id)?.close_price ?? 0;
    const marketCap = cp > 0 && c.shares_outstanding > 0 ? cp * c.shares_outstanding : 0;
    candidates.push({
      stock_id: c.stock_id,
      isWatch: watchlistIds.has(c.stock_id),
      marketCap,
    });
  }

  candidates.sort((a, b) => {
    if (a.isWatch !== b.isWatch) return a.isWatch ? -1 : 1;
    if (b.marketCap !== a.marketCap) return b.marketCap - a.marketCap;
    return a.stock_id.localeCompare(b.stock_id);
  });

  return candidates.map((x) => x.stock_id);
}

function scheduleNext(delayMs: number): void {
  if (stopRequested || !running) return;
  if (stepTimer) clearTimeout(stepTimer);
  stepTimer = setTimeout(() => {
    void runBackgroundPriceTick();
  }, delayMs);
  stepTimer.unref();
}

async function runBackgroundPriceTick(): Promise<void> {
  if (stopRequested || !running) return;

  // Never contend with active manual full sync, market scan, or TWSE sync
  if (isMopsBatchRunning() || isScannerWorkflowRunning() || store.isSyncing) {
    scheduleNext(PAUSE_RETRY_MS);
    return;
  }

  const companies = getCompanyList();
  if (!companies.length) {
    scheduleNext(PAUSE_RETRY_MS);
    return;
  }

  try {
    const priorYear = new Date().getFullYear() - 1;
    if (fmnptkAllCheckedForYear !== priorYear) {
      const batchUpdated = await applyFmnptkAllBatch();
      if (batchUpdated > 0) {
        console.log(`[BgPriceFiller] FMNPTK_ALL filled ${batchUpdated} stocks for ${priorYear}`);
      }
      scheduleNext(STEP_INTERVAL_MS);
      return;
    }

    const queue = findStocksNeedingAnnualPrices(attemptedStockIds);
    if (!queue.length) {
      store.db.upsertSyncCheckpoint({
        run_key: 'bg_price_filler',
        status: 'completed',
        phase: 'idle',
        phase_label: '背景年度股價預補',
        processed_count: attemptedStockIds.size,
        total_count: attemptedStockIds.size,
        message: '目前全市場年度股價已無待預補標的',
        completed_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      });
      scheduleNext(IDLE_RECHECK_MS);
      return;
    }

    const nextSid = queue[0];
    const nextComp = store.companies.get(nextSid);
    const nextName = nextComp?.short_name || nextComp?.company_name || nextSid;
    attemptedStockIds.add(nextSid);

    const depth = resolveDesiredHistoryDepth(nextSid);
    const twseRes = await fetchTwseFmnptkAnnualPricesWithMeta(nextSid);
    const existing = store.annualPrices.get(nextSid) ?? [];
    let incoming: AnnualPriceRow[] = twseRes.rows;
    let source = twseRes.rows.length > 0 ? 'twse_fmnptk' : '';

    if (incoming.length + existing.length < depth.desiredPriceYears) {
      const yfRes = await fetchAnnualPricesViaYfinanceBatch([nextSid], depth.desiredPriceYears);
      const yfRows = yfRes.rowsByStock.get(nextSid) ?? [];
      if (yfRows.length > 0) {
        incoming = [...incoming, ...yfRows];
        source = source ? `${source}+yfinance` : 'yfinance';
      }
    }

    const nextList = incoming.length > 0 ? mergeAnnualRows(existing, incoming) : existing;
    if (incoming.length > 0 && !stopRequested) {
      store.annualPrices.set(nextSid, nextList);
      store.db.upsertAnnualPrices(nextList);
      store.bumpBenchmarkVersion();
    }

    const hasPriorYearNow = nextList.some((r) => r.year === priorYear && r.price_high > 0);
    const listedYears = parseListedYearsAgo(nextComp?.listed_date);
    if (nextList.length >= depth.minPriceYears && hasPriorYearNow) {
      store.db.upsertStockDataFlag({
        stock_id: nextSid,
        dimension: 'annual_prices',
        reason_code: 'ok',
        source: source || 'twse_fmnptk',
        detail: `已補齊 ${nextList.length} 年年度股價`,
      });
    } else if (twseRes.status === 'timeout') {
      store.db.upsertStockDataFlag({
        stock_id: nextSid,
        dimension: 'annual_prices',
        reason_code: 'transient_timeout',
        source: 'twse_fmnptk',
        detail: twseRes.error || 'TWSE FMNPTK 逾時',
        increment_retry: true,
      });
    } else if (twseRes.status === 'rate_limited') {
      store.db.upsertStockDataFlag({
        stock_id: nextSid,
        dimension: 'annual_prices',
        reason_code: 'rate_limited',
        source: 'twse_fmnptk',
        detail: twseRes.error || 'TWSE 限流',
        increment_retry: true,
      });
    } else if (twseRes.status === 'http_error' || twseRes.status === 'network_error') {
      store.db.upsertStockDataFlag({
        stock_id: nextSid,
        dimension: 'annual_prices',
        reason_code: twseRes.status,
        source: 'twse_fmnptk',
        detail: twseRes.error || 'TWSE 請求失敗',
        increment_retry: true,
      });
    } else if (listedYears !== null && listedYears < 3.5) {
      store.db.upsertStockDataFlag({
        stock_id: nextSid,
        dimension: 'annual_prices',
        reason_code: 'new_listing',
        source: source || 'twse_fmnptk',
        detail: `掛牌約 ${listedYears.toFixed(1)} 年（現有 ${nextList.length} 年）`,
      });
    } else {
      store.db.upsertStockDataFlag({
        stock_id: nextSid,
        dimension: 'annual_prices',
        reason_code: nextList.length <= 1 ? 'no_source_history' : 'partial_data',
        source: source || 'twse_fmnptk',
        detail: twseRes.error || `現有 ${nextList.length}/${depth.minPriceYears} 年年度股價`,
        increment_retry: true,
      });
    }

    if (attemptedStockIds.size % 10 === 0 || queue.length === 1) {
      store.db.upsertSyncCheckpoint({
        run_key: 'bg_price_filler',
        status: queue.length === 1 ? 'completed' : 'running',
        phase: 'bg_annual_prices',
        phase_label: '背景年度股價預補',
        last_stock_id: nextSid,
        last_stock_name: nextName,
        processed_count: attemptedStockIds.size,
        total_count: attemptedStockIds.size + Math.max(0, queue.length - 1),
        message: `已處理 ${attemptedStockIds.size} 檔，剩餘 ${Math.max(0, queue.length - 1)} 檔待預補`,
      });
    }

    if (attemptedStockIds.size % 50 === 0 || queue.length === 1) {
      console.log(
        `[BgPriceFiller] Progress: attempted ${attemptedStockIds.size}, remaining ${Math.max(0, queue.length - 1)}`
      );
    }

    scheduleNext(STEP_INTERVAL_MS);
  } catch (err) {
    console.warn('[BgPriceFiller] Step failed:', (err as Error).message);
    scheduleNext(PAUSE_RETRY_MS);
  }
}

export function startBackgroundAnnualPriceFiller(): void {
  if (running) return;
  running = true;
  stopRequested = false;

  startupTimer = setTimeout(() => {
    void runBackgroundPriceTick();
  }, STARTUP_DELAY_MS);
  startupTimer.unref();
}

export function stopBackgroundAnnualPriceFiller(): void {
  stopRequested = true;
  running = false;
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (stepTimer) {
    clearTimeout(stepTimer);
    stepTimer = null;
  }
}
