import { ensureComprehensiveFinancialHistory, resolveDesiredHistoryDepth } from './financialHistoryFetcher.js';
import { hasFreshLatestMopsQuarter } from './mopsFetcher.js';
import { isMopsBatchRunning, setScannerWorkflowRunning } from './syncCoordinator.js';
import { getCompanyList, store } from './store.js';
import { RR_THRESHOLD, peValuation } from './valuationEngine.js';

export const SCAN_MARKET = 'TWSE';
export const SCAN_CACHE_SCHEMA_VERSION = 2;
export const SCAN_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h same-benchmark-date TTL
export const SCAN_MAX_RETRY_PER_STOCK = 3;
export const SCAN_RETRY_BASE_MS = 600;
export const SCAN_ABORT_MISSING_COUNT = 50;
export const SCAN_ABORT_MISSING_RATIO = 0.05;
export const SCAN_DB_CONSECUTIVE_FAIL_LIMIT = 5;
export const SCAN_BATCH_TIMEOUT_MS = 15 * 60 * 1000; // 15 min
export const SCAN_BACKFILL_CONCURRENCY = 3;

export type ScanSortBy =
  | 'best_risk_reward'
  | 'risk_reward_con'
  | 'risk_reward_sta'
  | 'revenue_growth_rate'
  | 'avg_net_margin'
  | 'eps_this_year'
  | 'eps_next_year'
  | 'price_current'
  | 'cash_div'
  | 'stock_id'
  | 'tier';

export type ScanErrorCode =
  | 'INVALID_BENCHMARK_DATE'
  | 'MISSING_THRESHOLD_EXCEEDED'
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
  search?: string;
  sort_by?: ScanSortBy;
  sort_dir?: 'asc' | 'desc';
  include_pb?: boolean;
  force?: boolean;
}

export interface ScanCachePayloadV2 {
  schema_version: number;
  market: string;
  benchmark_date: string; // YYYYMMDD
  benchmark_date_iso: string; // YYYY-MM-DD
  include_pb: boolean;
  data_version: number;
  computed_at: string;
  computed_at_ms: number;
  expires_at: string;
  expires_at_ms: number;
  total_scanned: number;
  evaluated_count: number;
  skipped_count: number;
  backfilled_count: number;
  missing_count: number;
  missing_ratio: number;
  missing_ids: string[];
  rows: Record<string, unknown>[];
}

export interface ScanCacheBucket {
  cache_key: string;
  market: string;
  benchmark_date: string; // YYYYMMDD
  benchmark_date_iso: string; // YYYY-MM-DD
  data_version: number;
  include_pb: boolean;
  total_scanned: number;
  evaluated_count: number;
  skipped_count: number;
  backfilled_count: number;
  missing_count: number;
  missing_ratio: number;
  missing_ids: string[];
  computed_at: string;
  computed_at_ms: number;
  expires_at: string;
  expires_at_ms: number;
  duration_ms: number;
  all_evaluated: Record<string, unknown>[];
}

export interface ScanState {
  is_scanning: boolean;
  market: string;
  benchmark_date: string | null;
  cache_key: string | null;
  cache_expires_at: string | null;
  total: number;
  current: number;
  percent: number;
  current_stock: string;
  current_name: string;
  passed_count: number;
  backfilled_count: number;
  skipped_count: number;
  missing_count: number;
  missing_ratio: number;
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
  backfillStock?: (stockId: string) => Promise<void>;
  evaluateStock?: (params: {
    stock_id: string;
    shares_outstanding: number | null;
    allow_pb_mode: boolean;
  }) => Record<string, unknown>;
  readCache?: (cacheKey: string) => ScanCacheBucket | null;
  writeCache?: (bucket: ScanCacheBucket) => void;
  deleteCacheKey?: (cacheKey: string) => void;
  nowMs?: () => number;
  sleepMs?: (ms: number) => Promise<void>;
  maxRetryPerStock?: number;
  retryBaseMs?: number;
  abortMissingCount?: number;
  abortMissingRatio?: number;
  dbConsecutiveFailLimit?: number;
  batchTimeoutMs?: number;
  backfillConcurrency?: number;
  ttlMs?: number;
  dataVersion?: number;
}

const scanMemoryCache = new Map<string, ScanCacheBucket>();
const inFlightScans = new Map<string, Promise<ScanRunResult>>();
const lastPublishedByMode = new Map<string, ScanCacheBucket>();

const scanState: ScanState = {
  is_scanning: false,
  market: SCAN_MARKET,
  benchmark_date: null,
  cache_key: null,
  cache_expires_at: null,
  total: 0,
  current: 0,
  percent: 0.0,
  current_stock: '',
  current_name: '',
  passed_count: 0,
  backfilled_count: 0,
  skipped_count: 0,
  missing_count: 0,
  missing_ratio: 0,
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

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function modeToken(includePb: boolean): string {
  return includePb ? 'ALL' : 'PE';
}

export function buildScanCacheKey(
  market: string,
  version: number,
  benchmarkDate: string,
  includePb: boolean
): string {
  return `${market.toUpperCase()}:v${version}:${benchmarkDate}:${modeToken(includePb)}`;
}

export function validateBenchmarkDate(
  rawDate: string | null | undefined,
  prevDate?: string | null,
  nowMs = Date.now()
): { valid: boolean; ymd: string; iso: string; reason?: string } {
  const digits = String(rawDate ?? '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(digits)) {
    return { valid: false, ymd: '', iso: '', reason: `基準日格式異常（${rawDate || '空值'}）` };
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

function isMopsRowUpgradedForScan(r: Record<string, unknown>): boolean {
  return r.cfo !== undefined && r.cfo !== null;
}

export function isStockValuationDataComplete(stockId: string): boolean {
  const sid = stockId.trim();
  if (!sid) return false;
  const quote = store.dailyBwibbu.get(sid);
  if (!quote || !Number.isFinite(Number(quote.close_price)) || Number(quote.close_price) <= 0) {
    return false;
  }
  const existingMops = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated);
  const upgradedCount = existingMops.filter((r) => isMopsRowUpgradedForScan(r as unknown as Record<string, unknown>)).length;
  const { desiredQuarters, fetchQuarters, desiredPriceYears, listedYears } = resolveDesiredHistoryDepth(sid);
  const minUpgradedTarget = listedYears !== null && listedYears < 4.0 ? desiredQuarters : fetchQuarters;
  if (upgradedCount < minUpgradedTarget) return false;
  if (!hasFreshLatestMopsQuarter(existingMops, minUpgradedTarget)) return false;
  const prices = store.annualPrices.get(sid) ?? [];
  if (prices.length < Math.min(desiredPriceYears, 3)) return false;
  return true;
}

function parsePersistedCachePayload(
  rawJson: string,
  cacheKey: string,
  expectedBenchmarkDate: string,
  expectedIncludePb: boolean,
  nowMs: number,
  ttlMs: number
): ScanCacheBucket | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    // Legacy array format without benchmark date / TTL metadata -> invalidate
    return null;
  }
  const p = parsed as Partial<ScanCachePayloadV2>;
  if (p.schema_version !== SCAN_CACHE_SCHEMA_VERSION) return null;
  if (p.market !== SCAN_MARKET) return null;
  if (!p.benchmark_date || p.benchmark_date !== expectedBenchmarkDate) return null;
  if (Boolean(p.include_pb) !== expectedIncludePb) return null;
  if (!Array.isArray(p.rows)) return null;
  const computedAtMs = Number(p.computed_at_ms ?? 0);
  if (!Number.isFinite(computedAtMs) || computedAtMs <= 0) return null;
  const effectiveExpiresAtMs = Math.min(
    Number(p.expires_at_ms ?? computedAtMs + ttlMs),
    computedAtMs + ttlMs
  );
  if (nowMs > effectiveExpiresAtMs) return null;

  return {
    cache_key: cacheKey,
    market: p.market,
    benchmark_date: p.benchmark_date,
    benchmark_date_iso: p.benchmark_date_iso || formatYmdIso(p.benchmark_date),
    data_version: Number(p.data_version ?? 0),
    include_pb: Boolean(p.include_pb),
    total_scanned: Number(p.total_scanned ?? p.rows.length),
    evaluated_count: Number(p.evaluated_count ?? p.rows.length),
    skipped_count: Number(p.skipped_count ?? 0),
    backfilled_count: Number(p.backfilled_count ?? 0),
    missing_count: Number(p.missing_count ?? 0),
    missing_ratio: Number(p.missing_ratio ?? 0),
    missing_ids: Array.isArray(p.missing_ids) ? p.missing_ids.map(String) : [],
    computed_at: String(p.computed_at ?? nowIso(computedAtMs)),
    computed_at_ms: computedAtMs,
    expires_at: String(p.expires_at ?? nowIso(effectiveExpiresAtMs)),
    expires_at_ms: effectiveExpiresAtMs,
    duration_ms: 0,
    all_evaluated: p.rows,
  };
}

function defaultReadCache(
  cacheKey: string,
  expectedBenchmarkDate: string,
  includePb: boolean,
  nowMs: number,
  ttlMs: number
): ScanCacheBucket | null {
  const mem = scanMemoryCache.get(cacheKey);
  if (
    mem &&
    mem.benchmark_date === expectedBenchmarkDate &&
    mem.include_pb === includePb &&
    nowMs <= Math.min(mem.expires_at_ms, mem.computed_at_ms + ttlMs)
  ) {
    return mem;
  }

  try {
    const dbRow = store.db.getScanCache(cacheKey);
    if (!dbRow) return null;
    const bucket = parsePersistedCachePayload(
      dbRow.payload_json,
      cacheKey,
      expectedBenchmarkDate,
      includePb,
      nowMs,
      ttlMs
    );
    if (!bucket) {
      store.db.deleteScanCacheKey(cacheKey);
      scanMemoryCache.delete(cacheKey);
      return null;
    }
    scanMemoryCache.set(cacheKey, bucket);
    return bucket;
  } catch (err) {
    console.warn('[Scanner] Failed to load SQLite scan cache:', (err as Error).message);
    return null;
  }
}

function defaultWriteCache(bucket: ScanCacheBucket): void {
  const payload: ScanCachePayloadV2 = {
    schema_version: SCAN_CACHE_SCHEMA_VERSION,
    market: bucket.market,
    benchmark_date: bucket.benchmark_date,
    benchmark_date_iso: bucket.benchmark_date_iso,
    include_pb: bucket.include_pb,
    data_version: bucket.data_version,
    computed_at: bucket.computed_at,
    computed_at_ms: bucket.computed_at_ms,
    expires_at: bucket.expires_at,
    expires_at_ms: bucket.expires_at_ms,
    total_scanned: bucket.total_scanned,
    evaluated_count: bucket.evaluated_count,
    skipped_count: bucket.skipped_count,
    backfilled_count: bucket.backfilled_count,
    missing_count: bucket.missing_count,
    missing_ratio: bucket.missing_ratio,
    missing_ids: bucket.missing_ids,
    rows: bucket.all_evaluated,
  };
  store.db.saveScanCache({
    cache_key: bucket.cache_key,
    data_version: bucket.data_version,
    include_pb: bucket.include_pb,
    total_scanned: bucket.total_scanned,
    payload_json: JSON.stringify(payload),
    computed_at: bucket.computed_at,
  });
  // Clean up legacy unkeyed cache rows on successful publish
  try {
    store.db.deleteScanCacheKey(bucket.include_pb ? 'full_pb' : 'pe_only');
  } catch {
    // non-fatal cleanup
  }
}

export function getCachedScanBucket(includePb = false, nowMs = Date.now()): ScanCacheBucket | null {
  const bench = validateBenchmarkDate(getCurrentBenchmarkDateFromStore(), null, nowMs);
  if (!bench.valid) return null;
  const key = buildScanCacheKey(SCAN_MARKET, SCAN_CACHE_SCHEMA_VERSION, bench.ymd, includePb);
  return defaultReadCache(key, bench.ymd, includePb, nowMs, SCAN_CACHE_TTL_MS);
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
    classification: cls,

    股票代號: r.stock_id,
    公司名稱: r.company_name ?? '',
    產業別: r.industry ?? '',
    估值模式: valMode,
    目前股價: r.price_current ?? 0,
    現金股利: r.cash_div ?? 0,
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

    if (modeFilter === 'PE' || modeFilter === 'PB') {
      const m = String(r.valuation_mode ?? r['估值模式'] ?? 'PE').toUpperCase();
      if (m !== modeFilter) return false;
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

export function getScanStatus(filterOpts?: ScanFilterOptions): ScanState {
  const includePb = Boolean(filterOpts?.include_pb ?? scanState.include_pb);

  if (
    !scanState.is_scanning &&
    !scanState.aborted &&
    !scanState.completed_at &&
    scanState.results.length === 0
  ) {
    const cached = getCachedScanBucket(includePb);
    if (cached && cached.missing_count === 0) {
      const isStaleVersion = cached.data_version !== store.dataVersion;
      const filtered = filterAndSortScanResults(cached.all_evaluated, filterOpts);
      return {
        ...scanState,
        benchmark_date: cached.benchmark_date_iso,
        cache_key: cached.cache_key,
        cache_expires_at: cached.expires_at,
        total: cached.total_scanned,
        current: cached.total_scanned,
        percent: 100.0,
        passed_count: filtered.length,
        total_scanned: cached.total_scanned,
        evaluated_count: cached.evaluated_count,
        skipped_count: cached.skipped_count,
        backfilled_count: cached.backfilled_count,
        missing_count: cached.missing_count,
        missing_ratio: cached.missing_ratio,
        cache_hit: !isStaleVersion,
        cache_stale: isStaleVersion,
        mops_sync_running: isMopsBatchRunning(),
        data_version: cached.data_version,
        include_pb: cached.include_pb,
        duration_ms: 0,
        step: 4,
        status_text: isStaleVersion
          ? `資料已更新，建議重掃 · 舊基準日 ${cached.benchmark_date_iso}`
          : `快取 · 基準日 ${cached.benchmark_date_iso}`,
        completed_at: cached.computed_at,
        results: filtered,
      } as ScanState & { cache_stale?: boolean; mops_sync_running?: boolean };
    }
  }

  if (filterOpts && !scanState.is_scanning && !scanState.aborted && scanState.results.length > 0) {
    const cached = getCachedScanBucket(includePb);
    const isStaleVersion = Boolean(cached && cached.data_version !== store.dataVersion);
    const sourceRows = cached ? cached.all_evaluated : scanState.results;
    const filtered = filterAndSortScanResults(sourceRows, filterOpts);
    return {
      ...scanState,
      cache_stale: isStaleVersion,
      mops_sync_running: isMopsBatchRunning(),
      passed_count: filtered.length,
      results: filtered,
    } as ScanState & { cache_stale?: boolean; mops_sync_running?: boolean };
  }

  const cachedForFlag = getCachedScanBucket(includePb);
  return {
    ...scanState,
    cache_stale: Boolean(cachedForFlag && cachedForFlag.data_version !== store.dataVersion),
    mops_sync_running: isMopsBatchRunning(),
    results: [...scanState.results],
  } as ScanState & { cache_stale?: boolean; mops_sync_running?: boolean };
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

export interface ScanRunResult {
  market: string;
  benchmark_date: string | null;
  cache_key: string | null;
  cache_expires_at: string | null;
  total_scanned: number;
  total_passed: number;
  evaluated_count: number;
  skipped_count: number;
  backfilled_count: number;
  missing_count: number;
  missing_ratio: number;
  cache_hit: boolean;
  data_version: number;
  duration_ms: number;
  computed_at: string;
  aborted: boolean;
  abort_reason: string | null;
  error_code: ScanErrorCode | null;
  results: Record<string, unknown>[];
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
 * 嚴格全市場批次掃描（Staging buffer + 原子發布 + 回滾）：
 * - 無抽樣、無 max_stocks、無代表股／離線快照 fallback
 * - 複合鍵：TWSE:v2:{YYYYMMDD}:{PE|ALL}（24 小時 TTL、跨基準日即作廢）
 * - 同基準日若既有快取含缺漏標的，僅補抓重算缺漏標的
 * - 單檔退避重試上限 3 次
 * - 缺漏 > 50 檔或 > 5%、基準日異常、DB 連敗 >= 5 次、逾時 > 15 分鐘即中止並回滾，禁止發布降級結果
 */
export async function executeStrictMarketScan(
  opts: ScanFilterOptions = {},
  deps: ScanBatchDependencies = {}
): Promise<ScanRunResult> {
  const includePb = Boolean(opts.include_pb);
  const force = Boolean(opts.force);
  const rrThreshold = Number.isFinite(Number(opts.rr_threshold))
    ? Number(opts.rr_threshold)
    : RR_THRESHOLD;

  const nowFn = deps.nowMs ?? (() => Date.now());
  const sleepFn = deps.sleepMs ?? defaultSleep;
  const maxRetries = deps.maxRetryPerStock ?? SCAN_MAX_RETRY_PER_STOCK;
  const retryBaseMs = deps.retryBaseMs ?? SCAN_RETRY_BASE_MS;
  const abortMissingCount = deps.abortMissingCount ?? SCAN_ABORT_MISSING_COUNT;
  const abortMissingRatio = deps.abortMissingRatio ?? SCAN_ABORT_MISSING_RATIO;
  const dbFailLimit = deps.dbConsecutiveFailLimit ?? SCAN_DB_CONSECUTIVE_FAIL_LIMIT;
  const timeoutMs = deps.batchTimeoutMs ?? SCAN_BATCH_TIMEOUT_MS;
  const concurrency = Math.max(1, Math.min(4, deps.backfillConcurrency ?? SCAN_BACKFILL_CONCURRENCY));
  const ttlMs = deps.ttlMs ?? SCAN_CACHE_TTL_MS;
  const dataVersion = deps.dataVersion ?? store.dataVersion;

  const getTargetsFn = deps.getTargets ?? ((pb) => getCompanyList(pb));
  const getBenchFn = deps.getBenchmarkDate ?? getCurrentBenchmarkDateFromStore;
  const getPrevBenchFn = deps.getPrevBenchmarkDate ?? getPreviousBenchmarkDateFromDb;
  const setLastBenchFn = deps.setLastBenchmarkDate ?? saveLastBenchmarkDateToDb;
  const isCompleteFn = deps.isStockComplete ?? isStockValuationDataComplete;
  const backfillFn =
    deps.backfillStock ??
    ((sid: string) => ensureComprehensiveFinancialHistory(sid, false, { includeShareholding: false }));
  const evaluateFn = deps.evaluateStock ?? ((p) => peValuation(p));
  const readCacheFn =
    deps.readCache ??
    ((key: string) => {
      const benchYmd = key.split(':')[2] || '';
      return defaultReadCache(key, benchYmd, includePb, nowFn(), ttlMs);
    });
  const writeCacheFn =
    deps.writeCache ??
    ((bucket: ScanCacheBucket) => {
      defaultWriteCache(bucket);
      scanMemoryCache.set(bucket.cache_key, bucket);
      lastPublishedByMode.set(modeToken(includePb), bucket);
    });

  const t0 = nowFn();
  const benchCheck = validateBenchmarkDate(getBenchFn(), getPrevBenchFn(), t0);

  if (!benchCheck.valid) {
    const reason = benchCheck.reason || '基準日異常';
    if (!deps.readCache) {
      Object.assign(scanState, {
        is_scanning: false,
        aborted: true,
        abort_reason: reason,
        error_code: 'INVALID_BENCHMARK_DATE' as ScanErrorCode,
        error: reason,
        status_text: `中止：${reason}`,
      });
    }
    return {
      market: SCAN_MARKET,
      benchmark_date: null,
      cache_key: null,
      cache_expires_at: null,
      total_scanned: 0,
      total_passed: 0,
      evaluated_count: 0,
      skipped_count: 0,
      backfilled_count: 0,
      missing_count: 0,
      missing_ratio: 0,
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

  const cacheKey = buildScanCacheKey(SCAN_MARKET, SCAN_CACHE_SCHEMA_VERSION, benchCheck.ymd, includePb);
  const existingCache = !force ? readCacheFn(cacheKey) : null;

  // Check if cached same-day full-market result is completely valid & has zero missing targets
  const existingRowMap = new Map<string, Record<string, unknown>>();
  if (existingCache) {
    for (const r of existingCache.all_evaluated) {
      const sid = String(r.stock_id ?? '');
      if (sid) existingRowMap.set(sid, r);
    }
  }

  const targets = getTargetsFn(includePb);
  const totalCount = targets.length;
  const cachedMissingIds = existingCache ? new Set(existingCache.missing_ids) : new Set<string>();

  const cacheVersionMatches = existingCache ? existingCache.data_version === dataVersion : false;

  if (
    existingCache &&
    cacheVersionMatches &&
    cachedMissingIds.size === 0 &&
    existingCache.total_scanned === totalCount
  ) {
    const filtered = filterAndSortScanResults(existingCache.all_evaluated, {
      ...opts,
      rr_threshold: rrThreshold,
    });
    const elapsedMs = nowFn() - t0;
    if (!deps.readCache) {
      Object.assign(scanState, {
        is_scanning: false,
        benchmark_date: existingCache.benchmark_date_iso,
        cache_key: existingCache.cache_key,
        cache_expires_at: existingCache.expires_at,
        percent: 100.0,
        total: existingCache.total_scanned,
        current: existingCache.total_scanned,
        step: 4,
        passed_count: filtered.length,
        total_scanned: existingCache.total_scanned,
        evaluated_count: existingCache.evaluated_count,
        skipped_count: existingCache.skipped_count,
        backfilled_count: existingCache.backfilled_count,
        missing_count: 0,
        missing_ratio: 0,
        cache_hit: true,
        data_version: existingCache.data_version,
        include_pb: includePb,
        duration_ms: elapsedMs,
        aborted: false,
        abort_reason: null,
        error_code: null,
        error: null,
        status_text: `快取 · 基準日 ${existingCache.benchmark_date_iso}`,
        results: filtered,
        completed_at: existingCache.computed_at,
      });
    }
    return {
      market: SCAN_MARKET,
      benchmark_date: existingCache.benchmark_date_iso,
      cache_key: existingCache.cache_key,
      cache_expires_at: existingCache.expires_at,
      total_scanned: existingCache.total_scanned,
      total_passed: filtered.length,
      evaluated_count: existingCache.evaluated_count,
      skipped_count: existingCache.skipped_count,
      backfilled_count: existingCache.backfilled_count,
      missing_count: 0,
      missing_ratio: 0,
      cache_hit: true,
      data_version: existingCache.data_version,
      duration_ms: elapsedMs,
      computed_at: existingCache.computed_at,
      aborted: false,
      abort_reason: null,
      error_code: null,
      results: filtered,
    };
  }

  // Staging execution (never mutates published cache until all strict checks pass)
  if (!deps.readCache) {
    Object.assign(scanState, {
      is_scanning: true,
      benchmark_date: benchCheck.iso,
      cache_key: cacheKey,
      cache_expires_at: null,
      total: totalCount,
      current: 0,
      percent: 0.0,
      current_stock: '',
      current_name: '',
      passed_count: 0,
      backfilled_count: 0,
      skipped_count: 0,
      missing_count: 0,
      missing_ratio: 0,
      status_text: `補抓與計算 · 基準日 ${benchCheck.iso}`,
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

  // Determine targets that need backfill/recomputation (incremental if valid same-day cache exists)
  const reuseIds = new Set<string>();
  const toProcess: typeof targets = [];
  for (const item of targets) {
    const canReuse =
      Boolean(existingCache) &&
      cacheVersionMatches &&
      !force &&
      !cachedMissingIds.has(item.stock_id) &&
      existingRowMap.has(item.stock_id) &&
      isCompleteFn(item.stock_id);
    if (canReuse) {
      reuseIds.add(item.stock_id);
    } else {
      toProcess.push(item);
    }
  }

  const stagingRows: Record<string, unknown>[] = [];
  for (const sid of reuseIds) {
    const row = existingRowMap.get(sid);
    if (row) stagingRows.push(row);
  }

  let cursor = 0;
  let completed = reuseIds.size;
  let backfilledCount = 0;
  let skippedCount = 0;
  const missingIds: string[] = [];
  let consecutiveDbFailures = 0;
  let abortErr: ScanAbortError | null = null;

  const checkTimeout = () => {
    if (nowFn() - t0 > timeoutMs) {
      throw new ScanAbortError(
        'BATCH_TIMEOUT',
        `批次逾時（超過 ${Math.round(timeoutMs / 60000)} 分鐘）`
      );
    }
  };

  const checkMissingThreshold = () => {
    const missCount = missingIds.length;
    const missRatio = totalCount > 0 ? missCount / totalCount : 0;
    if (missCount > abortMissingCount || missRatio > abortMissingRatio) {
      throw new ScanAbortError(
        'MISSING_THRESHOLD_EXCEEDED',
        `缺漏超限（${missCount}/${totalCount} 檔，${(missRatio * 100).toFixed(1)}%）`
      );
    }
  };

  const runStockWithRetry = async (item: (typeof targets)[number]) => {
    const sid = item.stock_id;
    let lastErr: unknown = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      if (abortErr) return;
      checkTimeout();
      try {
        if (!isCompleteFn(sid)) {
          await backfillFn(sid);
          backfilledCount += 1;
        }
        const res = evaluateFn({
          stock_id: sid,
          shares_outstanding: item.shares_outstanding || null,
          allow_pb_mode: includePb,
        });
        consecutiveDbFailures = 0;

        if (res.status === '完成') {
          res.company_name = item.short_name || item.company_name;
          res.industry = item.industry_name;
          stagingRows.push(buildSummaryRow(res, item.industry_code));
          return;
        }
        if (res.status === '跳過') {
          // Legitimate exclusion (e.g., negative EPS / loss company / <1Y listing)
          skippedCount += 1;
          return;
        }
        lastErr = new Error(String(res.reason || '估值錯誤'));
      } catch (err) {
        lastErr = err;
        if (isDbError(err)) {
          consecutiveDbFailures += 1;
          if (consecutiveDbFailures >= dbFailLimit) {
            throw new ScanAbortError(
              'DB_FAILURE_LIMIT',
              `資料庫連續失敗 ${consecutiveDbFailures} 次`
            );
          }
        }
      }

      if (attempt < maxRetries) {
        const jitter = Math.floor(Math.random() * 120);
        const delayMs = retryBaseMs * 2 ** (attempt - 1) + jitter;
        await sleepFn(delayMs);
      }
    }

    if (lastErr) {
      missingIds.push(sid);
      checkMissingThreshold();
    }
  };

  const worker = async () => {
    while (!abortErr) {
      const idx = cursor;
      cursor += 1;
      if (idx >= toProcess.length) break;

      const item = toProcess[idx];
      try {
        checkTimeout();
        await runStockWithRetry(item);
      } catch (err) {
        if (err instanceof ScanAbortError) {
          abortErr = err;
          break;
        }
        missingIds.push(item.stock_id);
        try {
          checkMissingThreshold();
        } catch (threshErr) {
          if (threshErr instanceof ScanAbortError) {
            abortErr = threshErr;
            break;
          }
        }
      }

      completed += 1;
      if (!deps.readCache && (completed % 10 === 0 || completed === totalCount)) {
        const pct = totalCount > 0 ? roundTo((completed / totalCount) * 100, 1) : 100;
        scanState.current = completed;
        scanState.percent = pct;
        scanState.current_stock = item.stock_id;
        scanState.current_name = item.short_name || item.company_name;
        scanState.step = pct < 25 ? 1 : pct < 75 ? 2 : pct < 95 ? 3 : 4;
        scanState.backfilled_count = backfilledCount;
        scanState.skipped_count = skippedCount;
        scanState.missing_count = missingIds.length;
        scanState.missing_ratio = totalCount > 0 ? roundTo(missingIds.length / totalCount, 4) : 0;
        scanState.passed_count = stagingRows.length;
        scanState.status_text = `${completed}/${totalCount} (${pct}%) · 補抓 ${backfilledCount} · 缺漏 ${missingIds.length}`;
        await yieldEventLoop();
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (!abortErr) {
    try {
      checkTimeout();
      checkMissingThreshold();
    } catch (err) {
      if (err instanceof ScanAbortError) abortErr = err;
    }
  }

  // Rollback: Discard staging buffer and keep previous published cache untouched
  if (abortErr) {
    const durationMs = nowFn() - t0;
    const missRatio = totalCount > 0 ? roundTo(missingIds.length / totalCount, 4) : 0;
    if (!deps.readCache) {
      Object.assign(scanState, {
        is_scanning: false,
        aborted: true,
        abort_reason: abortErr.message,
        error_code: abortErr.code,
        error: abortErr.message,
        missing_count: missingIds.length,
        missing_ratio: missRatio,
        backfilled_count: backfilledCount,
        skipped_count: skippedCount,
        duration_ms: durationMs,
        status_text: `中止並回滾：${abortErr.message}`,
      });
    }
    return {
      market: SCAN_MARKET,
      benchmark_date: benchCheck.iso,
      cache_key: cacheKey,
      cache_expires_at: null,
      total_scanned: totalCount,
      total_passed: 0,
      evaluated_count: 0,
      skipped_count: skippedCount,
      backfilled_count: backfilledCount,
      missing_count: missingIds.length,
      missing_ratio: missRatio,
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

  // Atomic publish: sort staging rows and commit once all thresholds pass
  stagingRows.sort((a, b) => Number(b['最佳盈虧比'] ?? 0) - Number(a['最佳盈虧比'] ?? 0));
  const completedMs = nowFn();
  const expiresAtMs = completedMs + ttlMs;
  const durationMs = completedMs - t0;
  const missRatio = totalCount > 0 ? roundTo(missingIds.length / totalCount, 4) : 0;

  const bucket: ScanCacheBucket = {
    cache_key: cacheKey,
    market: SCAN_MARKET,
    benchmark_date: benchCheck.ymd,
    benchmark_date_iso: benchCheck.iso,
    data_version: dataVersion,
    include_pb: includePb,
    total_scanned: totalCount,
    evaluated_count: stagingRows.length,
    skipped_count: skippedCount,
    backfilled_count: backfilledCount,
    missing_count: missingIds.length,
    missing_ratio: missRatio,
    missing_ids: [...missingIds],
    computed_at: nowIso(completedMs),
    computed_at_ms: completedMs,
    expires_at: nowIso(expiresAtMs),
    expires_at_ms: expiresAtMs,
    duration_ms: durationMs,
    all_evaluated: stagingRows,
  };

  try {
    writeCacheFn(bucket);
    setLastBenchFn(benchCheck.ymd);
  } catch (err) {
    const msg = `資料庫寫入快取失敗，已回滾：${(err as Error).message}`;
    if (!deps.readCache) {
      Object.assign(scanState, {
        is_scanning: false,
        aborted: true,
        abort_reason: msg,
        error_code: 'DB_FAILURE_LIMIT' as ScanErrorCode,
        error: msg,
        duration_ms: durationMs,
        status_text: msg,
      });
    }
    return {
      market: SCAN_MARKET,
      benchmark_date: benchCheck.iso,
      cache_key: cacheKey,
      cache_expires_at: null,
      total_scanned: totalCount,
      total_passed: 0,
      evaluated_count: 0,
      skipped_count: skippedCount,
      backfilled_count: backfilledCount,
      missing_count: missingIds.length,
      missing_ratio: missRatio,
      cache_hit: false,
      data_version: dataVersion,
      duration_ms: durationMs,
      computed_at: bucket.computed_at,
      aborted: true,
      abort_reason: msg,
      error_code: 'DB_FAILURE_LIMIT',
      results: [],
    };
  }

  const filtered = filterAndSortScanResults(bucket.all_evaluated, {
    ...opts,
    rr_threshold: rrThreshold,
  });

  if (!deps.readCache) {
    Object.assign(scanState, {
      is_scanning: false,
      benchmark_date: bucket.benchmark_date_iso,
      cache_key: bucket.cache_key,
      cache_expires_at: bucket.expires_at,
      percent: 100.0,
      total: bucket.total_scanned,
      current: bucket.total_scanned,
      step: 4,
      passed_count: filtered.length,
      total_scanned: bucket.total_scanned,
      evaluated_count: bucket.evaluated_count,
      skipped_count: bucket.skipped_count,
      backfilled_count: bucket.backfilled_count,
      missing_count: bucket.missing_count,
      missing_ratio: bucket.missing_ratio,
      cache_hit: false,
      data_version: bucket.data_version,
      include_pb: includePb,
      duration_ms: durationMs,
      aborted: false,
      abort_reason: null,
      error_code: null,
      error: null,
      status_text: `完成 · 基準日 ${bucket.benchmark_date_iso}`,
      results: filtered,
      completed_at: bucket.computed_at,
    });
  }

  return {
    market: SCAN_MARKET,
    benchmark_date: bucket.benchmark_date_iso,
    cache_key: bucket.cache_key,
    cache_expires_at: bucket.expires_at,
    total_scanned: bucket.total_scanned,
    total_passed: filtered.length,
    evaluated_count: bucket.evaluated_count,
    skipped_count: bucket.skipped_count,
    backfilled_count: bucket.backfilled_count,
    missing_count: bucket.missing_count,
    missing_ratio: bucket.missing_ratio,
    cache_hit: false,
    data_version: bucket.data_version,
    duration_ms: durationMs,
    computed_at: bucket.computed_at,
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
      (lastPublishedByMode.get(flightKey)?.all_evaluated ?? res.results),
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
