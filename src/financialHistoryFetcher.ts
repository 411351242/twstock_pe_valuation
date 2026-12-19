import { fetchWithRetry } from './httpClient.js';
import {
  fetchMopsHistoryForStock,
  getRecentCandidateQuarters,
  hasFreshLatestMopsQuarter,
  isMopsRowUpgraded,
  upsertMopsReportIntoStore,
} from './mopsFetcher.js';
import { ensureMonthlyRevenueHistory } from './revenueFetcher.js';
import { getShareholdingData } from './shareholding.js';
import { AnnualPriceRow, MopsReportRow, store } from './store.js';

const HISTORY_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const lastComprehensiveFetchMs = new Map<string, number>();
const inFlightComprehensive = new Map<string, Promise<void>>();
const peerPrefetchLastMs = new Map<string, number>();
const peerPrefetchActive = new Set<string>();

interface FinMindRow {
  date?: string;
  type?: string;
  value?: number | string;
  max?: number | string;
  min?: number | string;
  close?: number | string;
  Trading_Volume?: number | string;
}

export function parseListedYearsAgo(rawDate?: string | null, now = new Date()): number | null {
  if (!rawDate) return null;
  const digits = String(rawDate).replace(/\D/g, '');
  let year: number;
  let month = 1;
  let day = 1;
  if (digits.length >= 8 && (digits.startsWith('19') || digits.startsWith('20'))) {
    year = parseInt(digits.slice(0, 4), 10);
    month = Math.min(12, Math.max(1, parseInt(digits.slice(4, 6), 10) || 1));
    day = Math.min(28, Math.max(1, parseInt(digits.slice(6, 8), 10) || 1));
  } else if (digits.length === 7) {
    const roc = parseInt(digits.slice(0, 3), 10);
    if (!Number.isFinite(roc) || roc <= 0 || roc > 300) return null;
    year = roc + 1911;
    month = Math.min(12, Math.max(1, parseInt(digits.slice(3, 5), 10) || 1));
    day = Math.min(28, Math.max(1, parseInt(digits.slice(5, 7), 10) || 1));
  } else if (digits.length >= 4) {
    year = parseInt(digits.slice(0, 4), 10);
    if (!Number.isFinite(year) || year < 1950 || year > 2100) return null;
  } else {
    return null;
  }
  const listedMs = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(listedMs)) return null;
  const years = (now.getTime() - listedMs) / (365.25 * 24 * 60 * 60 * 1000);
  return Math.max(0, years);
}

export const DISPLAY_QUARTER_DEPTH = 14;

export function resolveDesiredHistoryDepth(
  stockId: string,
  now = new Date()
): { desiredQuarters: number; fetchQuarters: number; desiredPriceYears: number; listedYears: number | null } {
  const company = store.companies.get(stockId.trim());
  const listedYears = parseListedYearsAgo(company?.listed_date, now);
  if (listedYears !== null && listedYears < 4.0) {
    const monthsListed = Math.max(3, Math.floor(listedYears * 12));
    const desiredQuarters = Math.max(2, Math.min(DISPLAY_QUARTER_DEPTH, Math.floor(monthsListed / 3) + 2));
    const fetchQuarters = Math.min(24, desiredQuarters + 4);
    const desiredPriceYears = Math.max(1, Math.min(6, Math.ceil(listedYears) + 1));
    return { desiredQuarters, fetchQuarters, desiredPriceYears, listedYears };
  }
  const baseFetch = DISPLAY_QUARTER_DEPTH + 4;
  const oldest = getRecentCandidateQuarters(baseFetch, now).at(-1);
  const extraToQ1 = oldest ? oldest.quarter - 1 : 0;
  const fetchQuarters = Math.min(24, baseFetch + extraToQ1);
  return { desiredQuarters: DISPLAY_QUARTER_DEPTH, fetchQuarters, desiredPriceYears: 6, listedYears };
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

async function fetchFinMindDataset(
  dataset: string,
  stockId: string,
  startDate: string
): Promise<FinMindRow[]> {
  const url = `https://api.finmindtrade.com/api/v4/data?dataset=${encodeURIComponent(
    dataset
  )}&data_id=${encodeURIComponent(stockId)}&start_date=${encodeURIComponent(startDate)}`;
  try {
    const resp = await fetchWithRetry(
      url,
      { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' } },
      { timeoutMs: 12000, retries: 1, baseDelayMs: 350, hostKey: 'api.finmindtrade.com' }
    );
    if (!resp.ok) return [];
    const payload = (await resp.json()) as { status?: number; data?: FinMindRow[] };
    return Array.isArray(payload?.data) ? payload.data : [];
  } catch {
    return [];
  }
}

async function backfillMissingQuartersFromFinMind(
  stockId: string,
  missingQuarters: Array<{ year: number; quarter: number }>
): Promise<number> {
  if (!missingQuarters.length) return 0;
  const minYear = Math.min(...missingQuarters.map((q) => q.year));
  const startDate = `${minYear}-01-01`;

  const [isRows, bsRows, cfRows] = await Promise.all([
    fetchFinMindDataset('TaiwanStockFinancialStatements', stockId, startDate),
    fetchFinMindDataset('TaiwanStockBalanceSheet', stockId, startDate),
    fetchFinMindDataset('TaiwanStockCashFlowsStatement', stockId, startDate),
  ]);

  if (!isRows.length && !bsRows.length) return 0;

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

  let added = 0;
  const nowTs = new Date().toISOString().slice(0, 19).replace('T', ' ');
  for (const q of missingQuarters) {
    const key = `${q.year}Q${q.quarter}`;
    const im = isMap.get(key);
    const bm = bsMap.get(key);
    const cm = cfMap.get(key);
    if (!im && !bm) continue;

    const rev = pickK(im, ['Revenue']);
    const gp = pickK(im, ['GrossProfit']);
    const op = pickK(im, ['OperatingIncome']);
    const opex = pickK(im, ['OperatingExpenses']);
    const nonOp = pickK(im, ['TotalNonoperatingIncomeAndExpense']);
    const pretax = pickK(im, ['PreTaxIncome']);
    const ni = pickK(im, ['IncomeAfterTaxes', 'EquityAttributableToOwnersOfParent']);
    const eps = pickRaw(im, ['EPS']);

    if (rev === null && ni === null && pickK(bm, ['TotalAssets']) === null) continue;

    const cfo = pickK(cm, ['CashFlowsFromOperatingActivities', 'NetCashInflowFromOperatingActivities']);
    const cfi = pickK(cm, ['CashProvidedByInvestingActivities']);
    const cff = pickK(cm, ['CashFlowsProvidedFromFinancingActivities']);
    const ppeOut = pickK(cm, ['PropertyAndPlantAndEquipment']);
    const capex = ppeOut !== null ? Math.abs(ppeOut) : null;

    const row: MopsReportRow = {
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
    };

    upsertMopsReportIntoStore(row);
    added += 1;
  }

  return added;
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

  const startYear = Math.max(2015, currentYear - Math.max(5, desiredPriceYears));
  const dailyRows = await fetchFinMindDataset('TaiwanStockPrice', stockId, `${startYear}-01-01`);
  if (!dailyRows.length) return;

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

  if (!byYear.size) return;

  const merged = new Map<number, AnnualPriceRow>(existing.map((r) => [r.year, { ...r }]));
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

  const nextList = Array.from(merged.values())
    .sort((a, b) => b.year - a.year)
    .slice(0, 12);
  store.annualPrices.set(stockId, nextList);
  try {
    store.db.upsertAnnualPrices(nextList);
  } catch (err) {
    console.warn('[DB] Failed to persist expanded annual prices:', (err as Error).message);
  }
}

export function prefetchIndustryPeersIfSparse(industryCode: string, excludeStockId: string): void {
  const code = String(industryCode || '').trim().padStart(2, '0');
  if (!code || peerPrefetchActive.has(code)) return;

  const lastAt = peerPrefetchLastMs.get(code) ?? 0;
  if (Date.now() - lastAt < HISTORY_COOLDOWN_MS) return;

  const peers = Array.from(store.companies.values()).filter(
    (c) => String(c.industry_code || c.ind_code || '').trim().padStart(2, '0') === code
  );
  const upgradedCount = peers.filter((p) => {
    const reps = (store.mopsReports.get(p.stock_id) ?? []).filter(
      (r) => !r.is_estimated && isMopsRowUpgraded(r)
    );
    return reps.length >= 8;
  }).length;

  if (upgradedCount >= 5) return;

  const candidates = peers
    .filter((p) => p.stock_id !== excludeStockId)
    .map((p) => {
      const cp = store.dailyBwibbu.get(p.stock_id)?.close_price ?? 0;
      const cap = cp > 0 && p.shares_outstanding > 0 ? cp * p.shares_outstanding : 0;
      const reps = (store.mopsReports.get(p.stock_id) ?? []).filter(
        (r) => !r.is_estimated && isMopsRowUpgraded(r)
      ).length;
      return { stock_id: p.stock_id, cap, reps };
    })
    .filter((p) => p.reps < 8)
    .sort((a, b) => b.cap - a.cap)
    .slice(0, 5);

  if (!candidates.length) return;

  peerPrefetchActive.add(code);
  peerPrefetchLastMs.set(code, Date.now());
  void (async () => {
    try {
      for (const peer of candidates) {
        try {
          await fetchMopsHistoryForStock(peer.stock_id, 12, false, 2);
        } catch {
          // non-fatal background hydration
        }
      }
      store.bumpBenchmarkVersion();
    } finally {
      peerPrefetchActive.delete(code);
    }
  })();
}

export async function ensureComprehensiveFinancialHistory(
  stockId: string,
  forceRefresh = false,
  opts: { includeShareholding?: boolean } = {}
): Promise<void> {
  const sid = stockId.trim();
  if (!sid) return;
  const includeShareholding = opts.includeShareholding !== false;

  const inFlight = inFlightComprehensive.get(sid);
  if (inFlight) return inFlight;

  const lastAt = lastComprehensiveFetchMs.get(sid) ?? 0;
  const existingMops = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated);
  const upgradedCount = existingMops.filter((r) => isMopsRowUpgraded(r)).length;
  const { desiredQuarters, fetchQuarters, desiredPriceYears, listedYears } = resolveDesiredHistoryDepth(sid);
  const minUpgradedTarget = listedYears !== null && listedYears < 4.0 ? desiredQuarters : fetchQuarters;
  const hasAllDesired =
    upgradedCount >= minUpgradedTarget && hasFreshLatestMopsQuarter(existingMops, minUpgradedTarget);
  const existingPrices = store.annualPrices.get(sid) ?? [];
  const hasShareholding = !includeShareholding || store.shareholding.has(sid);

  if (
    !forceRefresh &&
    hasAllDesired &&
    existingPrices.length >= desiredPriceYears &&
    hasShareholding
  ) {
    const comp = store.companies.get(sid);
    if (comp) {
      prefetchIndustryPeersIfSparse(comp.industry_code || comp.ind_code, sid);
    }
    return;
  }

  if (!forceRefresh && Date.now() - lastAt < HISTORY_COOLDOWN_MS && upgradedCount >= minUpgradedTarget) {
    return;
  }

  const task = (async () => {
    lastComprehensiveFetchMs.set(sid, Date.now());
    try {
      const mopsNeed =
        forceRefresh ||
        upgradedCount < fetchQuarters ||
        !hasFreshLatestMopsQuarter(existingMops, desiredQuarters);

      await Promise.all([
        ensureMonthlyRevenueHistory(sid, forceRefresh),
        mopsNeed ? fetchMopsHistoryForStock(sid, fetchQuarters, forceRefresh, 4) : Promise.resolve(),
        ensureAnnualPriceHistory(sid, desiredPriceYears, forceRefresh),
        includeShareholding && !store.shareholding.has(sid)
          ? getShareholdingData(sid).catch(() => undefined)
          : Promise.resolve(),
      ]);

      // Backfill any quarters still missing from MOPS via FinMind 3-statements
      const candidates = getRecentCandidateQuarters(fetchQuarters);
      const afterMops = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated);
      const stillMissing = candidates.filter(
        (q) => !afterMops.some((r) => r.year === q.year && r.quarter === q.quarter)
      );
      if (stillMissing.length > 0 && afterMops.length < fetchQuarters) {
        await backfillMissingQuartersFromFinMind(sid, stillMissing);
      }

      const comp = store.companies.get(sid);
      if (comp) {
        prefetchIndustryPeersIfSparse(comp.industry_code || comp.ind_code, sid);
      }
    } finally {
      inFlightComprehensive.delete(sid);
    }
  })();

  inFlightComprehensive.set(sid, task);
  return task;
}
