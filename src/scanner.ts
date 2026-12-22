import { evaluateStockCompleteness } from './completeness.js';
import { isMopsBatchRunning, setScannerWorkflowRunning } from './syncCoordinator.js';
import { getCompanyList, store } from './store.js';
import { RR_THRESHOLD, peValuation } from './valuationEngine.js';

export const SCAN_MARKET = 'TWSE';
export const SCAN_SCHEMA_VERSION = 3;
export const SCAN_DB_CONSECUTIVE_FAIL_LIMIT = 5;
export const SCAN_BATCH_TIMEOUT_MS = 2 * 60 * 1000; // 2 min local DB scan guard

export type ScanSortBy =
  | 'best_risk_reward'
  | 'risk_reward_con'
  | 'risk_reward_sta'
  | 'revenue_growth_rate'
  | 'avg_net_margin'
  | 'eps_this_year'
  | 'eps_next_year'
  | 'price_current'
  | 'price_lower_con'
  | 'upside_best'
  | 'downside_best'
  | 'div_yield'
  | 'warnings_count'
  | 'cash_div'
  | 'stock_id'
  | 'tier';

export type ScanErrorCode =
  | 'INVALID_BENCHMARK_DATE'
  | 'DB_FAILURE_LIMIT'
  | 'BATCH_TIMEOUT'
  | 'SYNC_IN_PROGRESS'
  | 'INTERNAL_ERROR';

export interface ScanFilterOptions {
  rr_threshold?: number;
  industry?: string;
  tier?: string;
  mode?: 'ALL' | 'PE' | 'PB';
  min_growth?: number | null;
  min_margin?: number | null;
  min_yield?: number | null;
  search?: string;
  sort_by?: ScanSortBy;
  sort_dir?: 'asc' | 'desc';
  include_pb?: boolean;
  stock_ids?: string[];
  target_mode?: 'all' | 'custom' | 'db_only';
}

export interface MissingScanStock {
  stock_id: string;
  company_name: string;
  industry: string;
  industry_code: string;
  missing_fields: string[];
}

export interface ScanCoverageSummary {
  total_targets: number;
  complete_count: number;
  evaluated_count: number;
  skipped_count: number;
  missing_count: number;
  coverage_pct: number;
}

export interface ScanState {
  is_scanning: boolean;
  db_only: boolean;
  market: string;
  benchmark_date: string | null;
  total: number;
  current: number;
  percent: number;
  current_stock: string;
  current_name: string;
  passed_count: number;
  complete_count: number;
  skipped_count: number;
  missing_count: number;
  missing_ratio: number;
  coverage_summary: ScanCoverageSummary;
  missing_stocks: MissingScanStock[];
  status_text: string;
  step: number;
  results: Record<string, unknown>[];
  total_scanned: number;
  evaluated_count: number;
  cache_hit: boolean;
  data_version: number;
  include_pb: boolean;
  duration_ms: number;
  aborted: boolean;
  abort_reason: string | null;
  error_code: ScanErrorCode | null;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export interface ScanBatchDependencies {
  getTargets?: (includePb: boolean) => Array<{
    stock_id: string;
    short_name?: string;
    company_name: string;
    industry_name: string;
    industry_code: string;
    shares_outstanding?: number | null;
  }>;
  getBenchmarkDate?: () => string;
  getPrevBenchmarkDate?: () => string | null;
  setLastBenchmarkDate?: (ymd: string) => void;
  isStockComplete?: (stockId: string) => boolean;
  checkCompleteness?: (stockId: string) => { complete: boolean; missing_fields: string[] };
  evaluateStock?: (params: {
    stock_id: string;
    shares_outstanding: number | null;
    allow_pb_mode: boolean;
  }) => Record<string, unknown>;
  nowMs?: () => number;
  dbConsecutiveFailLimit?: number;
  batchTimeoutMs?: number;
  dataVersion?: number;
  updateGlobalState?: boolean;
}

export interface ScanRunResult {
  market: string;
  db_only: boolean;
  benchmark_date: string | null;
  total_scanned: number;
  total_passed: number;
  complete_count: number;
  evaluated_count: number;
  skipped_count: number;
  missing_count: number;
  missing_ratio: number;
  coverage_summary: ScanCoverageSummary;
  missing_stocks: MissingScanStock[];
  cache_hit: boolean;
  data_version: number;
  duration_ms: number;
  computed_at: string;
  aborted: boolean;
  abort_reason: string | null;
  error_code: ScanErrorCode | null;
  results: Record<string, unknown>[];
}

const inFlightScans = new Map<string, Promise<ScanRunResult>>();
let latestScanEvaluatedRows: Record<string, unknown>[] = [];

function emptyCoverage(): ScanCoverageSummary {
  return {
    total_targets: 0,
    complete_count: 0,
    evaluated_count: 0,
    skipped_count: 0,
    missing_count: 0,
    coverage_pct: 0,
  };
}

export const scanState: ScanState = {
  is_scanning: false,
  db_only: true,
  market: SCAN_MARKET,
  benchmark_date: null,
  total: 0,
  current: 0,
  percent: 0.0,
  current_stock: '',
  current_name: '',
  passed_count: 0,
  complete_count: 0,
  skipped_count: 0,
  missing_count: 0,
  missing_ratio: 0,
  coverage_summary: emptyCoverage(),
  missing_stocks: [],
  status_text: '就緒',
  step: 0,
  results: [],
  total_scanned: 0,
  evaluated_count: 0,
  cache_hit: false,
  data_version: store.dataVersion,
  include_pb: false,
  duration_ms: 0,
  aborted: false,
  abort_reason: null,
  error_code: null,
  error: null,
  started_at: null,
  completed_at: null,
};

function nowIso(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function formatYmdIso(ymd: string): string {
  if (!/^\d{8}$/.test(ymd)) return ymd;
  return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
}

function roundTo(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function modeToken(includePb: boolean): string {
  return includePb ? 'ALL' : 'PE';
}

export function validateBenchmarkDate(
  rawDate: string | null | undefined,
  prevDate?: string | null,
  nowMs = Date.now()
): { valid: boolean; ymd: string; iso: string; reason?: string } {
  const digits = String(rawDate ?? '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(digits)) {
    return {
      valid: false,
      ymd: '',
      iso: '',
      reason: rawDate
        ? `基準日格式異常（${rawDate}）`
        : '尚無有效收盤基準日，請先執行「資料同步」',
    };
  }
  const y = Number(digits.slice(0, 4));
  const m = Number(digits.slice(4, 6));
  const d = Number(digits.slice(6, 8));
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { valid: false, ymd: '', iso: '', reason: `基準日非有效日期（${digits}）` };
  }
  // Allow +1 day tolerance for UTC/Asia-Taipei timezone difference
  if (dt.getTime() > nowMs + 24 * 60 * 60 * 1000) {
    return { valid: false, ymd: '', iso: '', reason: `基準日為未來日期（${formatYmdIso(digits)}）` };
  }
  const prevDigits = String(prevDate ?? '').replace(/\D/g, '');
  if (/^\d{8}$/.test(prevDigits) && digits < prevDigits) {
    return {
      valid: false,
      ymd: '',
      iso: '',
      reason: `基準日倒退（${formatYmdIso(digits)} < ${formatYmdIso(prevDigits)}）`,
    };
  }
  return { valid: true, ymd: digits, iso: formatYmdIso(digits) };
}

function getCurrentBenchmarkDateFromStore(): string {
  if (/^\d{8}$/.test(store.lastQuoteDate || '')) return store.lastQuoteDate;
  let maxDate = '';
  for (const row of store.dailyBwibbu.values()) {
    const d = String(row.date ?? '').replace(/\D/g, '');
    if (/^\d{8}$/.test(d) && d > maxDate) maxDate = d;
  }
  return maxDate;
}

function getPreviousBenchmarkDateFromDb(): string | null {
  try {
    const v = store.db.getMeta('scan_last_benchmark_date');
    return v && /^\d{8}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

function saveLastBenchmarkDateToDb(ymd: string): void {
  store.db.setMeta('scan_last_benchmark_date', ymd);
}

/**
 * 單一真實判斷標準（與資料同步共用 completeness.ts）
 */
export function isStockValuationDataComplete(stockId: string): boolean {
  return evaluateStockCompleteness(stockId).complete;
}

function buildSummaryRow(r: Record<string, unknown>, industryCode: string): Record<string, unknown> {
  const rrc = (r.rr_conservative as Record<string, number>) ?? {};
  const rrs = (r.rr_static_pe as Record<string, number>) ?? {};
  const con = (r.price_range_conservative as Record<string, number>) ?? {};
  const sta = (r.price_range_static_pe as Record<string, number>) ?? {};
  const cls = (r.classification as Record<string, unknown>) ?? {};

  const rrCon = Number(rrc.risk_reward ?? 0);
  const rrSta = Number(rrs.risk_reward ?? 0);
  const winScenario =
    r.winning_scenario === 'static_pe' || rrSta > rrCon ? 'static_pe' : 'conservative';
  const rrWin = (r.rr_winning as Record<string, number>) ?? (winScenario === 'static_pe' ? rrs : rrc);
  const bestRr = Math.max(rrCon, rrSta);

  const epsCy = Number(r.eps_this_year ?? 0);
  const epsNy = Number(r.eps_next_year ?? 0);
  const growthPct = roundTo(Number(r.revenue_growth_rate ?? 0) * 100, 2);
  const avgMarginPct =
    typeof r.avg_net_margin === 'number' && Number.isFinite(r.avg_net_margin)
      ? roundTo(r.avg_net_margin * 100, 2)
      : 0.0;
  const valMode = r.valuation_mode === 'PB' ? 'PB' : 'PE';
  const clsTier = Number(cls.tier ?? 0);
  const clsLabel = String(cls.label ?? '');
  const qualityWarnings = Array.isArray(r.quality_warnings) ? r.quality_warnings : [];
  const warningsCount = Number(r.warnings_count ?? 0);

  const priceCurrent = Number(r.price_current ?? 0);
  const cashDiv = Number(r.cash_div ?? 0);
  const divYield = priceCurrent > 0 && Number.isFinite(cashDiv)
    ? roundTo((cashDiv / priceCurrent) * 100, 2)
    : 0;

  return {
    stock_id: r.stock_id,
    company_name: r.company_name ?? '',
    industry: r.industry ?? '',
    industry_code: industryCode,
    valuation_mode: valMode,
    benchmark_source: r.benchmark_source ?? 'dynamic_market',
    revenue_est_method: r.revenue_est_method ?? 'seasonal_adjusted',
    growth_window_type: r.growth_window_type ?? 'prior_year_6m',
    dividend_status: r.dividend_status ?? 'none',
    price_current: r.price_current ?? 0,
    pb_current: r.pb_current ?? null,
    cash_div: r.cash_div ?? 0,
    div_yield: divYield,
    eps_this_year: roundTo(epsCy, 2),
    eps_next_year: roundTo(epsNy, 2),
    revenue_growth_rate: growthPct,
    avg_net_margin: avgMarginPct,
    price_upper_con: roundTo(Number(con.price_upper ?? 0), 1),
    price_lower_con: roundTo(Number(con.price_lower ?? 0), 1),
    price_upper_sta: roundTo(Number(sta.price_upper ?? 0), 1),
    price_lower_sta: roundTo(Number(sta.price_lower ?? 0), 1),
    risk_reward_con: roundTo(rrCon, 2),
    risk_reward_sta: roundTo(rrSta, 2),
    best_risk_reward: roundTo(bestRr, 2),
    winning_scenario: winScenario,
    upside_con: roundTo(Number(rrc.upside ?? 0) * 100, 2),
    downside_con: roundTo(Number(rrc.downside ?? 0) * 100, 2),
    upside_sta: roundTo(Number(rrs.upside ?? 0) * 100, 2),
    downside_sta: roundTo(Number(rrs.downside ?? 0) * 100, 2),
    upside_best: roundTo(Number(rrWin.upside ?? 0) * 100, 2),
    downside_best: roundTo(Number(rrWin.downside ?? 0) * 100, 2),
    warnings_count: warningsCount,
    quality_warnings: qualityWarnings,
    tier: clsTier,
    core_failed_count: Number(cls.core_failed_count ?? 0),
    minor_failed_count: Number(cls.minor_failed_count ?? 0),
    na_count: Number(cls.na_count ?? 0),
    classification: cls,

    股票代號: r.stock_id,
    公司名稱: r.company_name ?? '',
    產業別: r.industry ?? '',
    估值模式: valMode,
    目前股價: r.price_current ?? 0,
    現金股利: r.cash_div ?? 0,
    '殖利率(%)': divYield,
    '參考價（保守）': rrc.ref_price ?? 0,
    今年預估EPS: roundTo(epsCy, 2),
    明年預估EPS: roundTo(epsNy, 2),
    '營收成長率(%)': growthPct,
    '平均淨利率(%)': avgMarginPct,
    '股價上限（保守）': roundTo(Number(con.price_upper ?? 0), 1),
    '股價下限（保守）': roundTo(Number(con.price_lower ?? 0), 1),
    '股價上限（不動）': roundTo(Number(sta.price_upper ?? 0), 1),
    '股價下限（不動）': roundTo(Number(sta.price_lower ?? 0), 1),
    '向上空間（保守）': roundTo(Number(rrc.upside ?? 0) * 100, 2),
    '向下空間（保守）': roundTo(Number(rrc.downside ?? 0) * 100, 2),
    '盈虧比（保守）': roundTo(rrCon, 2),
    '盈虧比（不動）': roundTo(rrSta, 2),
    盈虧比: roundTo(bestRr, 2),
    最佳盈虧比: roundTo(bestRr, 2),
    分類: clsLabel,
    分類等級: clsTier,
    核心未過數: Number(cls.core_failed_count ?? 0),
    小瑕疵數: Number(cls.minor_failed_count ?? 0),
    NA項數: Number(cls.na_count ?? 0),
  };
}

export function filterAndSortScanResults(
  rows: Record<string, unknown>[],
  opts: ScanFilterOptions = {}
): Record<string, unknown>[] {
  const rrThreshold = Number.isFinite(Number(opts.rr_threshold))
    ? Number(opts.rr_threshold)
    : RR_THRESHOLD;
  const indFilter = String(opts.industry ?? '').trim();
  const modeFilter = String(opts.mode ?? 'ALL').toUpperCase();
  const searchFilter = String(opts.search ?? '').trim().toLowerCase();
  const minGrowth =
    opts.min_growth !== null && opts.min_growth !== undefined && Number.isFinite(Number(opts.min_growth))
      ? Number(opts.min_growth)
      : null;
  const minMargin =
    opts.min_margin !== null && opts.min_margin !== undefined && Number.isFinite(Number(opts.min_margin))
      ? Number(opts.min_margin)
      : null;
  const minYield =
    opts.min_yield !== null && opts.min_yield !== undefined && Number.isFinite(Number(opts.min_yield))
      ? Number(opts.min_yield)
      : null;
  const stockIdSet =
    Array.isArray(opts.stock_ids) && opts.stock_ids.length > 0
      ? new Set(opts.stock_ids.map((s) => String(s).trim()).filter(Boolean))
      : null;

  const allowedTiers = new Set(
    String(opts.tier ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .map(Number)
  );

  const filtered = rows.filter((r) => {
    const rr = Number(r.best_risk_reward ?? r['最佳盈虧比'] ?? 0);
    if (rr < rrThreshold) return false;

    if (stockIdSet) {
      const sid = String(r.stock_id ?? r['股票代號'] ?? '').trim();
      if (!stockIdSet.has(sid)) return false;
    }

    if (modeFilter === 'PE' || modeFilter === 'PB') {
      const m = String(r.valuation_mode ?? r['估值模式'] ?? 'PE').toUpperCase();
      if (m !== modeFilter) return false;
    } else if (opts.include_pb === false) {
      const m = String(r.valuation_mode ?? r['估值模式'] ?? 'PE').toUpperCase();
      if (m === 'PB') return false;
    }

    if (indFilter && indFilter !== 'ALL') {
      const indCode = String(r.industry_code ?? '');
      const indName = String(r.industry ?? r['產業別'] ?? '');
      if (indCode !== indFilter && !indName.includes(indFilter)) return false;
    }

    if (allowedTiers.size > 0) {
      const t = Number(r.tier ?? r['分類等級'] ?? 0);
      if (!allowedTiers.has(t)) return false;
    }

    if (minGrowth !== null) {
      const g = Number(r.revenue_growth_rate ?? r['營收成長率(%)'] ?? -999);
      if (g < minGrowth) return false;
    }

    if (minMargin !== null) {
      const m = Number(r.avg_net_margin ?? r['平均淨利率(%)'] ?? -999);
      if (m < minMargin) return false;
    }

    if (minYield !== null) {
      const rawYield = r.div_yield ?? r['殖利率(%)'];
      const pCur = Number(r.price_current ?? r['目前股價'] ?? 0);
      const cDiv = Number(r.cash_div ?? r['現金股利'] ?? 0);
      const dy =
        rawYield !== undefined && rawYield !== null && Number.isFinite(Number(rawYield))
          ? Number(rawYield)
          : pCur > 0
          ? (cDiv / pCur) * 100
          : 0;
      if (dy < minYield) return false;
    }

    if (searchFilter) {
      const sid = String(r.stock_id ?? r['股票代號'] ?? '').toLowerCase();
      const name = String(r.company_name ?? r['公司名稱'] ?? '').toLowerCase();
      const ind = String(r.industry ?? r['產業別'] ?? '').toLowerCase();
      if (!sid.includes(searchFilter) && !name.includes(searchFilter) && !ind.includes(searchFilter)) {
        return false;
      }
    }

    return true;
  });

  const sortBy = opts.sort_by ?? 'best_risk_reward';
  const sortDir = opts.sort_dir === 'asc' ? 1 : -1;

  filtered.sort((a, b) => {
    if (sortBy === 'stock_id') {
      const sa = String(a.stock_id ?? '');
      const sb = String(b.stock_id ?? '');
      return sa.localeCompare(sb) * sortDir;
    }
    const va = Number(a[sortBy] ?? 0);
    const vb = Number(b[sortBy] ?? 0);
    if (va !== vb) return (va - vb) * sortDir;
    return Number(b.best_risk_reward ?? 0) - Number(a.best_risk_reward ?? 0);
  });

  return filtered;
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : '';
  }
  let s = String(val);
  const trimmedStart = s.trimStart();
  const isNumericString = /^-?\d+(\.\d+)?$/.test(trimmedStart);
  if (
    !isNumericString &&
    trimmedStart.length > 0 &&
    ['=', '+', '-', '@', '\t', '\r'].includes(trimmedStart[0])
  ) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatScanResultsCsv(rows: Record<string, unknown>[]): string {
  const headers = [
    '股票代號',
    '公司名稱',
    '產業別',
    '估值模式',
    '目前股價',
    '現金股利',
    '殖利率(%)',
    '今年預估EPS',
    '明年預估EPS',
    '營收成長率(%)',
    '平均淨利率(%)',
    '保守股價下限',
    '保守股價上限',
    '不動股價下限',
    '不動股價上限',
    '保守盈虧比',
    '不動盈虧比',
    '最佳盈虧比',
    '分類',
    '分類等級',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const r of rows) {
    const line = [
      r.stock_id ?? r['股票代號'],
      r.company_name ?? r['公司名稱'],
      r.industry ?? r['產業別'],
      r.valuation_mode ?? r['估值模式'] ?? 'PE',
      r.price_current ?? r['目前股價'],
      r.cash_div ?? r['現金股利'],
      r.div_yield ?? r['殖利率(%)'],
      r.eps_this_year ?? r['今年預估EPS'],
      r.eps_next_year ?? r['明年預估EPS'],
      r.revenue_growth_rate ?? r['營收成長率(%)'],
      r.avg_net_margin ?? r['平均淨利率(%)'],
      r.price_lower_con ?? r['股價下限（保守）'],
      r.price_upper_con ?? r['股價上限（保守）'],
      r.price_lower_sta ?? r['股價下限（不動）'],
      r.price_upper_sta ?? r['股價上限（不動）'],
      r.risk_reward_con ?? r['盈虧比（保守）'],
      r.risk_reward_sta ?? r['盈虧比（不動）'],
      r.best_risk_reward ?? r['最佳盈虧比'],
      r['分類'] ?? (r.classification as Record<string, unknown>)?.label ?? '',
      r.tier ?? r['分類等級'] ?? '',
    ];
    lines.push(line.map(escapeCsvCell).join(','));
  }

  return '\uFEFF' + lines.join('\r\n');
}

export function getLatestScanEvaluatedRows(): Record<string, unknown>[] {
  return [...latestScanEvaluatedRows];
}

export function getScanStatus(filterOpts?: ScanFilterOptions): ScanState & { mops_sync_running: boolean } {
  if (filterOpts && !scanState.is_scanning && !scanState.aborted && scanState.completed_at) {
    const filtered = filterAndSortScanResults(latestScanEvaluatedRows, filterOpts);
    return {
      ...scanState,
      mops_sync_running: isMopsBatchRunning(),
      passed_count: filtered.length,
      results: filtered,
      missing_stocks: [...scanState.missing_stocks],
    };
  }

  return {
    ...scanState,
    mops_sync_running: isMopsBatchRunning(),
    results: [...scanState.results],
    missing_stocks: [...scanState.missing_stocks],
  };
}

export function isScannerRunning(): boolean {
  return scanState.is_scanning;
}

class ScanAbortError extends Error {
  code: ScanErrorCode;
  constructor(code: ScanErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function isDbError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? '').toLowerCase();
  return (
    msg.includes('sqlite') ||
    msg.includes('database') ||
    msg.includes('disk') ||
    msg.includes('sql') ||
    msg.includes('busy') ||
    msg.includes('locked') ||
    msg.includes('readonly')
  );
}

/**
 * 純本地資料庫市場掃描（Zero External Fetch / Zero Cache）：
 * - 嚴禁在掃描過程中發起任何對外 HTTP 請求或自動補抓資料
 * - 直接讀取本地 twstock.sqlite 資料表執行完整性檢核、估值計算與盈虧比排序
 * - 若 DB 僅有部分個股完整，仍完成已完整標的之估值與排序，並詳列缺漏個股及缺漏欄位清單
 */
export async function executeStrictMarketScan(
  opts: ScanFilterOptions = {},
  deps: ScanBatchDependencies = {}
): Promise<ScanRunResult> {
  const includePb = Boolean(opts.include_pb);
  const rrThreshold = Number.isFinite(Number(opts.rr_threshold))
    ? Number(opts.rr_threshold)
    : RR_THRESHOLD;

  const nowFn = deps.nowMs ?? (() => Date.now());
  const dbFailLimit = deps.dbConsecutiveFailLimit ?? SCAN_DB_CONSECUTIVE_FAIL_LIMIT;
  const timeoutMs = deps.batchTimeoutMs ?? SCAN_BATCH_TIMEOUT_MS;
  const dataVersion = deps.dataVersion ?? store.dataVersion;
  const shouldUpdateGlobal = deps.updateGlobalState ?? !deps.getTargets;

  const getTargetsFn = deps.getTargets ?? ((pb) => getCompanyList(pb));
  const getBenchFn = deps.getBenchmarkDate ?? getCurrentBenchmarkDateFromStore;
  const getPrevBenchFn = deps.getPrevBenchmarkDate ?? getPreviousBenchmarkDateFromDb;
  const setLastBenchFn = deps.setLastBenchmarkDate ?? saveLastBenchmarkDateToDb;
  const checkCompletenessFn =
    deps.checkCompleteness ??
    (deps.isStockComplete
      ? (sid: string) => ({
          complete: deps.isStockComplete!(sid),
          missing_fields: deps.isStockComplete!(sid) ? [] : ['未達完整掃描標準'],
        })
      : (sid: string) => evaluateStockCompleteness(sid));
  const evaluateFn = deps.evaluateStock ?? ((p) => peValuation(p));

  const t0 = nowFn();
  const benchCheck = validateBenchmarkDate(getBenchFn(), getPrevBenchFn(), t0);

  if (!benchCheck.valid) {
    const reason = benchCheck.reason || '資料基準日異常';
    const coverage = emptyCoverage();
    if (shouldUpdateGlobal) {
      latestScanEvaluatedRows = [];
      Object.assign(scanState, {
        is_scanning: false,
        db_only: true,
        aborted: true,
        abort_reason: reason,
        error_code: 'INVALID_BENCHMARK_DATE' as ScanErrorCode,
        error: reason,
        coverage_summary: coverage,
        missing_stocks: [],
        results: [],
        status_text: `中止：${reason}`,
      });
    }
    return {
      market: SCAN_MARKET,
      db_only: true,
      benchmark_date: null,
      total_scanned: 0,
      total_passed: 0,
      complete_count: 0,
      evaluated_count: 0,
      skipped_count: 0,
      missing_count: 0,
      missing_ratio: 0,
      coverage_summary: coverage,
      missing_stocks: [],
      cache_hit: false,
      data_version: dataVersion,
      duration_ms: nowFn() - t0,
      computed_at: nowIso(t0),
      aborted: true,
      abort_reason: reason,
      error_code: 'INVALID_BENCHMARK_DATE',
      results: [],
    };
  }

  const rawTargets = getTargetsFn(includePb);
  let targets = rawTargets;
  const isCustomStockIds = Array.isArray(opts.stock_ids) && opts.stock_ids.length > 0;
  if (isCustomStockIds) {
    const idSet = new Set(opts.stock_ids!.map((s) => String(s).trim()));
    targets = rawTargets.filter((t) => idSet.has(t.stock_id));
  } else if (opts.target_mode === 'db_only') {
    targets = rawTargets.filter(
      (t) => store.mopsReports.has(t.stock_id) && (store.mopsReports.get(t.stock_id)?.length ?? 0) > 0
    );
  }
  const totalCount = targets.length;

  if (shouldUpdateGlobal) {
    latestScanEvaluatedRows = [];
    Object.assign(scanState, {
      is_scanning: true,
      db_only: true,
      benchmark_date: benchCheck.iso,
      total: totalCount,
      current: 0,
      percent: 0.0,
      current_stock: '',
      current_name: '',
      passed_count: 0,
      complete_count: 0,
      skipped_count: 0,
      missing_count: 0,
      missing_ratio: 0,
      coverage_summary: {
        total_targets: totalCount,
        complete_count: 0,
        evaluated_count: 0,
        skipped_count: 0,
        missing_count: 0,
        coverage_pct: 0,
      },
      missing_stocks: [],
      status_text: `市場掃描計算中 · 基準日 ${benchCheck.iso}`,
      step: 1,
      results: [],
      total_scanned: 0,
      evaluated_count: 0,
      cache_hit: false,
      data_version: dataVersion,
      include_pb: includePb,
      duration_ms: 0,
      aborted: false,
      abort_reason: null,
      error_code: null,
      error: null,
      started_at: nowIso(t0),
      completed_at: null,
    });
  }

  const stagingRows: Record<string, unknown>[] = [];
  const missingStocks: MissingScanStock[] = [];
  let completeCount = 0;
  let skippedCount = 0;
  let consecutiveDbFailures = 0;
  let abortErr: ScanAbortError | null = null;

  const checkTimeout = () => {
    if (nowFn() - t0 > timeoutMs) {
      throw new ScanAbortError(
        'BATCH_TIMEOUT',
        `市場掃描逾時（超過 ${Math.round(timeoutMs / 1000)} 秒）`
      );
    }
  };

  for (let i = 0; i < targets.length; i++) {
    const item = targets[i];
    const sid = item.stock_id;
    const compName = item.short_name || item.company_name || sid;

    try {
      checkTimeout();
      const compCheck = checkCompletenessFn(sid);
      if (!compCheck.complete) {
        missingStocks.push({
          stock_id: sid,
          company_name: compName,
          industry: item.industry_name || '',
          industry_code: item.industry_code || '',
          missing_fields:
            compCheck.missing_fields.length > 0 ? compCheck.missing_fields : ['未達完整掃描標準'],
        });
      } else {
        completeCount += 1;
        const res = evaluateFn({
          stock_id: sid,
          shares_outstanding: item.shares_outstanding || null,
          allow_pb_mode: includePb,
        });
        consecutiveDbFailures = 0;

        if (res.status === '完成') {
          res.company_name = compName;
          res.industry = item.industry_name;
          stagingRows.push(buildSummaryRow(res, item.industry_code));
        } else if (res.status === '跳過') {
          skippedCount += 1;
        } else {
          missingStocks.push({
            stock_id: sid,
            company_name: compName,
            industry: item.industry_name || '',
            industry_code: item.industry_code || '',
            missing_fields: [String(res.reason || '估值條件不足')],
          });
        }
      }
    } catch (err) {
      if (err instanceof ScanAbortError) {
        abortErr = err;
        break;
      }
      if (isDbError(err)) {
        consecutiveDbFailures += 1;
        if (consecutiveDbFailures >= dbFailLimit) {
          abortErr = new ScanAbortError(
            'DB_FAILURE_LIMIT',
            `資料讀取連續失敗 ${consecutiveDbFailures} 次`
          );
          break;
        }
      }
      missingStocks.push({
        stock_id: sid,
        company_name: compName,
        industry: item.industry_name || '',
        industry_code: item.industry_code || '',
        missing_fields: [String((err as Error)?.message || '計算失敗')],
      });
    }

    const done = i + 1;
    if (shouldUpdateGlobal && (done % 50 === 0 || done === totalCount)) {
      const pct = totalCount > 0 ? roundTo((done / totalCount) * 100, 1) : 100;
      scanState.current = done;
      scanState.percent = pct;
      scanState.current_stock = sid;
      scanState.current_name = compName;
      scanState.step = pct < 25 ? 1 : pct < 75 ? 2 : pct < 95 ? 3 : 4;
      scanState.complete_count = completeCount;
      scanState.skipped_count = skippedCount;
      scanState.missing_count = missingStocks.length;
      scanState.missing_ratio = totalCount > 0 ? roundTo(missingStocks.length / totalCount, 4) : 0;
      scanState.passed_count = stagingRows.length;
      scanState.status_text = `計算中 ${done}/${totalCount} (${pct}%) · 完整 ${completeCount} · 缺漏 ${missingStocks.length}`;
      await yieldEventLoop();
    }
  }

  if (abortErr) {
    const durationMs = nowFn() - t0;
    const missRatio = totalCount > 0 ? roundTo(missingStocks.length / totalCount, 4) : 0;
    const coverage: ScanCoverageSummary = {
      total_targets: totalCount,
      complete_count: completeCount,
      evaluated_count: 0,
      skipped_count: skippedCount,
      missing_count: missingStocks.length,
      coverage_pct: totalCount > 0 ? roundTo((completeCount / totalCount) * 100, 1) : 0,
    };
    if (shouldUpdateGlobal) {
      latestScanEvaluatedRows = [];
      Object.assign(scanState, {
        is_scanning: false,
        aborted: true,
        abort_reason: abortErr.message,
        error_code: abortErr.code,
        error: abortErr.message,
        complete_count: completeCount,
        missing_count: missingStocks.length,
        missing_ratio: missRatio,
        skipped_count: skippedCount,
        coverage_summary: coverage,
        missing_stocks: missingStocks,
        results: [],
        duration_ms: durationMs,
        status_text: `中止：${abortErr.message}`,
      });
    }
    return {
      market: SCAN_MARKET,
      db_only: true,
      benchmark_date: benchCheck.iso,
      total_scanned: totalCount,
      total_passed: 0,
      complete_count: completeCount,
      evaluated_count: 0,
      skipped_count: skippedCount,
      missing_count: missingStocks.length,
      missing_ratio: missRatio,
      coverage_summary: coverage,
      missing_stocks: missingStocks,
      cache_hit: false,
      data_version: dataVersion,
      duration_ms: durationMs,
      computed_at: nowIso(nowFn()),
      aborted: true,
      abort_reason: abortErr.message,
      error_code: abortErr.code,
      results: [],
    };
  }

  stagingRows.sort((a, b) => Number(b['最佳盈虧比'] ?? 0) - Number(a['最佳盈虧比'] ?? 0));
  const completedMs = nowFn();
  const durationMs = completedMs - t0;
  const computedAt = nowIso(completedMs);
  const missRatio = totalCount > 0 ? roundTo(missingStocks.length / totalCount, 4) : 0;
  const coverageSummary: ScanCoverageSummary = {
    total_targets: totalCount,
    complete_count: completeCount,
    evaluated_count: stagingRows.length,
    skipped_count: skippedCount,
    missing_count: missingStocks.length,
    coverage_pct: totalCount > 0 ? roundTo((completeCount / totalCount) * 100, 1) : 0,
  };

  try {
    setLastBenchFn(benchCheck.ymd);
  } catch {
    // non-fatal metadata write
  }

  const filtered = filterAndSortScanResults(stagingRows, {
    ...opts,
    rr_threshold: rrThreshold,
  });

  if (shouldUpdateGlobal) {
    latestScanEvaluatedRows = stagingRows;
    Object.assign(scanState, {
      is_scanning: false,
      db_only: true,
      benchmark_date: benchCheck.iso,
      percent: 100.0,
      total: totalCount,
      current: totalCount,
      step: 4,
      passed_count: filtered.length,
      total_scanned: totalCount,
      complete_count: completeCount,
      evaluated_count: stagingRows.length,
      skipped_count: skippedCount,
      missing_count: missingStocks.length,
      missing_ratio: missRatio,
      coverage_summary: coverageSummary,
      missing_stocks: missingStocks,
      cache_hit: false,
      data_version: dataVersion,
      include_pb: includePb,
      duration_ms: durationMs,
      aborted: false,
      abort_reason: null,
      error_code: null,
      error: null,
      status_text: `掃描完成 · 基準日 ${benchCheck.iso} · 完整 ${completeCount}/${totalCount}`,
      results: filtered,
      completed_at: computedAt,
    });
  }

  return {
    market: SCAN_MARKET,
    db_only: true,
    benchmark_date: benchCheck.iso,
    total_scanned: totalCount,
    total_passed: filtered.length,
    complete_count: completeCount,
    evaluated_count: stagingRows.length,
    skipped_count: skippedCount,
    missing_count: missingStocks.length,
    missing_ratio: missRatio,
    coverage_summary: coverageSummary,
    missing_stocks: missingStocks,
    cache_hit: false,
    data_version: dataVersion,
    duration_ms: durationMs,
    computed_at: computedAt,
    aborted: false,
    abort_reason: null,
    error_code: null,
    results: filtered,
  };
}

export async function runFullMarketScan(
  optsOrThreshold: number | ScanFilterOptions = RR_THRESHOLD
): Promise<ScanRunResult> {
  const opts: ScanFilterOptions =
    typeof optsOrThreshold === 'number' ? { rr_threshold: optsOrThreshold } : optsOrThreshold;
  const flightKey = modeToken(Boolean(opts.include_pb));
  const existingFlight = inFlightScans.get(flightKey);
  if (existingFlight) {
    const res = await existingFlight;
    if (res.aborted) return res;
    const filtered = filterAndSortScanResults(
      latestScanEvaluatedRows.length > 0 ? latestScanEvaluatedRows : res.results,
      opts
    );
    return { ...res, total_passed: filtered.length, results: filtered };
  }

  const task = (async () => {
    setScannerWorkflowRunning(true);
    try {
      return await executeStrictMarketScan(opts);
    } finally {
      setScannerWorkflowRunning(false);
    }
  })();
  inFlightScans.set(flightKey, task);
  try {
    return await task;
  } finally {
    inFlightScans.delete(flightKey);
  }
}
