import {
  TARGET_MIN_PRICE_YEARS,
  TARGET_MIN_QUARTERS,
  TARGET_MIN_REVENUE_MONTHS,
  evaluateStockCompleteness,
  parseListedYearsAgo,
  resolveDesiredHistoryDepth,
} from './completeness.js';
import { getFilingSeasonStatus, getExpectedLatestMopsQuarterForCompany } from './mopsCalendar.js';
import { getCompanyList, store } from './store.js';
import { probeYfinanceAvailability } from './yfinanceFallback.js';

export type HealthLight = 'green' | 'yellow' | 'red';
export type DataDimensionKey =
  | 'quotes'
  | 'monthly_revenue'
  | 'mops_financials'
  | 'annual_prices'
  | 'shareholding';

export interface DimensionHealthSummary {
  key: DataDimensionKey;
  label: string;
  ready_count: number;
  target_count: number;
  missing_count: number;
  coverage_pct: number;
  latest_period: string;
  status: HealthLight;
  note: string;
}

export interface HealthMissingItem {
  stock_id: string;
  company_name: string;
  industry: string;
  dimension: DataDimensionKey;
  reason_code: string;
  reason_label: string;
  source: string;
  retry_count: number;
  detail: string;
  last_attempt_at: string;
}

export interface DataHealthReport {
  traffic_light: HealthLight;
  needs_sync: boolean;
  recommendation: string;
  checked_at: string;
  benchmark_date: string | null;
  expected_latest_quarter: string;
  filing_season_label: string;
  total_companies: number;
  complete_for_scan_count: number;
  dimensions: DimensionHealthSummary[];
  flag_summary: Record<string, number>;
  last_checkpoints: ReturnType<typeof store.db.getSyncCheckpoints>;
  yfinance_status: Awaited<ReturnType<typeof probeYfinanceAvailability>>;
  missing_total: number;
  missing_items: HealthMissingItem[];
}

export const REASON_LABELS: Record<string, string> = {
  ok: '正常達標',
  pending_queue: '尚未輪到補齊',
  transient_timeout: '暫時逾時（可重試）',
  rate_limited: '來源限流（可重試）',
  http_error: '來源 HTTP 異常',
  network_error: '網路連線錯誤',
  no_source_history: '來源無歷史資料',
  new_listing: '新掛牌年數不足',
  partial_data: '部分年度／期別缺漏',
  overdue_quarter: '逾期缺最新法定財報',
};

const REASON_PRIORITY: Record<string, number> = {
  transient_timeout: 0,
  rate_limited: 1,
  http_error: 2,
  network_error: 3,
  overdue_quarter: 4,
  partial_data: 5,
  pending_queue: 6,
  no_source_history: 7,
  new_listing: 8,
};

function formatYmdIso(ymd: string | null | undefined): string | null {
  const digits = String(ymd ?? '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(digits)) return null;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

function pct(done: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((done / total) * 1000) / 10;
}

export function evaluateTrafficLight(params: {
  totalCompanies: number;
  benchmarkDate: string | null;
  quotesReady: number;
  revReady: number;
  finReady: number;
  overdueFinCount: number;
  priceReady: number;
  retryableFlagCount: number;
  inSeasonWindow: boolean;
}): { traffic_light: HealthLight; needs_sync: boolean; recommendation: string } {
  const {
    totalCompanies,
    benchmarkDate,
    quotesReady,
    revReady,
    finReady,
    overdueFinCount,
    priceReady,
    retryableFlagCount,
    inSeasonWindow,
  } = params;

  if (totalCompanies === 0 || !benchmarkDate || quotesReady === 0) {
    return {
      traffic_light: 'red',
      needs_sync: true,
      recommendation: '缺少基礎公司清單或收盤行情基準日，請立即執行「完整同步＋補齊財報」。',
    };
  }

  const finRatio = finReady / totalCompanies;
  const revRatio = revReady / totalCompanies;
  const priceRatio = priceReady / totalCompanies;

  if (finRatio < 0.7 || revRatio < 0.7 || overdueFinCount >= 50) {
    const reasons: string[] = [];
    if (finRatio < 0.7) reasons.push(`季報/CFO 僅達 ${(finRatio * 100).toFixed(1)}%`);
    if (revRatio < 0.7) reasons.push(`月營收僅達 ${(revRatio * 100).toFixed(1)}%`);
    if (overdueFinCount >= 50) reasons.push(`逾期缺最新法定財報 ${overdueFinCount} 檔`);
    return {
      traffic_light: 'red',
      needs_sync: true,
      recommendation: `建議立即執行同步（${reasons.join('、')}）。`,
    };
  }

  if (priceRatio < 0.85 || finRatio < 0.9 || revRatio < 0.9 || retryableFlagCount > 0 || overdueFinCount > 0) {
    const notes: string[] = [];
    if (priceRatio < 0.85) notes.push(`年度股價覆蓋率 ${(priceRatio * 100).toFixed(1)}%`);
    if (retryableFlagCount > 0) notes.push(`暫時失敗可重試 ${retryableFlagCount} 檔`);
    if (overdueFinCount > 0) notes.push(`逾期財報待補 ${overdueFinCount} 檔`);
    if (revRatio < 0.9) notes.push(`月營收待補 ${totalCompanies - revReady} 檔`);
    if (inSeasonWindow) notes.push('目前處於法定財報申報期間');
    return {
      traffic_light: 'yellow',
      needs_sync: true,
      recommendation: `基礎行情已就緒，建議適時執行補齊（${notes.join('、') || '尚有部分缺漏'}）。`,
    };
  }

  return {
    traffic_light: 'green',
    needs_sync: false,
    recommendation: '五大核心資料維度覆蓋完整且無逾期財報，目前免執行全市場同步。',
  };
}

export async function buildDataHealthReport(opts: {
  dimension?: string;
  search?: string;
  limit?: number;
} = {}): Promise<DataHealthReport> {
  const now = new Date();
  const checkedAt = now.toISOString().slice(0, 19).replace('T', ' ');
  const season = getFilingSeasonStatus(now);
  const companies = getCompanyList();
  const total = companies.length;
  const benchmarkDate = formatYmdIso(store.lastQuoteDate);
  const expQ = getExpectedLatestMopsQuarterForCompany(now, null);
  const expectedQuarter = `${expQ.year}Q${expQ.quarter}`;

  const allFlags = store.db.getStockDataFlags();
  const flagByKey = new Map<string, (typeof allFlags)[number]>();
  const flagSummary: Record<string, number> = {};
  let retryableFlagCount = 0;

  for (const f of allFlags) {
    flagByKey.set(`${f.stock_id}:${f.dimension}`, f);
    if (f.reason_code !== 'ok') {
      flagSummary[f.reason_code] = (flagSummary[f.reason_code] ?? 0) + 1;
    }
    if (
      f.reason_code === 'transient_timeout' ||
      f.reason_code === 'rate_limited' ||
      f.reason_code === 'http_error' ||
      f.reason_code === 'network_error'
    ) {
      retryableFlagCount += 1;
    }
  }

  const watchlistIds = new Set(store.db.getWatchlist().map((w) => w.stock_id));

  let quotesReady = 0;
  let revReady = 0;
  let finReady = 0;
  let overdueFinCount = 0;
  let priceReady = 0;
  let shareReady = 0;
  let completeForScanCount = 0;
  let latestRevYm = '';
  let latestPriceYear = 0;
  let latestFinQuarter = '';

  const missingCandidates: HealthMissingItem[] = [];
  const priorYear = now.getFullYear() - 1;

  for (const c of companies) {
    const sid = c.stock_id;
    const compName = c.short_name || c.company_name || sid;
    const ind = c.industry_name || '—';
    const depth = resolveDesiredHistoryDepth(sid, now);
    const report = evaluateStockCompleteness(sid);

    if (report.complete) completeForScanCount += 1;

    // 1. Quotes
    if (report.metrics.has_quote) {
      quotesReady += 1;
    } else {
      missingCandidates.push({
        stock_id: sid,
        company_name: compName,
        industry: ind,
        dimension: 'quotes',
        reason_code: 'pending_queue',
        reason_label: REASON_LABELS.pending_queue,
        source: 'twse_bwibbu',
        retry_count: 0,
        detail: '缺少最新收盤行情與本益比資料',
        last_attempt_at: '',
      });
    }

    // 2. Monthly revenue
    const revRows = store.monthlyRevenues.get(sid) ?? [];
    for (const r of revRows) {
      if (r.data_ym && r.data_ym > latestRevYm) latestRevYm = r.data_ym;
    }
    if (report.metrics.revenue_months >= depth.minRevenueMonths) {
      revReady += 1;
    } else {
      const f = flagByKey.get(`${sid}:monthly_revenue`);
      const listedYrs = parseListedYearsAgo(c.listed_date, now);
      const rc = f?.reason_code && f.reason_code !== 'ok'
        ? f.reason_code
        : listedYrs !== null && listedYrs < 2.5
        ? 'new_listing'
        : revRows.length > 0
        ? 'partial_data'
        : 'pending_queue';
      missingCandidates.push({
        stock_id: sid,
        company_name: compName,
        industry: ind,
        dimension: 'monthly_revenue',
        reason_code: rc,
        reason_label: REASON_LABELS[rc] || rc,
        source: f?.source || 'mops_batch',
        retry_count: Number(f?.retry_count ?? 0),
        detail: f?.detail || `現有 ${report.metrics.revenue_months}/${depth.minRevenueMonths} 個月營收`,
        last_attempt_at: f?.last_attempt_at || '',
      });
    }

    // 3. MOPS quarterly financials & CFO
    const mopsRows = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated);
    for (const m of mopsRows) {
      const lbl = `${m.year}Q${m.quarter}`;
      if (lbl > latestFinQuarter) latestFinQuarter = lbl;
    }
    const finOk =
      report.metrics.mops_quarters >= depth.minQuarters &&
      report.metrics.cfo_quarters >= depth.minQuarters &&
      report.metrics.has_latest_quarter;
    if (finOk) {
      finReady += 1;
    } else {
      if (!report.metrics.has_latest_quarter) overdueFinCount += 1;
      const f = flagByKey.get(`${sid}:mops_financials`);
      const rc = f?.reason_code && f.reason_code !== 'ok'
        ? f.reason_code
        : !report.metrics.has_latest_quarter && mopsRows.length > 0
        ? 'overdue_quarter'
        : mopsRows.length > 0
        ? 'partial_data'
        : 'pending_queue';
      missingCandidates.push({
        stock_id: sid,
        company_name: compName,
        industry: ind,
        dimension: 'mops_financials',
        reason_code: rc,
        reason_label: REASON_LABELS[rc] || rc,
        source: f?.source || 'mops_batch',
        retry_count: Number(f?.retry_count ?? 0),
        detail:
          f?.detail ||
          `財報 ${report.metrics.mops_quarters}/${depth.minQuarters} 季 · CFO ${report.metrics.cfo_quarters}/${depth.minQuarters} 季${!report.metrics.has_latest_quarter ? ` · 缺 ${report.expected_latest_quarter}` : ''}`,
        last_attempt_at: f?.last_attempt_at || '',
      });
    }

    // 4. Annual prices
    const priceRows = store.annualPrices.get(sid) ?? [];
    for (const p of priceRows) {
      if (p.year > latestPriceYear) latestPriceYear = p.year;
    }
    const hasPriorYear = priceRows.some((p) => p.year === priorYear && p.price_high > 0);
    if (report.metrics.annual_price_years >= depth.minPriceYears && (hasPriorYear || priceRows.length >= depth.minPriceYears)) {
      priceReady += 1;
    } else {
      const f = flagByKey.get(`${sid}:annual_prices`);
      const listedYrs = parseListedYearsAgo(c.listed_date, now);
      const rc = f?.reason_code && f.reason_code !== 'ok'
        ? f.reason_code
        : listedYrs !== null && listedYrs < 3.5
        ? 'new_listing'
        : 'pending_queue';
      missingCandidates.push({
        stock_id: sid,
        company_name: compName,
        industry: ind,
        dimension: 'annual_prices',
        reason_code: rc,
        reason_label: REASON_LABELS[rc] || rc,
        source: f?.source || '',
        retry_count: Number(f?.retry_count ?? 0),
        detail: f?.detail || `現有 ${report.metrics.annual_price_years}/${depth.minPriceYears} 年年度股價`,
        last_attempt_at: f?.last_attempt_at || '',
      });
    }

    // 5. Shareholding
    if (store.shareholding.has(sid)) {
      shareReady += 1;
    }
  }

  const dimStatus = (ready: number, reqPctGreen = 90, reqPctYellow = 70): HealthLight => {
    const p = pct(ready, total);
    if (p >= reqPctGreen) return 'green';
    if (p >= reqPctYellow) return 'yellow';
    return 'red';
  };

  const dimensions: DimensionHealthSummary[] = [
    {
      key: 'quotes',
      label: '每日收盤行情',
      ready_count: quotesReady,
      target_count: total,
      missing_count: Math.max(0, total - quotesReady),
      coverage_pct: pct(quotesReady, total),
      latest_period: benchmarkDate || '尚無資料',
      status: dimStatus(quotesReady, 95, 75),
      note: 'TWSE 日行情與收盤價',
    },
    {
      key: 'monthly_revenue',
      label: `月營收 (≥${TARGET_MIN_REVENUE_MONTHS}M)`,
      ready_count: revReady,
      target_count: total,
      missing_count: Math.max(0, total - revReady),
      coverage_pct: pct(revReady, total),
      latest_period: latestRevYm || '尚無資料',
      status: dimStatus(revReady, 90, 70),
      note: 'MOPS 月營收彙總表',
    },
    {
      key: 'mops_financials',
      label: `季報 / CFO (≥${TARGET_MIN_QUARTERS}Q)`,
      ready_count: finReady,
      target_count: total,
      missing_count: Math.max(0, total - finReady),
      coverage_pct: pct(finReady, total),
      latest_period: latestFinQuarter || '尚無資料',
      status: dimStatus(finReady, 90, 70),
      note: `應具最新期別 ${expectedQuarter}`,
    },
    {
      key: 'annual_prices',
      label: `年度股價 (≥${TARGET_MIN_PRICE_YEARS}Y)`,
      ready_count: priceReady,
      target_count: total,
      missing_count: Math.max(0, total - priceReady),
      coverage_pct: pct(priceReady, total),
      latest_period: latestPriceYear > 0 ? String(latestPriceYear) : '尚無資料',
      status: dimStatus(priceReady, 85, 50),
      note: 'TWSE 歷史年度股價',
    },
    {
      key: 'shareholding',
      label: '集保股權籌碼',
      ready_count: shareReady,
      target_count: total,
      missing_count: Math.max(0, total - shareReady),
      coverage_pct: pct(shareReady, total),
      latest_period: shareReady > 0 ? '依個股即時更新' : '尚未抓取',
      status: shareReady > 0 ? 'green' : 'yellow',
      note: '切換個股分頁時即時更新',
    },
  ];

  const light = evaluateTrafficLight({
    totalCompanies: total,
    benchmarkDate,
    quotesReady,
    revReady,
    finReady,
    overdueFinCount,
    priceReady,
    retryableFlagCount,
    inSeasonWindow: Boolean((season as any).is_filing_season || (season as any).in_window),
  });

  // Apply dimension & search filters for missing_items list
  const dimFilter = String(opts.dimension ?? '').trim();
  const q = String(opts.search ?? '').trim().toLowerCase();
  const limit = Math.max(10, Math.min(500, Number(opts.limit ?? 200)));

  const filteredMissing = missingCandidates.filter((item) => {
    if (dimFilter && dimFilter !== 'all' && item.dimension !== dimFilter) return false;
    if (q) {
      return (
        item.stock_id.toLowerCase().includes(q) ||
        item.company_name.toLowerCase().includes(q) ||
        item.industry.toLowerCase().includes(q) ||
        item.reason_label.toLowerCase().includes(q) ||
        item.detail.toLowerCase().includes(q)
      );
    }
    return true;
  });

  filteredMissing.sort((a, b) => {
    const pa = REASON_PRIORITY[a.reason_code] ?? 9;
    const pb = REASON_PRIORITY[b.reason_code] ?? 9;
    if (pa !== pb) return pa - pb;
    const wa = watchlistIds.has(a.stock_id) ? 0 : 1;
    const wb = watchlistIds.has(b.stock_id) ? 0 : 1;
    if (wa !== wb) return wa - wb;
    return a.stock_id.localeCompare(b.stock_id);
  });

  const yfinanceStatus = await probeYfinanceAvailability();

  return {
    traffic_light: light.traffic_light,
    needs_sync: light.needs_sync,
    recommendation: light.recommendation,
    checked_at: checkedAt,
    benchmark_date: benchmarkDate,
    expected_latest_quarter: expectedQuarter,
    filing_season_label: season.season_label,
    total_companies: total,
    complete_for_scan_count: completeForScanCount,
    dimensions,
    flag_summary: flagSummary,
    last_checkpoints: store.db.getSyncCheckpoints(),
    yfinance_status: yfinanceStatus,
    missing_total: filteredMissing.length,
    missing_items: filteredMissing.slice(0, limit),
  };
}
