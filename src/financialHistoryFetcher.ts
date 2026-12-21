import {
  TARGET_MIN_QUARTERS,
  evaluateStockCompleteness,
  parseListedYearsAgo,
  resolveDesiredHistoryDepth,
} from './completeness.js';
import {
  fetchWithRetry,
  isFinMindBlocked,
  tripFinMindCircuitBreaker,
} from './httpClient.js';
import { getCandidateQuartersForCompany } from './mopsCalendar.js';
import {
  fetchMopsHistoryForStock,
  upsertMopsReportsBatchIntoStore,
} from './mopsFetcher.js';
import { ensureMonthlyRevenueHistory } from './revenueFetcher.js';
import { getShareholdingData } from './shareholding.js';
import { AnnualPriceRow, MopsReportRow, store } from './store.js';
import { fetchAnnualPricesViaYfinanceBatch } from './yfinanceFallback.js';

export { parseListedYearsAgo, resolveDesiredHistoryDepth };
export const DISPLAY_QUARTER_DEPTH = TARGET_MIN_QUARTERS;

const inFlightComprehensive = new Map<string, Promise<{ newlyAddedQuarters: number }>>();

interface FinMindRow {
  date?: string;
  type?: string;
  value?: number | string;
  max?: number | string;
  min?: number | string;
  close?: number | string;
  Trading_Volume?: number | string;
}

function dateToYearQuarter(dateStr: string): { year: number; quarter: number } | null {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return null;
  const quarter = Math.ceil(month / 3);
  return { year, quarter };
}

function parseTwseNum(raw: unknown): number {
  const n = Number(String(raw ?? '').replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : NaN;
}

/**
 * 解析 TWSE 個股歷年股價成交資訊 (/rwd/zh/afterTrading/FMNPTK?stockNo=...&response=json)
 */
export function parseTwseFmnptkPayload(
  stockId: string,
  payload: any
): AnnualPriceRow[] {
  const tables = Array.isArray(payload?.tables) ? payload.tables : [];
  const mainTable = tables.find(
    (t: any) => Array.isArray(t?.fields) && Array.isArray(t?.data) && t.fields.includes('年度')
  );
  const fields: string[] = mainTable?.fields ?? (Array.isArray(payload?.fields) ? payload.fields : []);
  const rows: unknown[][] = mainTable?.data ?? (Array.isArray(payload?.data) ? payload.data : []);
  if (!fields.length || !rows.length) return [];

  const idxYear = fields.indexOf('年度');
  const idxVol = fields.indexOf('成交股數');
  const idxHigh = fields.indexOf('最高價');
  const idxLow = fields.indexOf('最低價');
  const idxAvg = fields.indexOf('收盤平均價');
  if (idxYear < 0 || idxHigh < 0 || idxLow < 0) return [];

  const out: AnnualPriceRow[] = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const rawYr = parseInt(String(r[idxYear] ?? '').replace(/\D/g, ''), 10);
    if (!Number.isInteger(rawYr) || rawYr <= 0) continue;
    const year = rawYr < 1911 ? rawYr + 1911 : rawYr;
    const yearTw = String(year - 1911);
    const hi = parseTwseNum(r[idxHigh]);
    const lo = parseTwseNum(r[idxLow]);
    const avg = idxAvg >= 0 ? parseTwseNum(r[idxAvg]) : hi;
    const vol = idxVol >= 0 ? parseTwseNum(r[idxVol]) : 0;
    if (!Number.isFinite(hi) || !Number.isFinite(lo) || hi <= 0 || lo <= 0) continue;

    out.push({
      stock_id: stockId,
      year,
      year_tw: yearTw,
      price_high: hi,
      price_low: lo,
      avg_close: Number.isFinite(avg) && avg > 0 ? Math.round(avg * 100) / 100 : hi,
      trade_volume: Number.isFinite(vol) && vol > 0 ? Math.round(vol) : 0,
    });
  }

  return out.sort((a, b) => b.year - a.year).slice(0, 12);
}

/**
 * 解析 TWSE OpenAPI 全市場歷年（最新完整年度）個股成交資訊 (/v1/exchangeReport/FMNPTK_ALL)
 * 單一請求即可補齊全體上市公司最新完整年度高低均價與成交量。
 */
export function parseTwseFmnptkAllPayload(payload: unknown): Map<string, AnnualPriceRow> {
  const out = new Map<string, AnnualPriceRow>();
  if (!Array.isArray(payload)) return out;

  for (const item of payload) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const sid = String(rec.Code ?? '').trim();
    if (!/^[A-Za-z0-9]{2,10}$/.test(sid)) continue;
    const rawYr = parseInt(String(rec.Year ?? '').replace(/\D/g, ''), 10);
    if (!Number.isInteger(rawYr) || rawYr <= 0) continue;
    const year = rawYr < 1911 ? rawYr + 1911 : rawYr;
    const hi = parseTwseNum(rec.HighestPrice);
    const lo = parseTwseNum(rec.LowestPrice);
    const avg = parseTwseNum(rec.AvgClosingPrice);
    const vol = parseTwseNum(rec.TradeVolume);
    if (!Number.isFinite(hi) || !Number.isFinite(lo) || hi <= 0 || lo <= 0) continue;

    out.set(sid, {
      stock_id: sid,
      year,
      year_tw: String(year - 1911),
      price_high: hi,
      price_low: lo,
      avg_close: Number.isFinite(avg) && avg > 0 ? Math.round(avg * 100) / 100 : hi,
      trade_volume: Number.isFinite(vol) && vol > 0 ? Math.round(vol) : 0,
    });
  }

  return out;
}

export async function fetchTwseFmnptkAllAnnualPrices(): Promise<Map<string, AnnualPriceRow>> {
  const url = 'https://openapi.twse.com.tw/v1/exchangeReport/FMNPTK_ALL';
  try {
    const resp = await fetchWithRetry(
      url,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) StockValuationBot/1.0',
        },
      },
      { timeoutMs: 25_000, retries: 1, baseDelayMs: 400, hostKey: 'openapi.twse.com.tw' }
    );
    if (!resp.ok) return new Map();
    const json = await resp.json();
    return parseTwseFmnptkAllPayload(json);
  } catch {
    return new Map();
  }
}

export type AnnualPriceFetchStatus =
  | 'ok'
  | 'empty'
  | 'timeout'
  | 'rate_limited'
  | 'http_error'
  | 'network_error';

export interface AnnualPriceFetchResult {
  rows: AnnualPriceRow[];
  status: AnnualPriceFetchStatus;
  httpStatus?: number;
  error?: string;
}

export function classifyFetchError(err: unknown): AnnualPriceFetchStatus {
  const msg = String((err as Error)?.message || err || '').toLowerCase();
  if (msg.includes('timeout') || msg.includes('abort')) return 'timeout';
  if (msg.includes('429') || msg.includes('too many')) return 'rate_limited';
  return 'network_error';
}

export async function fetchTwseFmnptkAnnualPricesWithMeta(
  stockId: string
): Promise<AnnualPriceFetchResult> {
  const url = `https://www.twse.com.tw/rwd/zh/afterTrading/FMNPTK?stockNo=${encodeURIComponent(
    stockId
  )}&response=json`;
  try {
    const resp = await fetchWithRetry(
      url,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) StockValuationBot/1.0',
        },
      },
      { timeoutMs: 18_000, retries: 2, baseDelayMs: 650, maxDelayMs: 5_000, hostKey: 'www.twse.com.tw' }
    );
    if (resp.status === 429 || resp.status === 403) {
      return {
        rows: [],
        status: 'rate_limited',
        httpStatus: resp.status,
        error: `TWSE HTTP ${resp.status}`,
      };
    }
    if (!resp.ok) {
      return {
        rows: [],
        status: 'http_error',
        httpStatus: resp.status,
        error: `TWSE HTTP ${resp.status}`,
      };
    }
    const json = await resp.json();
    if (json?.stat && json.stat !== 'OK') {
      return {
        rows: [],
        status: 'empty',
        error: String(json.stat),
      };
    }
    const rows = parseTwseFmnptkPayload(stockId, json);
    return rows.length > 0
      ? { rows, status: 'ok' }
      : { rows: [], status: 'empty', error: '無年度交易資料' };
  } catch (err) {
    const kind = classifyFetchError(err);
    return {
      rows: [],
      status: kind,
      error: (err as Error)?.message || String(err),
    };
  }
}

export async function fetchTwseFmnptkAnnualPrices(stockId: string): Promise<AnnualPriceRow[]> {
  const res = await fetchTwseFmnptkAnnualPricesWithMeta(stockId);
  return res.rows;
}

async function fetchFinMindDataset(
  dataset: string,
  stockId: string,
  startDate: string
): Promise<FinMindRow[]> {
  if (isFinMindBlocked()) return [];
  const url = `https://api.finmindtrade.com/api/v4/data?dataset=${encodeURIComponent(
    dataset
  )}&data_id=${encodeURIComponent(stockId)}&start_date=${encodeURIComponent(startDate)}`;
  try {
    const resp = await fetchWithRetry(
      url,
      { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' } },
      { timeoutMs: 12000, retries: 1, baseDelayMs: 350, hostKey: 'api.finmindtrade.com' }
    );
    if (resp.status === 403 || resp.status === 429) {
      tripFinMindCircuitBreaker(20 * 60 * 1000, `HTTP ${resp.status}`);
      return [];
    }
    if (!resp.ok) return [];
    const payload = (await resp.json()) as { status?: number; msg?: string; data?: FinMindRow[] };
    if (payload?.status === 403 || payload?.status === 429) {
      tripFinMindCircuitBreaker(20 * 60 * 1000, payload.msg || `status ${payload.status}`);
      return [];
    }
    return Array.isArray(payload?.data) ? payload.data : [];
  } catch {
    return [];
  }
}

async function backfillMissingQuartersFromFinMind(
  stockId: string,
  missingQuarters: Array<{ year: number; quarter: number }>
): Promise<number> {
  if (!missingQuarters.length || isFinMindBlocked()) return 0;
  const minYear = Math.min(...missingQuarters.map((q) => q.year));
  const startDate = `${minYear}-01-01`;

  const [isRows, bsRows, cfRows] = await Promise.all([
    fetchFinMindDataset('TaiwanStockFinancialStatements', stockId, startDate),
    fetchFinMindDataset('TaiwanStockBalanceSheet', stockId, startDate),
    fetchFinMindDataset('TaiwanStockCashFlowsStatement', stockId, startDate),
  ]);

  if (!isRows.length && !bsRows.length && !cfRows.length) return 0;

  const mapByQuarter = (rows: FinMindRow[]) => {
    const out = new Map<string, Map<string, number>>();
    for (const r of rows) {
      const yq = dateToYearQuarter(String(r.date || ''));
      const typ = String(r.type || '').trim();
      const val = Number(r.value);
      if (!yq || !typ || !Number.isFinite(val)) continue;
      const key = `${yq.year}Q${yq.quarter}`;
      const m = out.get(key) ?? new Map<string, number>();
      m.set(typ, val);
      out.set(key, m);
    }
    return out;
  };

  const isMap = mapByQuarter(isRows);
  const bsMap = mapByQuarter(bsRows);
  const cfMap = mapByQuarter(cfRows);

  const pickK = (m: Map<string, number> | undefined, keys: string[]): number | null => {
    if (!m) return null;
    for (const k of keys) {
      const v = m.get(k);
      if (v !== undefined && Number.isFinite(v)) return Math.round(v / 1000);
    }
    return null;
  };
  const pickRaw = (m: Map<string, number> | undefined, keys: string[]): number | null => {
    if (!m) return null;
    for (const k of keys) {
      const v = m.get(k);
      if (v !== undefined && Number.isFinite(v)) return v;
    }
    return null;
  };

  const toPersist: MopsReportRow[] = [];
  const nowTs = new Date().toISOString().slice(0, 19).replace('T', ' ');
  for (const q of missingQuarters) {
    const key = `${q.year}Q${q.quarter}`;
    const im = isMap.get(key);
    const bm = bsMap.get(key);
    const cm = cfMap.get(key);
    if (!im && !bm && !cm) continue;

    const rev = pickK(im, ['Revenue']);
    const gp = pickK(im, ['GrossProfit']);
    const op = pickK(im, ['OperatingIncome']);
    const opex = pickK(im, ['OperatingExpenses']);
    const nonOp = pickK(im, ['TotalNonoperatingIncomeAndExpense']);
    const pretax = pickK(im, ['PreTaxIncome']);
    const ni = pickK(im, ['IncomeAfterTaxes', 'EquityAttributableToOwnersOfParent']);
    const eps = pickRaw(im, ['EPS']);

    if (rev === null && ni === null && pickK(bm, ['TotalAssets']) === null) continue;

    const cfo = pickK(cm, [
      'CashFlowsFromOperatingActivities',
      'CashFlowsFromUsedInOperatingActivities',
      'NetCashInflowFromOperatingActivities',
    ]);
    const cfi = pickK(cm, [
      'CashProvidedByInvestingActivities',
      'CashFlowsFromUsedInInvestingActivities',
      'NetCashFlowsFromUsedInInvestingActivities',
    ]);
    const cff = pickK(cm, [
      'CashFlowsProvidedFromFinancingActivities',
      'CashFlowsFromUsedInFinancingActivities',
      'NetCashFlowsFromUsedInFinancingActivities',
    ]);
    const ppeOut = pickK(cm, [
      'PropertyAndPlantAndEquipment',
      'PurchaseOfPropertyPlantAndEquipment',
      'PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities',
    ]);
    const capex = ppeOut !== null ? Math.abs(ppeOut) : null;

    toPersist.push({
      stock_id: stockId,
      year: q.year,
      quarter: q.quarter,
      revenue: rev,
      gross_profit: gp,
      operating_profit: op,
      net_income: ni,
      eps_basic: eps,
      operating_expenses: opex ?? (gp !== null && op !== null ? gp - op : null),
      selling_expenses: null,
      rd_expenses: null,
      non_op_income_expenses: nonOp ?? (pretax !== null && op !== null ? pretax - op : null),
      pretax_income: pretax ?? (op !== null && nonOp !== null ? op + nonOp : null),
      total_assets: pickK(bm, ['TotalAssets']),
      total_liabilities: pickK(bm, ['Liabilities']),
      total_equity: pickK(bm, ['EquityAttributableToOwnersOfParent', 'Equity']),
      current_assets: pickK(bm, ['CurrentAssets']),
      current_liabilities: pickK(bm, ['CurrentLiabilities']),
      cash_and_equivalents: pickK(bm, ['CashAndCashEquivalents']),
      inventories: pickK(bm, ['Inventories']),
      accounts_receivable: pickK(bm, ['AccountsReceivableNet']),
      accounts_payable: pickK(bm, ['AccountsPayable']),
      bad_debt_allowance: null,
      bad_debt_is_flow: 0,
      fixed_assets: pickK(bm, ['PropertyPlantAndEquipment']),
      share_capital: pickK(bm, ['CapitalStock', 'OrdinaryShare']),
      cfo,
      cfi,
      cff,
      capex,
      fcf: cfo !== null && capex !== null ? cfo - capex : null,
      auditor_opinion: '無保留意見(FinMind補值)',
      is_unqualified_opinion: 1,
      is_estimated: false,
      data_source: 'finmind_statements',
      updated_at: nowTs,
    });
  }

  if (toPersist.length > 0) {
    upsertMopsReportsBatchIntoStore(toPersist);
  }
  return toPersist.length;
}

async function ensureAnnualPriceHistory(
  stockId: string,
  desiredPriceYears: number,
  forceRefresh: boolean
): Promise<void> {
  const existing = store.annualPrices.get(stockId) ?? [];
  const currentYear = new Date().getFullYear();
  const hasCurrentYear = existing.some((r) => r.year === currentYear && r.price_high > 0);
  const hasPriorYear = existing.some((r) => r.year === currentYear - 1 && r.price_high > 0);
  if (!forceRefresh && existing.length >= desiredPriceYears && hasCurrentYear && hasPriorYear) {
    return;
  }

  const merged = new Map<number, AnnualPriceRow>(existing.map((r) => [r.year, { ...r }]));
  const twseRes = await fetchTwseFmnptkAnnualPricesWithMeta(stockId);
  const twseAnnual = twseRes.rows;
  let usedSource = twseAnnual.length > 0 ? 'twse_fmnptk' : '';
  for (const row of twseAnnual) {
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

  // Fallback 1: Python yfinance batch adapter (when installed in runtime)
  let yfRowsCount = 0;
  if (merged.size < desiredPriceYears) {
    const yfRes = await fetchAnnualPricesViaYfinanceBatch([stockId], desiredPriceYears);
    const yfRows = yfRes.rowsByStock.get(stockId) ?? [];
    yfRowsCount = yfRows.length;
    if (yfRows.length > 0) {
      usedSource = usedSource ? `${usedSource}+yfinance` : 'yfinance';
      for (const row of yfRows) {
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
    }
  }

  // Fallback 2: FinMind only if still missing enough years and FinMind isn't blocked
  if (merged.size < desiredPriceYears && !isFinMindBlocked()) {
    const startYear = Math.max(2015, currentYear - Math.max(5, desiredPriceYears));
    const dailyRows = await fetchFinMindDataset('TaiwanStockPrice', stockId, `${startYear}-01-01`);
    if (dailyRows.length) {
      const byYear = new Map<
        number,
        { hi: number; lo: number; closeSum: number; closeCount: number; vol: number }
      >();

      for (const r of dailyRows) {
        const yr = parseInt(String(r.date || '').slice(0, 4), 10);
        if (!Number.isInteger(yr) || yr < 1990) continue;
        const hi = Number(r.max);
        const lo = Number(r.min);
        const close = Number(r.close);
        const vol = Number(r.Trading_Volume ?? 0);
        if (!Number.isFinite(hi) || hi <= 0) continue;

        const acc = byYear.get(yr) ?? {
          hi: -Infinity,
          lo: Infinity,
          closeSum: 0,
          closeCount: 0,
          vol: 0,
        };
        if (hi > acc.hi) acc.hi = hi;
        if (Number.isFinite(lo) && lo > 0 && lo < acc.lo) acc.lo = lo;
        if (Number.isFinite(close) && close > 0) {
          acc.closeSum += close;
          acc.closeCount += 1;
        }
        if (Number.isFinite(vol) && vol > 0) acc.vol += vol;
        byYear.set(yr, acc);
      }

      for (const [yr, agg] of byYear.entries()) {
        const cur = merged.get(yr);
        const avgClose =
          agg.closeCount > 0 ? Math.round((agg.closeSum / agg.closeCount) * 100) / 100 : agg.hi;
        const loVal = Number.isFinite(agg.lo) && agg.lo < Infinity ? agg.lo : agg.hi;
        if (cur) {
          merged.set(yr, {
            ...cur,
            price_high: Math.max(cur.price_high || 0, agg.hi),
            price_low: cur.price_low > 0 ? Math.min(cur.price_low, loVal) : loVal,
            avg_close: cur.avg_close > 0 ? cur.avg_close : avgClose,
            trade_volume: Math.max(cur.trade_volume || 0, Math.round(agg.vol)),
          });
        } else {
          merged.set(yr, {
            stock_id: stockId,
            year: yr,
            year_tw: String(yr - 1911),
            price_high: agg.hi,
            price_low: loVal,
            avg_close: avgClose,
            trade_volume: Math.round(agg.vol),
          });
        }
      }
    }
  }

  const finalRows = Array.from(merged.values())
    .sort((a, b) => b.year - a.year)
    .slice(0, 12);
  if (merged.size > existing.length || twseAnnual.length > 0 || yfRowsCount > 0) {
    store.annualPrices.set(stockId, finalRows);
    store.db.upsertAnnualPrices(finalRows);
    store.bumpBenchmarkVersion();
  }

  // Record explicit per-stock annual_prices status flag in SQLite
  const comp = store.companies.get(stockId) ?? null;
  const listedYears = parseListedYearsAgo(comp?.listed_date);
  const depth = resolveDesiredHistoryDepth(stockId);
  const hasPriorYearNow = finalRows.some((r) => r.year === currentYear - 1 && r.price_high > 0);
  if (finalRows.length >= depth.minPriceYears && hasPriorYearNow) {
    store.db.upsertStockDataFlag({
      stock_id: stockId,
      dimension: 'annual_prices',
      reason_code: 'ok',
      source: usedSource || 'twse_fmnptk',
      detail: `已達 ${finalRows.length} 年年度股價`,
    });
  } else if (twseRes.status === 'timeout') {
    store.db.upsertStockDataFlag({
      stock_id: stockId,
      dimension: 'annual_prices',
      reason_code: 'transient_timeout',
      source: 'twse_fmnptk',
      detail: twseRes.error || 'TWSE FMNPTK 逾時',
      increment_retry: true,
    });
  } else if (twseRes.status === 'rate_limited') {
    store.db.upsertStockDataFlag({
      stock_id: stockId,
      dimension: 'annual_prices',
      reason_code: 'rate_limited',
      source: 'twse_fmnptk',
      detail: twseRes.error || 'TWSE 限流',
      increment_retry: true,
    });
  } else if (twseRes.status === 'http_error' || twseRes.status === 'network_error') {
    store.db.upsertStockDataFlag({
      stock_id: stockId,
      dimension: 'annual_prices',
      reason_code: twseRes.status,
      source: 'twse_fmnptk',
      detail: twseRes.error || 'TWSE 請求失敗',
      increment_retry: true,
    });
  } else if (listedYears !== null && listedYears < 3.5) {
    store.db.upsertStockDataFlag({
      stock_id: stockId,
      dimension: 'annual_prices',
      reason_code: 'new_listing',
      source: usedSource || 'twse_fmnptk',
      detail: `掛牌約 ${listedYears.toFixed(1)} 年（現有 ${finalRows.length} 年）`,
    });
  } else {
    store.db.upsertStockDataFlag({
      stock_id: stockId,
      dimension: 'annual_prices',
      reason_code: finalRows.length <= 1 ? 'no_source_history' : 'partial_data',
      source: usedSource || 'twse_fmnptk',
      detail: twseRes.error || `現有 ${finalRows.length}/${depth.minPriceYears} 年年度股價`,
      increment_retry: true,
    });
  }
}

function withStockTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timeout (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function ensureComprehensiveFinancialHistory(
  stockId: string,
  forceRefresh = false,
  opts: { includeShareholding?: boolean; batchMode?: boolean } = {}
): Promise<{ newlyAddedQuarters: number }> {
  const sid = stockId.trim();
  if (!sid) return { newlyAddedQuarters: 0 };
  const includeShareholding = opts.includeShareholding !== false;
  const batchMode = Boolean(opts.batchMode);

  const inFlight = inFlightComprehensive.get(sid);
  if (inFlight) return inFlight;

  const completeness = evaluateStockCompleteness(sid);
  const hasShareholding = !includeShareholding || store.shareholding.has(sid);
  const existingReports = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated);
  const needsSingleStockIxbrlUpgrade =
    !batchMode && existingReports.slice(0, 8).some((r) => r.data_source !== 'mops_ixbrl');

  if (!forceRefresh && completeness.complete && hasShareholding && !needsSingleStockIxbrlUpgrade) {
    return { newlyAddedQuarters: 0 };
  }

  const comp = store.companies.get(sid) ?? null;
  const depth = resolveDesiredHistoryDepth(sid);

  const runSync = async (): Promise<{ newlyAddedQuarters: number }> => {
    let newlyAddedQuarters = 0;

    const needFinancials =
      forceRefresh ||
      !completeness.metrics.has_latest_quarter ||
      completeness.metrics.mops_quarters < depth.minQuarters ||
      completeness.metrics.cfo_quarters < depth.minQuarters ||
      needsSingleStockIxbrlUpgrade;

    const needRevenue =
      forceRefresh || completeness.metrics.revenue_months < depth.minRevenueMonths;
    const needPrices =
      forceRefresh || completeness.metrics.annual_price_years < depth.desiredPriceYears;

    // In batch mode, summary 3-statements are sufficient; in single-stock view, upgrade recent 12 quarters to iXBRL details
    const mopsTargetQuarters = batchMode
      ? depth.fetchQuarters
      : Math.min(12, depth.fetchQuarters);

    const mopsPromise = needFinancials
      ? fetchMopsHistoryForStock(
          sid,
          mopsTargetQuarters,
          forceRefresh,
          batchMode ? 2 : 4,
          new Date(),
          !batchMode
        ).then((r) => {
          newlyAddedQuarters += r.newlyAdded;
        })
      : Promise.resolve();

    await Promise.all([
      needRevenue
        ? ensureMonthlyRevenueHistory(sid, forceRefresh, depth.minRevenueMonths, {
            allowMopsBatchFallback: !batchMode,
          })
        : Promise.resolve(),
      mopsPromise,
      needPrices
        ? ensureAnnualPriceHistory(sid, depth.desiredPriceYears, forceRefresh)
        : Promise.resolve(),
      includeShareholding && (!store.shareholding.has(sid) || forceRefresh)
        ? getShareholdingData(sid, forceRefresh).catch(() => undefined)
        : Promise.resolve(),
    ]);

    // Fill any remaining past-deadline gaps via FinMind ONLY if FinMind is not rate-limited
    if (!isFinMindBlocked()) {
      const candidates = getCandidateQuartersForCompany(depth.fetchQuarters, new Date(), comp).filter(
        (q) => q.phase === 'past_deadline'
      );
      const afterMops = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated);
      const stillMissing = candidates.filter(
        (q) =>
          !afterMops.some(
            (r) =>
              r.year === q.year && r.quarter === q.quarter && r.cfo !== null && r.cfo !== undefined
          )
      );
      if (stillMissing.length > 0 && (afterMops.length < depth.fetchQuarters || !completeness.complete)) {
        const fmAdded = await backfillMissingQuartersFromFinMind(sid, stillMissing);
        newlyAddedQuarters += fmAdded;
      }
    }

    return { newlyAddedQuarters };
  };

  const task = (batchMode ? withStockTimeout(runSync(), 35_000, `sync:${sid}`) : runSync()).finally(
    () => {
      inFlightComprehensive.delete(sid);
    }
  );

  inFlightComprehensive.set(sid, task);
  return task;
}
