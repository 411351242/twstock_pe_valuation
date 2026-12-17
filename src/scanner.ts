import { getCompanyList, store } from './store.js';
import { RR_THRESHOLD, peValuation } from './valuationEngine.js';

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
  max_stocks?: number;
}

export interface ScanCacheBucket {
  cache_key: string;
  data_version: number;
  include_pb: boolean;
  total_scanned: number;
  evaluated_count: number;
  computed_at: string;
  duration_ms: number;
  all_evaluated: Record<string, unknown>[];
}

export interface ScanState {
  is_scanning: boolean;
  total: number;
  current: number;
  percent: number;
  current_stock: string;
  current_name: string;
  passed_count: number;
  status_text: string;
  step: number;
  results: Record<string, unknown>[];
  total_scanned: number;
  evaluated_count: number;
  cache_hit: boolean;
  data_version: number;
  include_pb: boolean;
  duration_ms: number;
  error: string | null;
  started_at: string | null;
  completed_at: string | null;
}

const scanMemoryCache = new Map<string, ScanCacheBucket>();
const inFlightScans = new Map<string, Promise<ScanCacheBucket>>();

const scanState: ScanState = {
  is_scanning: false,
  total: 0,
  current: 0,
  percent: 0.0,
  current_stock: '',
  current_name: '',
  passed_count: 0,
  status_text: '未開始',
  step: 0,
  results: [],
  total_scanned: 0,
  evaluated_count: 0,
  cache_hit: false,
  data_version: store.dataVersion,
  include_pb: false,
  duration_ms: 0,
  error: null,
  started_at: null,
  completed_at: null,
};

function nowStr(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function roundTo(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function getCacheKey(includePb: boolean): string {
  return includePb ? 'full_pb' : 'pe_only';
}

export function getCachedScanBucket(includePb = false): ScanCacheBucket | null {
  const key = getCacheKey(includePb);
  const mem = scanMemoryCache.get(key);
  if (mem && mem.data_version === store.dataVersion) {
    return mem;
  }

  try {
    const dbRow = store.db.getScanCache(key);
    if (dbRow && dbRow.data_version === store.dataVersion) {
      const parsed = JSON.parse(dbRow.payload_json) as Record<string, unknown>[];
      if (Array.isArray(parsed)) {
        const bucket: ScanCacheBucket = {
          cache_key: key,
          data_version: dbRow.data_version,
          include_pb: dbRow.include_pb,
          total_scanned: dbRow.total_scanned,
          evaluated_count: parsed.length,
          computed_at: dbRow.computed_at,
          duration_ms: 0,
          all_evaluated: parsed,
        };
        scanMemoryCache.set(key, bucket);
        return bucket;
      }
    }
  } catch (err) {
    console.warn('[Scanner] Failed to load SQLite scan cache:', (err as Error).message);
  }
  return null;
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
    benchmark_source: r.benchmark_source ?? 'static_fallback',
    revenue_est_method: r.revenue_est_method ?? 'linear_run_rate',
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
    : 1.5;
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
  // Protect Excel / LibreOffice against formula injection on untrusted strings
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
  // Hydrate from cached bucket if current state hasn't scanned in this process yet
  if (
    !scanState.is_scanning &&
    !scanState.completed_at &&
    scanState.results.length === 0
  ) {
    const cached = getCachedScanBucket(Boolean(filterOpts?.include_pb));
    if (cached) {
      const filtered = filterAndSortScanResults(cached.all_evaluated, filterOpts);
      return {
        ...scanState,
        total: cached.total_scanned,
        current: cached.total_scanned,
        percent: 100.0,
        passed_count: filtered.length,
        total_scanned: cached.total_scanned,
        evaluated_count: cached.evaluated_count,
        cache_hit: true,
        data_version: cached.data_version,
        include_pb: cached.include_pb,
        duration_ms: 0,
        step: 4,
        status_text: `已載入快取掃描結果（${cached.computed_at}，共 ${cached.total_scanned} 檔評估 / ${filtered.length} 檔符合）`,
        completed_at: cached.computed_at,
        results: filtered,
      };
    }
  }

  if (filterOpts && !scanState.is_scanning && scanState.results.length > 0) {
    const cached = getCachedScanBucket(scanState.include_pb);
    const sourceRows = cached ? cached.all_evaluated : scanState.results;
    const filtered = filterAndSortScanResults(sourceRows, filterOpts);
    return {
      ...scanState,
      passed_count: filtered.length,
      results: filtered,
    };
  }

  return {
    ...scanState,
    results: [...scanState.results],
  };
}

export function isScannerRunning(): boolean {
  return scanState.is_scanning;
}

async function computeMarketScanBucket(
  includePb: boolean,
  maxStocks?: number
): Promise<ScanCacheBucket> {
  const key = getCacheKey(includePb);
  const existingFlight = inFlightScans.get(key);
  if (existingFlight && !maxStocks) return existingFlight;

  const task = (async (): Promise<ScanCacheBucket> => {
    const t0 = Date.now();
    let stocks = getCompanyList(includePb);
    if (maxStocks && maxStocks > 0) {
      stocks = stocks.slice(0, maxStocks);
    }
    const totalCount = stocks.length;

    Object.assign(scanState, {
      is_scanning: true,
      total: totalCount,
      current: 0,
      percent: 0.0,
      current_stock: '',
      current_name: '',
      passed_count: 0,
      status_text: `開始多工作業掃描全市場共 ${totalCount} 檔上市公司...`,
      step: 1,
      results: [],
      total_scanned: 0,
      evaluated_count: 0,
      cache_hit: false,
      data_version: store.dataVersion,
      include_pb: includePb,
      duration_ms: 0,
      error: null,
      started_at: nowStr(),
      completed_at: null,
    });

    const evaluatedRows: Record<string, unknown>[] = [];
    const CHUNK = 20;

    for (let i = 0; i < totalCount; i += CHUNK) {
      const slice = stocks.slice(i, i + CHUNK);
      for (const item of slice) {
        const res = peValuation({
          stock_id: item.stock_id,
          shares_outstanding: item.shares_outstanding || null,
          allow_pb_mode: includePb,
        });
        if (res.status === '完成') {
          res.company_name = item.short_name || item.company_name;
          res.industry = item.industry_name;
          evaluatedRows.push(buildSummaryRow(res, item.industry_code));
        }
      }

      const completed = Math.min(i + slice.length, totalCount);
      const last = slice[slice.length - 1];
      const pct = totalCount > 0 ? roundTo((completed / totalCount) * 100, 1) : 100;
      scanState.current = completed;
      scanState.percent = pct;
      scanState.current_stock = last?.stock_id ?? '';
      scanState.current_name = last?.short_name || last?.company_name || '';
      scanState.step = pct < 25 ? 1 : pct < 75 ? 2 : pct < 95 ? 3 : 4;
      scanState.status_text = `正在評估 ${scanState.current_stock} ${scanState.current_name} (${completed}/${totalCount} 檔, ${pct}%)`;
      scanState.passed_count = evaluatedRows.length;

      await yieldEventLoop();
    }

    evaluatedRows.sort((a, b) => Number(b['最佳盈虧比'] ?? 0) - Number(a['最佳盈虧比'] ?? 0));
    const completedAt = nowStr();
    const durationMs = Date.now() - t0;

    const bucket: ScanCacheBucket = {
      cache_key: key,
      data_version: store.dataVersion,
      include_pb: includePb,
      total_scanned: totalCount,
      evaluated_count: evaluatedRows.length,
      computed_at: completedAt,
      duration_ms: durationMs,
      all_evaluated: evaluatedRows,
    };

    if (!maxStocks) {
      scanMemoryCache.set(key, bucket);
      try {
        store.db.saveScanCache({
          cache_key: key,
          data_version: bucket.data_version,
          include_pb: includePb,
          total_scanned: totalCount,
          payload_json: JSON.stringify(evaluatedRows),
          computed_at: completedAt,
        });
      } catch (err) {
        console.warn('[Scanner] Failed to save SQLite scan cache:', (err as Error).message);
      }
    }

    return bucket;
  })();

  if (!maxStocks) {
    inFlightScans.set(key, task);
  }
  try {
    return await task;
  } finally {
    if (!maxStocks) {
      inFlightScans.delete(key);
    }
  }
}

export async function runFullMarketScan(
  optsOrThreshold: number | ScanFilterOptions = RR_THRESHOLD,
  maxStocksArg?: number
): Promise<{
  total_scanned: number;
  total_passed: number;
  evaluated_count: number;
  cache_hit: boolean;
  data_version: number;
  duration_ms: number;
  computed_at: string;
  results: Record<string, unknown>[];
}> {
  const opts: ScanFilterOptions =
    typeof optsOrThreshold === 'number'
      ? { rr_threshold: optsOrThreshold, max_stocks: maxStocksArg }
      : optsOrThreshold;

  const rrThreshold = Number.isFinite(Number(opts.rr_threshold))
    ? Number(opts.rr_threshold)
    : RR_THRESHOLD;
  const includePb = Boolean(opts.include_pb);
  const force = Boolean(opts.force);
  const maxStocks = opts.max_stocks ?? maxStocksArg;

  try {
    const t0 = Date.now();
    let bucket: ScanCacheBucket | null = null;
    let cacheHit = false;

    if (!force && !maxStocks) {
      bucket = getCachedScanBucket(includePb);
      if (bucket) {
        cacheHit = true;
      }
    }

    if (!bucket) {
      bucket = await computeMarketScanBucket(includePb, maxStocks);
    }

    const filtered = filterAndSortScanResults(bucket.all_evaluated, {
      ...opts,
      rr_threshold: rrThreshold,
    });
    const elapsedMs = cacheHit ? Date.now() - t0 : bucket.duration_ms;

    const doneMsg = cacheHit
      ? `⚡ 已命中快取結果 (v${bucket.data_version}, ${elapsedMs}ms)：${bucket.total_scanned} 檔中篩選出 ${filtered.length} 檔（盈虧比 >= ${rrThreshold}）`
      : `全市場掃描完成 (${elapsedMs}ms)：共 ${bucket.total_scanned} 檔掃描，${filtered.length} 檔通過評估（盈虧比 >= ${rrThreshold}）`;

    scanState.is_scanning = false;
    scanState.percent = 100.0;
    scanState.total = bucket.total_scanned;
    scanState.current = bucket.total_scanned;
    scanState.step = 4;
    scanState.status_text = doneMsg;
    scanState.results = filtered;
    scanState.total_scanned = bucket.total_scanned;
    scanState.evaluated_count = bucket.evaluated_count;
    scanState.cache_hit = cacheHit;
    scanState.data_version = bucket.data_version;
    scanState.include_pb = includePb;
    scanState.duration_ms = elapsedMs;
    scanState.error = null;
    scanState.completed_at = bucket.computed_at;

    return {
      total_scanned: bucket.total_scanned,
      total_passed: filtered.length,
      evaluated_count: bucket.evaluated_count,
      cache_hit: cacheHit,
      data_version: bucket.data_version,
      duration_ms: elapsedMs,
      computed_at: bucket.computed_at,
      results: filtered,
    };
  } catch (err) {
    scanState.is_scanning = false;
    scanState.error = (err as Error).message;
    scanState.status_text = `掃描發生錯誤: ${(err as Error).message}`;
    return {
      total_scanned: 0,
      total_passed: 0,
      evaluated_count: 0,
      cache_hit: false,
      data_version: store.dataVersion,
      duration_ms: 0,
      computed_at: nowStr(),
      results: [],
    };
  }
}
