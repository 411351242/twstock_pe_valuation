import { evaluateFinancialCriteria } from './financialEvaluator.js';
import { evaluateNormativeSpec } from './specAnalyzer.js';
import {
  AnnualPriceRow,
  CashDividendInfo,
  IncomeStatementRow,
  MonthlyRevenueRow,
  getAnnualPriceRange,
  getDynamicIndustryBenchmark,
  getEpsData,
  getImpliedEpsFromPe,
  getIncomeStatement,
  getLatestCashDividendInfo,
  getLatestRevenueMonth,
  getMonthlyRevenue,
  getNormalizedMopsQuarters,
  getPeRatio,
  isExcludedIndustry,
  safeNumeric,
  store,
  toWesternYear,
} from './store.js';

// 雙軌估值引擎常數：
// - RR_THRESHOLD (1.5)：與 9 項財務檢核指標 #9 及市場掃描預設篩選門檻統一
export const EPS_MIN_THRESHOLD = 0.1;
export const PE_UPPER_LIMIT = 150;
export const PB_UPPER_LIMIT = 12;
export const RR_THRESHOLD = 1.5;
export const MIN_DOWNSIDE_DENOM = 0.02;

export interface QualityWarning {
  code: string;
  severity: 'danger' | 'warning' | 'info';
  stage: string;
  title: string;
  detail: string;
}

class ValuationSkipError extends Error {}

function mean(arr: number[]): number {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function sampleStd(arr: number[]): number {
  if (arr.length <= 1) return 0;
  const m = mean(arr);
  const sq = arr.reduce((acc, v) => acc + (v - m) ** 2, 0);
  return Math.sqrt(sq / (arr.length - 1));
}

function roundTo(val: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(val * f) / f;
}

function epsFallback(
  knownQuarterlyEps: number[],
  bwibbu: { implied_ttm_eps?: number } | null
): number {
  const ttmEps = bwibbu?.implied_ttm_eps ?? NaN;
  const kq = knownQuarterlyEps.length;
  let eps: number;

  if (kq > 0) {
    const estQEps = Number.isFinite(ttmEps) && ttmEps > 0 ? ttmEps / 4 : 0.0;
    eps = knownQuarterlyEps.reduce((a, b) => a + b, 0) + estQEps * (4 - kq);
  } else if (Number.isFinite(ttmEps) && ttmEps > EPS_MIN_THRESHOLD) {
    eps = ttmEps;
  } else {
    throw new ValuationSkipError('損益表無資料且無有效市場 EPS，無法進行估值');
  }

  if (Math.abs(eps) < EPS_MIN_THRESHOLD) {
    throw new ValuationSkipError(`Fallback EPS=${eps.toFixed(4)} 過小，無法進行估值`);
  }
  return eps;
}

export interface RevenueEstimateResult {
  est_annual_revenue: number;
  latest_year: number;
  latest_month: number;
  latest_ym: string;
  ytd_revenue: number;
  method: 'full_year_actual' | 'seasonal_adjusted' | 'linear_run_rate';
  seasonal_ytd_share: number | null;
}

function step1EstimateFullYearRevenue(monthlyRows: MonthlyRevenueRow[]): RevenueEstimateResult {
  if (!monthlyRows.length) {
    throw new ValuationSkipError('月營收資料不足，無法推估全年營收');
  }

  const latest = monthlyRows[0];
  const latestYear = Number(latest.year) || new Date().getFullYear();
  const latestMonth = Math.min(
    12,
    Math.max(1, Number(latest.month) || getLatestRevenueMonth())
  );
  const latestYm = String(latest.data_ym || `${latestYear - 1911}${String(latestMonth).padStart(2, '0')}`);

  let ytd = safeNumeric(latest.rev_ytd, NaN);
  if (!Number.isFinite(ytd) || ytd <= 0) {
    // Reconstruct YTD from same-year monthly rows if rev_ytd wasn't reported
    const sameYearSum = monthlyRows
      .filter((r) => Number(r.year) === latestYear && Number(r.month) <= latestMonth)
      .reduce((acc, r) => acc + Math.max(0, safeNumeric(r.rev_month, 0)), 0);
    if (sameYearSum > 0) {
      ytd = sameYearSum;
    } else {
      const singleM = safeNumeric(latest.rev_month, NaN);
      if (Number.isFinite(singleM) && singleM > 0) {
        return {
          est_annual_revenue: singleM * 12,
          latest_year: latestYear,
          latest_month: 1,
          latest_ym: latestYm,
          ytd_revenue: singleM,
          method: 'linear_run_rate',
          seasonal_ytd_share: null,
        };
      }
      throw new ValuationSkipError(`累計營收異常：${ytd}`);
    }
  }

  if (latestMonth === 12) {
    return {
      est_annual_revenue: ytd,
      latest_year: latestYear,
      latest_month: 12,
      latest_ym: latestYm,
      ytd_revenue: ytd,
      method: 'full_year_actual',
      seasonal_ytd_share: 1.0,
    };
  }

  const linearEst = (ytd / latestMonth) * 12;

  // Attempt seasonality adjustment using prior year's same-month YTD vs prior full-year total
  const prevYear = latestYear - 1;
  const prevSameMonth = monthlyRows.find(
    (r) => Number(r.year) === prevYear && Number(r.month) === latestMonth
  );
  const prevDec = monthlyRows.find((r) => Number(r.year) === prevYear && Number(r.month) === 12);

  let prevFullYear = safeNumeric(prevDec?.rev_ytd, NaN);
  if (!Number.isFinite(prevFullYear) || prevFullYear <= 0) {
    const prevMonths = monthlyRows.filter((r) => Number(r.year) === prevYear);
    if (prevMonths.length === 12) {
      prevFullYear = prevMonths.reduce((s, r) => s + Math.max(0, safeNumeric(r.rev_month, 0)), 0);
    }
  }

  let prevSameYtd = safeNumeric(prevSameMonth?.rev_ytd, NaN);
  if ((!Number.isFinite(prevSameYtd) || prevSameYtd <= 0) && prevSameMonth) {
    const partial = monthlyRows.filter(
      (r) => Number(r.year) === prevYear && Number(r.month) <= latestMonth
    );
    if (partial.length === latestMonth) {
      prevSameYtd = partial.reduce((s, r) => s + Math.max(0, safeNumeric(r.rev_month, 0)), 0);
    }
  }

  if (
    Number.isFinite(prevSameYtd) &&
    Number.isFinite(prevFullYear) &&
    prevSameYtd > 0 &&
    prevFullYear > prevSameYtd * 0.99
  ) {
    const ytdShare = prevSameYtd / prevFullYear;
    const linearShare = latestMonth / 12;
    // Accept seasonality weights within realistic bounds around calendar share
    if (ytdShare >= Math.max(0.06, linearShare * 0.5) && ytdShare <= Math.min(0.98, linearShare * 1.8)) {
      const pureSeasonal = ytd / ytdShare;
      // Blend 70% seasonal + 30% linear and clamp to prevent single-year anomalies from skewing
      const blended = pureSeasonal * 0.7 + linearEst * 0.3;
      const clamped = Math.max(linearEst * 0.65, Math.min(linearEst * 1.45, blended));
      return {
        est_annual_revenue: clamped,
        latest_year: latestYear,
        latest_month: latestMonth,
        latest_ym: latestYm,
        ytd_revenue: ytd,
        method: 'seasonal_adjusted',
        seasonal_ytd_share: roundTo(ytdShare, 4),
      };
    }
  }

  return {
    est_annual_revenue: linearEst,
    latest_year: latestYear,
    latest_month: latestMonth,
    latest_ym: latestYm,
    ytd_revenue: ytd,
    method: 'linear_run_rate',
    seasonal_ytd_share: null,
  };
}

function step2EstimateAnnualNetIncome(
  incomeRows: IncomeStatementRow[],
  estAnnualRev: number,
  nQuarters = 4
) {
  if (!incomeRows.length) {
    throw new ValuationSkipError('損益表資料不足');
  }
  const recent = incomeRows.filter((r) => r.revenue > 0).slice(0, nQuarters);
  if (!recent.length) {
    throw new ValuationSkipError('損益表無有效單季營收資料');
  }
  if (recent.some((r) => r.net_income < 0)) {
    throw new ValuationSkipError('近期有虧損季度，本益比法不適用');
  }

  let validMargins = recent
    .filter((r) => r.revenue > 0 && Number.isFinite(r.net_income / r.revenue))
    .map((r) => r.net_income / r.revenue);

  if (!validMargins.length) {
    throw new ValuationSkipError('無法計算稅後淨利率');
  }

  const mMean = mean(validMargins);
  const cv = mMean !== 0 ? sampleStd(validMargins) / mMean : Infinity;
  let quartersUsed = validMargins.length;
  if (cv > 0.5 && validMargins.length >= 4) {
    validMargins = validMargins.slice(0, 2);
    quartersUsed = 2;
  }

  const avgMargin = mean(validMargins);
  if (!Number.isFinite(avgMargin) || avgMargin <= 0) {
    throw new ValuationSkipError('平均稅後淨利率 <= 0，稅後淨利不可為負，本益比法不適用');
  }
  const estNi = estAnnualRev * avgMargin;
  const estQNi = estNi / 4;

  return {
    avg_net_margin: avgMargin,
    est_annual_net_income: estNi,
    est_quarterly_net_income: estQNi,
    quarters_used: quartersUsed,
    cv,
  };
}

function step3EstimateEpsThisYear(
  estAnnualNi: number,
  sharesOutstanding: number,
  knownQuarterlyEps: number[],
  estQuarterlyNi: number
): number {
  if (sharesOutstanding <= 0) {
    throw new ValuationSkipError('股數異常（<= 0）');
  }
  const kq = Math.min(4, Math.max(0, knownQuarterlyEps.length));
  const uq = Math.max(0, 4 - kq);

  let eps: number;
  if (kq === 0) {
    eps = (estAnnualNi * 1000) / sharesOutstanding;
  } else {
    const knownSum = knownQuarterlyEps.slice(0, 4).reduce((a, b) => a + b, 0);
    const estUnknown = ((estQuarterlyNi * 1000) / sharesOutstanding) * uq;
    eps = knownSum + estUnknown;
  }

  if (Math.abs(eps) < EPS_MIN_THRESHOLD) {
    throw new ValuationSkipError(`預估 EPS=${eps.toFixed(4)} 過小，P/E 計算失真`);
  }
  return eps;
}

export interface RevenueGrowthDetails {
  growth_rate: number;
  geo_mean_growth: number;
  latest_month_yoy: number;
  window_type: 'prior_year_6m' | 'recent_fallback';
  window_label: string;
  months_used: number;
}

function formatYmIdx(idx: number): string {
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return `${y}/${String(m).padStart(2, '0')}`;
}

function step4EstimateRevenueGrowthDetails(
  monthlyRows: MonthlyRevenueRow[],
  nMonths = 6
): RevenueGrowthDetails {
  if (!monthlyRows.length) {
    throw new ValuationSkipError('無月營收年增率資料');
  }
  const sorted = [...monthlyRows].sort((a, b) =>
    b.year !== a.year ? b.year - a.year : b.month - a.month
  );

  const latest = sorted[0];
  const latestYear = Number(latest.year);
  const latestMonth = Math.min(12, Math.max(1, Number(latest.month)));
  const latestYoyRaw = safeNumeric(latest.rev_yoy_pct, NaN);

  const latestIdx = latestYear * 12 + (latestMonth - 1);
  const priorEndIdx = latestIdx - 12;
  const priorStartIdx = priorEndIdx - (nMonths - 1);

  const priorWindowRows = sorted.filter((r) => {
    const idx = Number(r.year) * 12 + (Number(r.month) - 1);
    return idx >= priorStartIdx && idx <= priorEndIdx && Number.isFinite(r.rev_yoy_pct);
  });

  const minRequiredPrior = Math.min(3, nMonths);
  let windowRows: MonthlyRevenueRow[];
  let windowType: 'prior_year_6m' | 'recent_fallback';
  let windowLabel: string;

  if (priorWindowRows.length >= minRequiredPrior) {
    windowRows = priorWindowRows;
    windowType = 'prior_year_6m';
    windowLabel = `去年同期 ${formatYmIdx(priorStartIdx)}–${formatYmIdx(priorEndIdx)}（${priorWindowRows.length} 個月）`;
  } else {
    windowRows = sorted.filter((r) => Number.isFinite(r.rev_yoy_pct)).slice(0, nMonths);
    windowType = 'recent_fallback';
    windowLabel = `近 ${windowRows.length} 個月營收（去年同期資料不足，改採近月）`;
  }

  if (!windowRows.length) {
    throw new ValuationSkipError('年增率資料不足');
  }

  const yoyDecimal = windowRows.map((r) => Math.max(-0.95, Number(r.rev_yoy_pct) / 100.0));
  const product = yoyDecimal.reduce((acc, v) => acc * (1 + v), 1);
  const geoMeanRaw = product >= 0 ? product ** (1 / yoyDecimal.length) - 1 : -1;
  const latestYoy = Number.isFinite(latestYoyRaw)
    ? Math.max(-0.95, latestYoyRaw / 100.0)
    : yoyDecimal[0];
  const geoMean = Number.isFinite(geoMeanRaw) ? geoMeanRaw : latestYoy;
  const growthRate = Math.min(geoMean, latestYoy);

  return {
    growth_rate: growthRate,
    geo_mean_growth: geoMean,
    latest_month_yoy: latestYoy,
    window_type: windowType,
    window_label: windowLabel,
    months_used: windowRows.length,
  };
}

function step5EstimateEpsNextYear(
  estAnnualNi: number,
  sharesOutstanding: number,
  growthRate: number
) {
  const nextNi = estAnnualNi * (1 + growthRate);
  const nextEps = (nextNi * 1000) / sharesOutstanding;

  if (nextEps <= 0 || !Number.isFinite(nextEps)) {
    throw new ValuationSkipError(`預估明年EPS=${nextEps.toFixed(4)}，不適用本益比法`);
  }
  return {
    est_next_net_income: nextNi,
    est_next_eps: nextEps,
    revenue_growth_rate: growthRate,
  };
}

interface PeRangeRow {
  year: number;
  eps: number;
  price_high: number;
  price_low: number;
  avg_close: number;
  adj_avg_close?: number;
  adj_close_end?: number;
  pe_high: number;
  pe_low: number;
}

interface PbRangeRow {
  year: number;
  nav_per_share: number;
  eps: number | null;
  price_high: number;
  price_low: number;
  avg_close: number;
  adj_avg_close?: number;
  adj_close_end?: number;
  pb_high: number;
  pb_low: number;
}

function step6BuildPeRange(
  annualPriceRows: AnnualPriceRow[],
  epsByYear: Record<number, number>,
  currentPrice?: number
): { rows: PeRangeRow[]; peGrowth?: number; epsGrowth?: number } {
  const validRows = annualPriceRows.filter((r) => r.price_high > 0 && r.price_low > 0);
  let alpha = 1.6;
  if (validRows.length > 0) {
    const rawAlpha = mean(validRows.map((r) => r.price_high / r.price_low));
    alpha = Math.max(1.2, Math.min(3.0, rawAlpha));
  }

  const records: PeRangeRow[] = [];
  const sortedEntries = Object.entries(epsByYear)
    .map(([y, eps]) => [Number(y), Number(eps)] as const)
    .sort((a, b) => a[0] - b[0]);

  for (const [year, eps] of sortedEntries) {
    if (eps <= 0 || Math.abs(eps) < EPS_MIN_THRESHOLD) continue;
    const row = annualPriceRows.find((r) => r.year === year);
    let ph: number;
    let pl: number;
    let avgClose: number;
    if (!row) {
      if (currentPrice && currentPrice > 0) {
        ph = currentPrice * Math.sqrt(alpha);
        pl = currentPrice / Math.sqrt(alpha);
        avgClose = currentPrice;
      } else {
        continue;
      }
    } else {
      ph = safeNumeric(row.price_high);
      pl = safeNumeric(row.price_low);
      if (Math.abs(ph - pl) < 1e-3) {
        ph = ph * Math.sqrt(alpha);
        pl = pl / Math.sqrt(alpha);
      }
      const rawAvg = safeNumeric(row.avg_close, 0);
      avgClose = rawAvg > 0 ? rawAvg : (ph + pl) / 2;
    }

    if (!Number.isFinite(ph) || !Number.isFinite(pl) || ph <= 0 || pl <= 0) continue;

    let peH = ph / eps;
    let peL = pl / eps;
    if (peH > PE_UPPER_LIMIT) peH = PE_UPPER_LIMIT;
    if (peL < 3.0) peL = 3.0;
    if (peL >= peH) peL = peH * 0.5;

    const adjAvg = row ? safeNumeric(row.adj_avg_close, 0) : 0;
    const adjEnd = row ? safeNumeric(row.adj_close_end, 0) : 0;

    records.push({
      year,
      eps,
      price_high: ph,
      price_low: pl,
      avg_close: roundTo(avgClose, 2),
      ...(adjAvg > 0 ? { adj_avg_close: roundTo(adjAvg, 2) } : {}),
      ...(adjEnd > 0 ? { adj_close_end: roundTo(adjEnd, 2) } : {}),
      pe_high: peH,
      pe_low: peL,
    });
  }

  if (!records.length) {
    throw new ValuationSkipError('無法建立 P/E 歷史區間（資料不足）');
  }

  let peGrowth: number | undefined;
  let epsGrowth: number | undefined;
  if (records.length >= 2) {
    const prev = records[records.length - 2];
    const curr = records[records.length - 1];
    peGrowth = (curr.pe_high - prev.pe_high) / prev.pe_high;
    epsGrowth = (curr.eps - prev.eps) / prev.eps;
  }

  return { rows: records, peGrowth, epsGrowth };
}

export interface HistoricalPricePoint {
  year: number;
  price_high: number;
  price_low: number;
  avg_close: number;
  adj_avg_close?: number;
  adj_close_end?: number;
}

export interface HistoricalPriceRangeSummary {
  years_count: number;
  start_year: number | null;
  end_year: number | null;
  hist_high: number | null;
  hist_high_year: number | null;
  hist_low: number | null;
  hist_low_year: number | null;
  overall_high: number | null;
  overall_low: number | null;
  price_current: number;
  position_pct: number | null;
  vs_high_pct: number | null;
  vs_low_pct: number | null;
  annual_series: HistoricalPricePoint[];
}

function buildHistoricalPriceRangeSummary(
  annualPriceRows: AnnualPriceRow[],
  priceCurrent: number
): HistoricalPriceRangeSummary {
  const series: HistoricalPricePoint[] = [];
  const sorted = [...annualPriceRows].sort((a, b) => a.year - b.year);
  for (const row of sorted) {
    const yr = Number(row.year);
    const ph = safeNumeric(row.price_high, 0);
    const pl = safeNumeric(row.price_low, 0);
    if (!Number.isInteger(yr) || ph <= 0 || pl <= 0) continue;
    const rawAvg = safeNumeric(row.avg_close, 0);
    const avgClose = rawAvg > 0 ? rawAvg : (ph + pl) / 2;
    const adjAvg = safeNumeric(row.adj_avg_close, 0);
    const adjEnd = safeNumeric(row.adj_close_end, 0);
    series.push({
      year: yr,
      price_high: roundTo(ph, 2),
      price_low: roundTo(pl, 2),
      avg_close: roundTo(avgClose, 2),
      ...(adjAvg > 0 ? { adj_avg_close: roundTo(adjAvg, 2) } : {}),
      ...(adjEnd > 0 ? { adj_close_end: roundTo(adjEnd, 2) } : {}),
    });
  }

  let histHigh: number | null = null;
  let histHighYear: number | null = null;
  let histLow: number | null = null;
  let histLowYear: number | null = null;

  for (const pt of series) {
    if (histHigh === null || pt.price_high > histHigh) {
      histHigh = pt.price_high;
      histHighYear = pt.year;
    }
    if (histLow === null || pt.price_low < histLow) {
      histLow = pt.price_low;
      histLowYear = pt.year;
    }
  }

  const cur = Number.isFinite(priceCurrent) && priceCurrent > 0 ? roundTo(priceCurrent, 2) : 0;
  const overallHigh =
    histHigh !== null && cur > 0
      ? roundTo(Math.max(histHigh, cur), 2)
      : histHigh !== null
      ? histHigh
      : cur > 0
      ? cur
      : null;
  const overallLow =
    histLow !== null && cur > 0
      ? roundTo(Math.min(histLow, cur), 2)
      : histLow !== null
      ? histLow
      : cur > 0
      ? cur
      : null;

  const currentYear = new Date().getFullYear();
  if (overallHigh !== null && cur > 0 && (histHigh === null || cur > histHigh)) {
    histHighYear = currentYear;
  }
  if (overallLow !== null && cur > 0 && (histLow === null || cur < histLow)) {
    histLowYear = currentYear;
  }

  let positionPct: number | null = null;
  if (overallHigh !== null && overallLow !== null && cur > 0 && overallHigh > overallLow) {
    positionPct = roundTo(
      Math.max(0, Math.min(100, ((cur - overallLow) / (overallHigh - overallLow)) * 100)),
      1
    );
  }
  const vsHighPct =
    overallHigh !== null && overallHigh > 0 && cur > 0
      ? roundTo(((cur - overallHigh) / overallHigh) * 100, 1)
      : null;
  const vsLowPct =
    overallLow !== null && overallLow > 0 && cur > 0
      ? roundTo(((cur - overallLow) / overallLow) * 100, 1)
      : null;

  return {
    years_count: series.length,
    start_year: series.length ? series[0].year : null,
    end_year: series.length ? series[series.length - 1].year : null,
    hist_high: histHigh,
    hist_high_year: histHighYear,
    hist_low: histLow,
    hist_low_year: histLowYear,
    overall_high: overallHigh,
    overall_low: overallLow,
    price_current: cur,
    position_pct: positionPct,
    vs_high_pct: vsHighPct,
    vs_low_pct: vsLowPct,
    annual_series: series,
  };
}

function step7EstimatePriceRange(peRows: PeRangeRow[], estNextEps: number) {
  const phAvg = mean(peRows.map((r) => r.pe_high));
  const plAvg = mean(peRows.map((r) => r.pe_low));
  const phLast = peRows[peRows.length - 1].pe_high;
  const plLast = peRows[peRows.length - 1].pe_low;

  return {
    conservative: {
      label: '本益比保守均值',
      pe_high_ref: phAvg,
      pe_low_ref: plAvg,
      price_upper: phAvg * estNextEps,
      price_lower: plAvg * estNextEps,
    },
    static_pe: {
      label: '本益比不動',
      pe_high_ref: phLast,
      pe_low_ref: plLast,
      price_upper: phLast * estNextEps,
      price_lower: plLast * estNextEps,
    },
  };
}

function step8CalculateRiskReward(
  priceCurrent: number,
  cashDiv: number,
  priceUpper: number,
  priceLower: number
) {
  const ref = priceCurrent - cashDiv;
  if (ref <= 0) {
    throw new ValuationSkipError(`參考價 (${ref.toFixed(2)}) 異常，請確認股價與現金股利`);
  }

  const upside = priceUpper / ref - 1;
  const downside = 1 - priceLower / ref;

  let rr: number;
  if (upside <= 0) {
    rr = 0.0;
  } else if (downside < MIN_DOWNSIDE_DENOM) {
    rr = Math.abs(upside / Math.max(MIN_DOWNSIDE_DENOM, Math.abs(downside)));
  } else {
    rr = upside / downside;
  }

  return {
    ref_price: ref,
    upside,
    downside,
    risk_reward: Math.round(Math.max(0.0, rr) * 100) / 100,
  };
}

export interface ClassificationItemDetail {
  id: string;
  label: string;
  severity: 'core' | 'minor';
  detail: string;
}

export interface ClassificationResult {
  tier: number;
  label: string;
  risk_reward: number;
  financial_ratio: number;
  core_passed_count: number;
  core_total_count: number;
  core_failed_count: number;
  minor_passed_count: number;
  minor_total_count: number;
  minor_failed_count: number;
  na_count: number;
  failed_core_items: ClassificationItemDetail[];
  failed_minor_items: ClassificationItemDetail[];
  na_items: ClassificationItemDetail[];
}

const TIER2_MIN_PASS_RATIO = 0.55;

function toFiniteOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * 依據最佳盈虧比、財務檢核指標（核心 9 項＋毛利率/費用率/淨利轉化率）與規範檢核
 * （滾動增量 5 項、現金部位佔比、負債比率、CFO/NI 三段含金量）產出 Tier 0–4 分級：
 * - 明確排除應收帳款天數 (DSO)，保留現金循環天數 (CCC)
 * - N/A 缺資料不扣分、不計入分母，另列於 na_items 供介面標註
 * - Tier 0: 盈虧比 < RR_THRESHOLD (1.5)
 * - Tier 4: 核心硬傷 0 項且小瑕疵 0 項（可評核項目 100% 通過）
 * - Tier 3: 核心硬傷 0 項但含小瑕疵（滾動增量 5 項 / 現金佔比 / CFO-NI 50~100%）
 * - Tier 2: 含核心硬傷且整體通過率 >= 55%
 * - Tier 1: 含核心硬傷且整體通過率 < 55%
 */
export function evaluateUnifiedTierClassification(params: {
  riskReward: number;
  financialEvaluation?: Record<string, any> | null;
  specEvaluation?: Record<string, any> | null;
}): ClassificationResult {
  const { riskReward, financialEvaluation, specEvaluation } = params;
  const checklist: Array<Record<string, any>> = Array.isArray(financialEvaluation?.checklist)
    ? financialEvaluation!.checklist
    : [];
  const checkById = new Map<number, Record<string, any>>();
  for (const c of checklist) {
    if (typeof c?.id === 'number') checkById.set(c.id, c);
  }

  const ind = (financialEvaluation?.industry_comparison ?? {}) as Record<string, any>;
  const cfm = (financialEvaluation?.cash_flow_matrix ?? {}) as Record<string, any>;
  const sec2 = (specEvaluation?.section2_thresholds ?? {}) as Record<string, any>;
  const opChecks: Array<Record<string, any>> = Array.isArray(sec2.operational_checks)
    ? sec2.operational_checks
    : [];
  const structChecks: Array<Record<string, any>> = Array.isArray(sec2.structure_checks)
    ? sec2.structure_checks
    : [];
  const structById = new Map<string, Record<string, any>>();
  for (const s of structChecks) {
    if (typeof s?.id === 'string') structById.set(s.id, s);
  }

  let corePassed = 0;
  let coreTotal = 0;
  let minorPassed = 0;
  let minorTotal = 0;
  const failedCoreItems: ClassificationItemDetail[] = [];
  const failedMinorItems: ClassificationItemDetail[] = [];
  const naItems: ClassificationItemDetail[] = [];

  const recordCheck = (
    id: string,
    label: string,
    severity: 'core' | 'minor',
    passed: boolean | null,
    detail: string
  ) => {
    if (passed === null) {
      naItems.push({ id, label, severity, detail: detail || 'N/A（資料不足或無法計算）' });
      return;
    }
    if (severity === 'core') {
      coreTotal += 1;
      if (passed) corePassed += 1;
      else failedCoreItems.push({ id, label, severity, detail });
    } else {
      minorTotal += 1;
      if (passed) minorPassed += 1;
      else failedMinorItems.push({ id, label, severity, detail });
    }
  };

  // 1. 公司規模 (>= 200 億) [Core]
  const c1 = checkById.get(1);
  if (c1) {
    recordCheck('market_cap', '公司規模 ≥ 200 億', 'core', Boolean(c1.passed), String(c1.detail || '未達 200 億元門檻'));
  }

  // 2. 獲利成長動能 [Core]
  const c2 = checkById.get(2);
  if (c2) {
    recordCheck('profit_growth', '營收或營益成長', 'core', Boolean(c2.passed), String(c2.detail || '成長率未達 > 0%'));
  }

  // 2b. 毛利率 (> 10%) [Core — 使用者確認為硬傷]
  const gmVal = toFiniteOrNull(ind.company_gross_margin);
  recordCheck(
    'gross_margin',
    '毛利率 > 10%',
    'core',
    gmVal === null ? null : gmVal > 10,
    gmVal === null ? '缺少毛利率資料' : `目前 ${gmVal.toFixed(1)}%（門檻 > 10%）`
  );

  // 2c. 營業費用率 (< 20%) [Core — 使用者確認為硬傷]
  const opexVal = toFiniteOrNull(ind.company_op_expense_ratio);
  recordCheck(
    'op_expense_ratio',
    '營業費用率 < 20%',
    'core',
    opexVal === null ? null : opexVal < 20,
    opexVal === null ? '缺少營業費用率資料' : `目前 ${opexVal.toFixed(1)}%（門檻 < 20%）`
  );

  // 2d. 營業淨利轉化率 (> 60%) [Core — 使用者確認為硬傷]
  const opConvVal = toFiniteOrNull(ind.company_op_conversion_rate);
  recordCheck(
    'op_conversion_rate',
    '營業淨利轉化率 > 60%',
    'core',
    opConvVal === null ? null : opConvVal > 60,
    opConvVal === null ? '缺少營業淨利轉化率資料' : `目前 ${opConvVal.toFixed(1)}%（門檻 > 60%）`
  );

  // 2e. 3 年滾動 5 項營運增量品質 [Minor — 使用者確認為小瑕疵]
  if (opChecks.length > 0) {
    for (const oc of opChecks) {
      const ocId = String(oc.id || 'op_inc');
      const ocLabel = String(oc.title || ocId);
      const isNa = oc.status === 'na' || oc.passed === null || oc.passed === undefined;
      recordCheck(
        `op_${ocId}`,
        `滾動增量：${ocLabel}`,
        'minor',
        isNa ? null : Boolean(oc.passed),
        String(oc.detail || oc.condition_text || '')
      );
    }
  }

  // 3. 營業與自由現金流量正向安全 [Core]
  const c3 = checkById.get(3);
  if (c3) {
    recordCheck('cf_positive', 'CFO 與 FCF 均為正', 'core', Boolean(c3.passed), String(c3.detail || '現金流未同時為正'));
  }

  // 4a. 獲利含金量 CFO / NI 三段分級 [>100% 通過 / 50~100% 小瑕疵 / <50% 硬傷 / N/A 不扣分]
  const cfoCheck = structById.get('cfo_to_ni');
  if (cfoCheck) {
    const grade = String(cfoCheck.grade || '');
    if (cfoCheck.status === 'na' || grade === 'na' || cfoCheck.passed === null) {
      recordCheck('cfo_to_ni', '獲利含金量 (CFO/NI)', 'minor', null, String(cfoCheck.detail || 'N/A'));
    } else if (grade === 'excellent') {
      recordCheck('cfo_to_ni', '獲利含金量 (CFO/NI)', 'core', true, String(cfoCheck.detail || '> 100%'));
    } else if (grade === 'qualified') {
      recordCheck(
        'cfo_to_ni',
        '獲利含金量 (CFO/NI 50~100%)',
        'minor',
        false,
        String(cfoCheck.detail || '50%~100% 合格但未達優秀 (>100%)')
      );
    } else {
      recordCheck(
        'cfo_to_ni',
        '獲利含金量 (CFO/NI < 50%)',
        'core',
        false,
        String(cfoCheck.detail || '< 50% 獲利品質警示')
      );
    }
  } else {
    const cfoRatioVal = toFiniteOrNull(cfm.cfo_ratio);
    if (cfoRatioVal === null) {
      recordCheck('cfo_to_ni', '獲利含金量 (CFO/NI)', 'minor', null, '缺少 CFO/NI 比率');
    } else if (cfoRatioVal > 100) {
      recordCheck('cfo_to_ni', '獲利含金量 (CFO/NI)', 'core', true, `${cfoRatioVal.toFixed(1)}% (> 100%)`);
    } else if (cfoRatioVal >= 50) {
      recordCheck('cfo_to_ni', '獲利含金量 (CFO/NI 50~100%)', 'minor', false, `${cfoRatioVal.toFixed(1)}% (50%~100%)`);
    } else {
      recordCheck('cfo_to_ni', '獲利含金量 (CFO/NI < 50%)', 'core', false, `${cfoRatioVal.toFixed(1)}% (< 50%)`);
    }
  }

  // 4b. 自由現金流率 FCF / NI >= 30% [Core]
  const fcfRatioVal = toFiniteOrNull(cfm.fcf_ratio);
  recordCheck(
    'fcf_ratio',
    '自由現金流率 FCF/NI ≥ 30%',
    'core',
    fcfRatioVal === null ? null : fcfRatioVal >= 30,
    fcfRatioVal === null ? '缺少 FCF/NI 資料' : `目前 ${fcfRatioVal.toFixed(1)}%（門檻 ≥ 30%）`
  );

  // 4c. 現金部位佔比 10%~25% [Minor — 使用者確認為小瑕疵]
  const cashCheck = structById.get('cash_ratio');
  if (cashCheck) {
    const isNa = cashCheck.status === 'na' || cashCheck.passed === null || cashCheck.passed === undefined;
    recordCheck(
      'cash_ratio',
      '現金部位佔比 10%~25%',
      'minor',
      isNa ? null : Boolean(cashCheck.passed),
      String(cashCheck.detail || '')
    );
  }

  // 4d. 負債比率 < 60% [Core]
  const debtCheck = structById.get('debt_ratio');
  if (debtCheck) {
    const isNa = debtCheck.status === 'na' || debtCheck.passed === null || debtCheck.passed === undefined;
    recordCheck(
      'debt_ratio',
      '負債比率 < 60%',
      'core',
      isNa ? null : Boolean(debtCheck.passed),
      String(debtCheck.detail || '')
    );
  }

  // 5. 現金流量公司類型矩陣（甲類 / 修正式甲類）[Core]
  const c5 = checkById.get(5);
  if (c5) {
    recordCheck('cf_matrix', '現金流類型（甲類/修正式）', 'core', Boolean(c5.passed), String(c5.detail || '非甲類現金流型態'));
  }

  // 6. 盈餘品質 GAP <= 0 [Core]
  const c6 = checkById.get(6);
  if (c6) {
    recordCheck('gap_quality', '盈餘品質 GAP ≤ 0', 'core', Boolean(c6.passed), String(c6.detail || 'GAP 大於 0'));
  }

  // 7. 營運週轉 CCC（保留門檻；DSO 因涉及主觀判斷已明確排除）[Core]
  const c7 = checkById.get(7);
  if (c7) {
    recordCheck('ccc_cycle', '現金循環天數 (CCC)', 'core', Boolean(c7.passed), String(c7.detail || 'CCC 高於同業容許範圍'));
  }

  // 8. 公司治理、審計意見（無保留意見）[Core]
  const c8 = checkById.get(8);
  if (c8) {
    recordCheck('audit_opinion', '無保留審計意見', 'core', Boolean(c8.passed), String(c8.detail || '審計意見非無保留意見'));
  }

  // 9. 評價安全邊際 R/R >= 1.5x [Core + Tier 0 Gate]
  const rrPassed = riskReward >= RR_THRESHOLD;
  recordCheck(
    'risk_reward',
    `盈虧比 ≥ ${RR_THRESHOLD}x`,
    'core',
    rrPassed,
    `目前 ${riskReward.toFixed(2)}x（門檻 ≥ ${RR_THRESHOLD}x）`
  );

  const totalEvaluated = coreTotal + minorTotal;
  const totalPassed = corePassed + minorPassed;
  const ratio = totalEvaluated > 0 ? roundTo(totalPassed / totalEvaluated, 4) : 0;

  let tier = 4;
  let label = '第四類：盈虧比大，財務指標完全通過';
  if (!rrPassed) {
    tier = 0;
    label = '不符合門檻（盈虧比不足）';
  } else if (failedCoreItems.length > 0) {
    if (ratio >= TIER2_MIN_PASS_RATIO) {
      tier = 2;
      label = '第二類：盈虧比大，財務指標部分符合';
    } else {
      tier = 1;
      label = '第一類：盈虧比大，財務指標多項不符';
    }
  } else if (failedMinorItems.length > 0) {
    tier = 3;
    label = '第三類：盈虧比大，核心通過（含小瑕疵）';
  }

  return {
    tier,
    label,
    risk_reward: riskReward,
    financial_ratio: ratio,
    core_passed_count: corePassed,
    core_total_count: coreTotal,
    core_failed_count: failedCoreItems.length,
    minor_passed_count: minorPassed,
    minor_total_count: minorTotal,
    minor_failed_count: failedMinorItems.length,
    na_count: naItems.length,
    failed_core_items: failedCoreItems,
    failed_minor_items: failedMinorItems,
    na_items: naItems,
  };
}

function classifyStock(riskReward: number, financialScore = 0, totalCriteria = 9): ClassificationResult {
  const ratio = totalCriteria > 0 ? roundTo(financialScore / totalCriteria, 4) : 0;
  if (riskReward < RR_THRESHOLD) {
    return {
      tier: 0,
      label: '不符合門檻（盈虧比不足）',
      risk_reward: riskReward,
      financial_ratio: ratio,
      core_passed_count: financialScore,
      core_total_count: totalCriteria,
      core_failed_count: Math.max(0, totalCriteria - financialScore),
      minor_passed_count: 0,
      minor_total_count: 0,
      minor_failed_count: 0,
      na_count: 0,
      failed_core_items: [],
      failed_minor_items: [],
      na_items: [],
    };
  }

  let tier = 4;
  let label = '第四類：盈虧比大，財務指標完全通過';
  if (ratio < TIER2_MIN_PASS_RATIO) {
    tier = 1;
    label = '第一類：盈虧比大，財務指標多項不符';
  } else if (ratio < 1) {
    tier = 2;
    label = '第二類：盈虧比大，財務指標部分符合';
  }

  return {
    tier,
    label,
    risk_reward: riskReward,
    financial_ratio: ratio,
    core_passed_count: financialScore,
    core_total_count: totalCriteria,
    core_failed_count: Math.max(0, totalCriteria - financialScore),
    minor_passed_count: 0,
    minor_total_count: 0,
    minor_failed_count: 0,
    na_count: 0,
    failed_core_items: [],
    failed_minor_items: [],
    na_items: [],
  };
}

// 以 7 項即時量化規則計算 0–7 分財務評分（未指定覆寫值時供 classifyStock 使用）
function autoCalculateFinancialScore(
  monthlyRows: MonthlyRevenueRow[],
  bwibbu: { div_yield?: number; pe_ratio?: number; pb_ratio?: number } | null,
  epsCy: number,
  growthRate: number,
  cashDiv: number
): number {
  let score = 0;
  if (monthlyRows.length && safeNumeric(monthlyRows[0].rev_yoy_pct, 0) > 0) score += 1;
  if (growthRate > 0) score += 1;
  if (epsCy > 1.0) score += 1;
  if (cashDiv > 0) score += 1;

  const dy = safeNumeric(bwibbu?.div_yield, 0);
  if (dy >= 1.5) score += 1;
  const pe = safeNumeric(bwibbu?.pe_ratio, 0);
  if (pe > 0 && pe < 50) score += 1;
  const pb = safeNumeric(bwibbu?.pb_ratio, 0);
  if (pb > 0 && pb < 10) score += 1;

  return Math.min(7, score);
}

function buildCompanyHistory(
  stockId: string,
  sharesOutstanding: number
): Record<string, unknown> {
  const company = store.companies.get(stockId);
  const parseDate = (dateVal: string) => {
    if (!dateVal) return null;
    const s = String(dateVal).trim().replace(/[-/]/g, '');
    if (s.length < 4 || !/^\d{4}/.test(s)) return null;
    const yr = parseInt(s.slice(0, 4), 10);
    const mo = s.length >= 6 && /^\d{2}$/.test(s.slice(4, 6)) ? parseInt(s.slice(4, 6), 10) : 1;
    const dy = s.length >= 8 && /^\d{2}$/.test(s.slice(6, 8)) ? parseInt(s.slice(6, 8), 10) : 1;
    const curYr = new Date().getFullYear();
    return {
      date_str: `${String(yr).padStart(4, '0')}/${String(mo).padStart(2, '0')}/${String(dy).padStart(2, '0')}`,
      years_ago: Math.max(0, curYr - yr),
    };
  };

  const setupP = parseDate(company?.setup_date ?? '');
  const listedP = parseDate(company?.listed_date ?? '');
  const rawWeb = String(company?.website ?? '').trim();
  const websiteUrl =
    rawWeb && rawWeb !== 'nan' && !rawWeb.startsWith('http')
      ? `https://${rawWeb}`
      : rawWeb !== 'nan'
      ? rawWeb
      : '';
  const shOutStr =
    sharesOutstanding >= 1e8
      ? `${(sharesOutstanding / 1e8).toFixed(2)} 億股`
      : sharesOutstanding >= 1e4
      ? `${(sharesOutstanding / 1e4).toFixed(0)} 萬股`
      : `${Math.round(sharesOutstanding).toLocaleString()} 股`;

  return {
    company_name: company?.short_name || company?.company_name || '',
    setup_date: setupP ? setupP.date_str : '—',
    setup_years: setupP ? setupP.years_ago : 0,
    listed_date: listedP ? listedP.date_str : '—',
    listed_years: listedP ? listedP.years_ago : 0,
    cpa_firm: company?.cpa_firm && company.cpa_firm !== 'nan' ? company.cpa_firm : '未提供',
    website: websiteUrl,
    shares_outstanding_raw: sharesOutstanding,
    shares_outstanding_str: shOutStr,
    preferred_shares: company?.preferred_shares ?? 0,
    private_placement_shares: company?.private_placement_shares ?? 0,
    par_value: company?.par_value || '新台幣 10 元',
  };
}

export interface EpsHistoryEntry {
  year: number;
  label: string;
  eps: number;
  actual_eps: number;
  est_remainder_eps: number;
  kind: 'actual' | 'partial_actual' | 'est_current' | 'est_next' | 'fallback_est';
  is_estimated: boolean;
  known_quarters?: number;
}

export interface EpsQuarterEntry {
  year: number;
  quarter: number;
  label: string;
  eps: number;
  is_estimated: boolean;
}

function buildEpsHistoryPayload(
  stockId: string,
  targetYear: number,
  epsCy: number,
  epsNy: number,
  knownQuarterlyEps: number[],
  epsByYear: Record<number, number>,
  manualEpsByYear?: Record<number, number> | null
): { eps_history: EpsHistoryEntry[]; eps_quarters: EpsQuarterEntry[] } {
  const rawEpsRows = getEpsData(stockId);
  const yearBuckets = new Map<
    number,
    { sum: number; quarters: Set<number>; hasFullYearRow: boolean; fullYearEps: number }
  >();
  const quarterMap = new Map<string, EpsQuarterEntry>();

  for (const r of rawEpsRows) {
    const wy = toWesternYear(r.year);
    if (!Number.isFinite(r.eps_basic)) continue;
    const entry = yearBuckets.get(wy) ?? {
      sum: 0,
      quarters: new Set<number>(),
      hasFullYearRow: false,
      fullYearEps: 0,
    };
    if (r.is_full_year) {
      entry.hasFullYearRow = true;
      entry.fullYearEps = r.eps_basic;
    } else if (r.quarter >= 1 && r.quarter <= 4 && !entry.quarters.has(r.quarter)) {
      entry.quarters.add(r.quarter);
      entry.sum += r.eps_basic;
      const qKey = `${wy}Q${r.quarter}`;
      quarterMap.set(qKey, {
        year: wy,
        quarter: r.quarter,
        label: `${String(wy).slice(-2)}Q${r.quarter}`,
        eps: roundTo(r.eps_basic, 2),
        is_estimated: false,
      });
    }
    yearBuckets.set(wy, entry);
  }

  // Append estimated remaining quarters for targetYear when partial actual quarters exist
  const knownCount = knownQuarterlyEps.length;
  const knownSum = knownQuarterlyEps.reduce((a, b) => a + b, 0);
  if (knownCount > 0 && knownCount < 4 && Number.isFinite(epsCy)) {
    const existingTargetQuarters = new Set(
      Array.from(quarterMap.values())
        .filter((q) => q.year === targetYear)
        .map((q) => q.quarter)
    );
    const remTotal = epsCy - knownSum;
    const remCount = 4 - knownCount;
    const remPerQ = roundTo(remTotal / remCount, 2);
    for (let q = 1; q <= 4; q++) {
      if (!existingTargetQuarters.has(q)) {
        const qKey = `${targetYear}Q${q}`;
        quarterMap.set(qKey, {
          year: targetYear,
          quarter: q,
          label: `${String(targetYear).slice(-2)}Q${q}(預)`,
          eps: remPerQ,
          is_estimated: true,
        });
      }
    }
  }

  const eps_quarters = Array.from(quarterMap.values()).sort((a, b) =>
    a.year !== b.year ? a.year - b.year : a.quarter - b.quarter
  );

  const historyMap = new Map<number, EpsHistoryEntry>();
  const allPastYears = new Set<number>();
  for (const wy of yearBuckets.keys()) {
    if (wy < targetYear) allPastYears.add(wy);
  }
  for (const k of Object.keys(epsByYear)) {
    const wy = Number(k);
    if (Number.isFinite(wy) && wy < targetYear) allPastYears.add(wy);
  }

  for (const wy of Array.from(allPastYears).sort((a, b) => a - b)) {
    const bucket = yearBuckets.get(wy);
    if (bucket) {
      if (bucket.hasFullYearRow || bucket.quarters.size === 4) {
        const total = roundTo(bucket.hasFullYearRow ? bucket.fullYearEps : bucket.sum, 2);
        if (total !== 0) {
          historyMap.set(wy, {
            year: wy,
            label: String(wy),
            eps: total,
            actual_eps: total,
            est_remainder_eps: 0,
            kind: 'actual',
            is_estimated: false,
            known_quarters: bucket.hasFullYearRow ? 4 : bucket.quarters.size,
          });
        }
      } else if (bucket.quarters.size > 0) {
        const total = roundTo(bucket.sum, 2);
        if (total !== 0) {
          historyMap.set(wy, {
            year: wy,
            label: `${wy} (${bucket.quarters.size}Q)`,
            eps: total,
            actual_eps: total,
            est_remainder_eps: 0,
            kind: 'partial_actual',
            is_estimated: false,
            known_quarters: bucket.quarters.size,
          });
        }
      }
    } else if (epsByYear[wy] != null && Number.isFinite(epsByYear[wy])) {
      const val = roundTo(epsByYear[wy], 2);
      const isManual = Boolean(manualEpsByYear && manualEpsByYear[wy] != null);
      historyMap.set(wy, {
        year: wy,
        label: isManual ? String(wy) : `${wy} (推估)`,
        eps: val,
        actual_eps: isManual ? val : 0,
        est_remainder_eps: isManual ? 0 : val,
        kind: isManual ? 'actual' : 'fallback_est',
        is_estimated: !isManual,
      });
    }
  }

  if (Number.isFinite(epsCy)) {
    const cyVal = roundTo(epsCy, 2);
    const knownRounded = roundTo(knownSum, 2);
    if (knownCount >= 4) {
      historyMap.set(targetYear, {
        year: targetYear,
        label: String(targetYear),
        eps: cyVal,
        actual_eps: cyVal,
        est_remainder_eps: 0,
        kind: 'actual',
        is_estimated: false,
        known_quarters: 4,
      });
    } else if (knownCount > 0 && knownRounded > 0 && knownRounded < cyVal) {
      historyMap.set(targetYear, {
        year: targetYear,
        label: `${targetYear} (預估)`,
        eps: cyVal,
        actual_eps: knownRounded,
        est_remainder_eps: roundTo(cyVal - knownRounded, 2),
        kind: 'est_current',
        is_estimated: true,
        known_quarters: knownCount,
      });
    } else {
      historyMap.set(targetYear, {
        year: targetYear,
        label: `${targetYear} (預估)`,
        eps: cyVal,
        actual_eps: 0,
        est_remainder_eps: cyVal,
        kind: 'est_current',
        is_estimated: true,
        known_quarters: knownCount,
      });
    }
  }

  if (Number.isFinite(epsNy)) {
    const nyVal = roundTo(epsNy, 2);
    historyMap.set(targetYear + 1, {
      year: targetYear + 1,
      label: `${targetYear + 1} (預估)`,
      eps: nyVal,
      actual_eps: 0,
      est_remainder_eps: nyVal,
      kind: 'est_next',
      is_estimated: true,
    });
  }

  const eps_history = Array.from(historyMap.values()).sort((a, b) => a.year - b.year);
  return { eps_history, eps_quarters };
}

function buildHistoricalEpsByYear(
  stockId: string,
  fallbackEps: number,
  bwibbu: { implied_ttm_eps?: number } | null,
  currentTargetYear = new Date().getFullYear()
): Record<number, number> {
  const epsRows = getEpsData(stockId);
  const yearBuckets = new Map<
    number,
    { sum: number; quarters: Set<number>; hasFullYearRow: boolean; fullYearEps: number }
  >();
  for (const r of epsRows) {
    const wy = toWesternYear(r.year);
    if (!Number.isFinite(r.eps_basic)) continue;
    const entry = yearBuckets.get(wy) ?? {
      sum: 0,
      quarters: new Set<number>(),
      hasFullYearRow: false,
      fullYearEps: 0,
    };
    if (r.is_full_year) {
      entry.hasFullYearRow = true;
      entry.fullYearEps = r.eps_basic;
    } else if (!entry.quarters.has(r.quarter)) {
      entry.quarters.add(r.quarter);
      entry.sum += r.eps_basic;
    }
    yearBuckets.set(wy, entry);
  }
  const epsByYear: Record<number, number> = {};
  for (const [wy, entry] of yearBuckets.entries()) {
    if (wy === currentTargetYear) continue;
    const isCompletePastYear = entry.hasFullYearRow || entry.quarters.size === 4;
    if (!isCompletePastYear) continue;
    const total = entry.hasFullYearRow ? entry.fullYearEps : entry.sum;
    if (total > 0) epsByYear[wy] = roundTo(total, 2);
  }
  if (Object.keys(epsByYear).length === 0) {
    const ttm = bwibbu?.implied_ttm_eps ?? fallbackEps;
    if (Number.isFinite(ttm) && ttm > 0) {
      epsByYear[currentTargetYear - 1] = roundTo(ttm * 0.9, 2);
    }
  }
  return epsByYear;
}

function evaluateStep61GrowthDiagnostics(
  peGrowth: number | undefined,
  epsGrowth: number | undefined
): { status: 'normal' | 'warning' | 'insufficient'; note: string; warning?: QualityWarning } {
  if (peGrowth === undefined || epsGrowth === undefined || !Number.isFinite(peGrowth) || !Number.isFinite(epsGrowth)) {
    return { status: 'insufficient', note: '歷史年度不足兩年，無法比對 P/E 與 EPS 成長合理性' };
  }
  const pePct = (peGrowth * 100).toFixed(1);
  const epsPct = (epsGrowth * 100).toFixed(1);
  if (peGrowth > 0.5 && epsGrowth <= 0.05) {
    return {
      status: 'warning',
      note: `P/E 擴張 ${pePct}% 明顯高於 EPS 成長 ${epsPct}%，須留意估值推升過快風險`,
      warning: {
        code: 'PE_EXPANSION_DIVERGENCE',
        severity: 'warning',
        stage: '估值合理性',
        title: '本益比擴張與 EPS 成長背離',
        detail: `今年 P/E 上緣年變動 ${pePct}%，但同期 EPS 成長僅 ${epsPct}%，股價空間可能受本益比膨脹驅動`,
      },
    };
  }
  if (Math.abs(peGrowth) > 0.8 || Math.abs(epsGrowth) > 1.5) {
    return {
      status: 'warning',
      note: `單年 P/E 變動 ${pePct}% 或 EPS 變動 ${epsPct}% 振幅劇烈，請複核一次性損益影響`,
      warning: {
        code: 'PE_EXTREME_JUMP',
        severity: 'warning',
        stage: '估值合理性',
        title: '本益比／EPS 單年變動劇烈',
        detail: `最近年度 P/E 變動 ${pePct}%、EPS 變動 ${epsPct}%，數值跳動幅度較大`,
      },
    };
  }
  return {
    status: 'normal',
    note: `P/E 年變動 ${pePct}% vs. EPS 成長 ${epsPct}%（動能對稱性正常）`,
  };
}

function collectQualityWarnings(params: {
  company: ReturnType<typeof store.companies.get>;
  sharesOutstanding: number;
  mopsDesc: ReturnType<typeof getNormalizedMopsQuarters>;
  divInfo: CashDividendInfo | null;
  cashDivUsed: number;
  growthWindowType?: 'prior_year_6m' | 'recent_fallback';
  growthWindowLabel?: string;
  step61Warning?: QualityWarning;
}): QualityWarning[] {
  const warnings: QualityWarning[] = [];
  const { company, sharesOutstanding, mopsDesc, divInfo, cashDivUsed, growthWindowType, growthWindowLabel, step61Warning } =
    params;

  const prefShares = Number(company?.preferred_shares ?? 0);
  if (prefShares > 0) {
    const ratioPct = sharesOutstanding > 0 ? ((prefShares / sharesOutstanding) * 100).toFixed(2) : '—';
    warnings.push({
      code: 'PREFERRED_SHARES',
      severity: 'warning',
      stage: '股本結構',
      title: '存在特別股股本稀釋考量',
      detail: `該公司流通在外含特別股 ${(prefShares / 1e4).toLocaleString()} 萬股（約佔普通股 ${ratioPct}%），計算普通股可分配盈餘時須額外留意特別股股息扣除`,
    });
  }

  const realMops = mopsDesc.find((r) => !r.is_estimated);
  if (realMops) {
    const ni = Number(realMops.standalone_net_income ?? 0);
    const cfo = Number(realMops.standalone_cfo ?? 0);
    if (ni > 0 && cfo < 0) {
      warnings.push({
        code: 'NEGATIVE_CFO',
        severity: 'danger',
        stage: '盈餘品質',
        title: '營業現金流為負數（CFO < 0）',
        detail: `${realMops.year}Q${realMops.quarter} 單季稅後淨利為正但營業現金流為負，帳面獲利缺乏現金流支撐`,
      });
    } else if (ni > 0 && cfo / ni < 0.8) {
      const pct = ((cfo / ni) * 100).toFixed(0);
      warnings.push({
        code: 'LOW_CFO_RATIO',
        severity: 'warning',
        stage: '盈餘品質',
        title: `盈餘含金量偏低（CFO / 淨利 = ${pct}%）`,
        detail: `${realMops.year}Q${realMops.quarter} 營業現金流對稅後淨利比率低於 80%，應檢視應收帳款或存貨變動`,
      });
    }
    if (Number(realMops.is_unqualified_opinion ?? 1) === 0) {
      warnings.push({
        code: 'QUALIFIED_AUDIT_OPINION',
        severity: 'danger',
        stage: '公司治理',
        title: `會計師查核意見：${realMops.auditor_opinion || '非無保留意見'}`,
        detail: `${realMops.year}Q${realMops.quarter} 財報非無保留意見，財報可信度具重大警示`,
      });
    }
  }

  if (step61Warning) {
    warnings.push(step61Warning);
  }

  if (divInfo) {
    if (divInfo.is_already_ex_div && cashDivUsed === 0) {
      warnings.push({
        code: 'ALREADY_EX_DIVIDEND',
        severity: 'info',
        stage: '股利除息',
        title: '已除息年度免重複扣息',
        detail: divInfo.dividend_status_label,
      });
    } else if (
      divInfo.bwibbu_implied_div !== null &&
      divInfo.raw_cash_div > 0 &&
      divInfo.bwibbu_implied_div > divInfo.raw_cash_div * 1.4
    ) {
      warnings.push({
        code: 'PARTIAL_DIVIDEND_SNAPSHOT',
        severity: 'info',
        stage: '股利除息',
        title: '單期股利可能低於全年實發水準',
        detail: `現金股利紀錄彙總為 ${divInfo.raw_cash_div.toFixed(2)} 元（${divInfo.period_count} 期），但依收盤殖利率反推年股利約 ${divInfo.bwibbu_implied_div.toFixed(2)} 元，若屬季配／半年配請留意各期資料完整性`,
      });
    }
  }

  if (growthWindowType === 'recent_fallback' && growthWindowLabel) {
    warnings.push({
      code: 'REVENUE_WINDOW_FALLBACK',
      severity: 'info',
      stage: '營收成長',
      title: '去年同期 6 個月營收不足',
      detail: growthWindowLabel,
    });
  }

  return warnings;
}

function runPbValuationModel(opts: {
  stockId: string;
  coInd: string;
  priceNow: number;
  cashDiv: number;
  divInfo: CashDividendInfo | null;
  sharesOutstanding: number;
  monthlyRows: MonthlyRevenueRow[];
  incomeRows: IncomeStatementRow[];
  priceRows: AnnualPriceRow[];
  bwibbu: {
    close_price: number;
    pe_ratio: number;
    implied_ttm_eps: number;
    div_yield: number;
    pb_ratio: number;
  } | null;
  financialScoreOverride?: number | null;
  roeOverride?: number | null;
  payoutOverride?: number | null;
  multiplierScaleOverride?: number | null;
}): Record<string, unknown> {
  const {
    stockId,
    coInd,
    priceNow,
    cashDiv,
    divInfo,
    sharesOutstanding,
    monthlyRows,
    incomeRows,
    priceRows,
    bwibbu,
    financialScoreOverride,
    roeOverride,
    payoutOverride,
    multiplierScaleOverride,
  } = opts;

  const company = store.companies.get(stockId);
  const result: Record<string, unknown> = {
    stock_id: stockId,
    status: '完成',
    valuation_mode: 'PB',
    valuation_mode_label: '股價淨值比 (P/B) 估值模式',
    shares_outstanding: sharesOutstanding,
    cash_div: cashDiv,
    raw_cash_div: divInfo?.raw_cash_div ?? cashDiv,
    dividend_year: divInfo?.dividend_year ?? '',
    dividend_period_count: divInfo?.period_count ?? 0,
    ex_div_date: divInfo?.ex_div_date ?? '',
    actual_ex_div_date: divInfo?.actual_ex_div_date ?? '',
    is_already_ex_div: divInfo?.is_already_ex_div ?? false,
    dividend_status: divInfo?.dividend_status ?? (cashDiv > 0 ? 'active' : 'none'),
    dividend_status_label: divInfo?.dividend_status_label ?? '',
    price_current: priceNow,
    company_history: buildCompanyHistory(stockId, sharesOutstanding),
  };

  // Resolve current NAV per share (BPS)
  const latestBs = store.balanceSheets.get(stockId)?.[0] ?? null;
  const latestMops = (store.mopsReports.get(stockId) ?? []).find((r) => !r.is_estimated && (r.total_equity ?? 0) > 0) ?? null;
  let navCurrent = 0;
  let navSource: 'balance_sheet' | 'mops_equity' | 'bwibbu_pb' = 'balance_sheet';

  if (latestBs?.nav_per_share && latestBs.nav_per_share > 0) {
    navCurrent = Number(latestBs.nav_per_share);
    navSource = 'balance_sheet';
  } else if (latestBs?.total_equity && latestBs.total_equity > 0) {
    navCurrent = (Number(latestBs.total_equity) * 1000) / sharesOutstanding;
    navSource = 'balance_sheet';
  } else if (latestMops?.total_equity && latestMops.total_equity > 0) {
    navCurrent = (Number(latestMops.total_equity) * 1000) / sharesOutstanding;
    navSource = 'mops_equity';
  } else if (bwibbu?.pb_ratio && bwibbu.pb_ratio > 0) {
    navCurrent = priceNow / bwibbu.pb_ratio;
    navSource = 'bwibbu_pb';
  }

  if (!Number.isFinite(navCurrent) || navCurrent <= 0) {
    throw new ValuationSkipError('缺乏每股淨值 (BPS) 與 PB 資料，無法執行 PB 淨值比估值');
  }

  const pbCurrent =
    bwibbu?.pb_ratio && bwibbu.pb_ratio > 0 ? bwibbu.pb_ratio : priceNow / navCurrent;
  result.nav_per_share = roundTo(navCurrent, 2);
  result.nav_source = navSource;
  result.pb_current = roundTo(pbCurrent, 2);

  const sortedMonthly = [...monthlyRows].sort((a, b) =>
    b.year !== a.year ? b.year - a.year : b.month - a.month
  );
  // Estimate revenue & EPS (gracefully if monthly revenue / IS is sparse for financial holdings)
  let revEst: RevenueEstimateResult | null = null;
  if (sortedMonthly.length > 0) {
    try {
      revEst = step1EstimateFullYearRevenue(sortedMonthly);
    } catch {
      revEst = null;
    }
  }
  const targetYear = revEst?.latest_year ?? (sortedMonthly[0]?.year || new Date().getFullYear());
  result.est_annual_revenue = revEst?.est_annual_revenue ?? 0;
  result.revenue_latest_year = targetYear;
  result.revenue_latest_ym = revEst?.latest_ym ?? (sortedMonthly[0]?.data_ym || '');
  result.revenue_latest_month = revEst?.latest_month ?? (sortedMonthly[0]?.month || 0);
  result.revenue_ytd = revEst?.ytd_revenue ?? 0;
  result.revenue_est_method = revEst?.method ?? 'linear_run_rate';
  result.seasonal_ytd_share = revEst?.seasonal_ytd_share ?? null;
  result.monthly_trend = sortedMonthly.slice(0, 12).map((r) => ({
    year: r.year,
    month: r.month,
    data_ym: r.data_ym,
    rev_month: r.rev_month ?? 0,
    rev_yoy_pct: r.rev_yoy_pct ?? 0,
    rev_mom_pct: r.rev_mom_pct ?? 0,
  }));

  let epsCy = NaN;
  if (incomeRows.length > 0) {
    const recentInc = incomeRows.slice(0, 4);
    const knownYear = recentInc[0].year;
    const sameYearRows = recentInc.filter((r) => r.year === knownYear);
    if (sameYearRows.length >= 4) {
      epsCy = sameYearRows.reduce((s, r) => s + r.eps_basic, 0);
    } else if (Number.isFinite(bwibbu?.implied_ttm_eps) && (bwibbu?.implied_ttm_eps ?? 0) > 0) {
      epsCy = bwibbu!.implied_ttm_eps;
    } else if (sameYearRows.length > 0) {
      epsCy = (sameYearRows.reduce((s, r) => s + r.eps_basic, 0) / sameYearRows.length) * 4;
    }
  } else if (Number.isFinite(bwibbu?.implied_ttm_eps)) {
    epsCy = bwibbu!.implied_ttm_eps;
  }
  if (!Number.isFinite(epsCy)) epsCy = 0;

  let growthRate = 0;
  let growthDetails: RevenueGrowthDetails | null = null;
  if (sortedMonthly.length > 0) {
    try {
      growthDetails = step4EstimateRevenueGrowthDetails(sortedMonthly, 6);
      growthRate = growthDetails.growth_rate;
    } catch {
      growthRate = 0;
    }
  }

  // Sustainable book-value growth: ROE * retention ratio
  const peCur = bwibbu?.pe_ratio && bwibbu.pe_ratio > 0 ? bwibbu.pe_ratio : epsCy > 0 ? priceNow / epsCy : 0;
  const impliedRoe =
    roeOverride !== undefined && roeOverride !== null && Number.isFinite(roeOverride)
      ? Math.max(-0.2, Math.min(0.6, roeOverride))
      : navCurrent > 0 && epsCy > 0
      ? epsCy / navCurrent
      : peCur > 0
      ? pbCurrent / peCur
      : getDynamicIndustryBenchmark(coInd).roe / 100;
  const retention =
    payoutOverride !== undefined && payoutOverride !== null && Number.isFinite(payoutOverride)
      ? Math.max(0.05, Math.min(1, 1 - payoutOverride))
      : epsCy > 0
      ? Math.max(0.2, Math.min(0.85, 1 - cashDiv / epsCy))
      : 0.4;
  const bvpsGrowth = Math.max(-0.15, Math.min(0.35, impliedRoe * retention));
  const navNextYear = navCurrent * (1 + bvpsGrowth);

  result.eps_this_year = roundTo(epsCy, 2);
  result.eps_next_year = roundTo(epsCy * (1 + Math.max(-0.2, Math.min(0.25, growthRate || bvpsGrowth))), 2);
  result.revenue_growth_rate = growthRate;
  result.geo_mean_growth = growthDetails?.geo_mean_growth ?? growthRate;
  result.latest_month_yoy = growthDetails?.latest_month_yoy ?? growthRate;
  result.growth_window_type = growthDetails?.window_type ?? 'recent_fallback';
  result.growth_window_label = growthDetails?.window_label ?? '無月營收資料';
  result.growth_months_used = growthDetails?.months_used ?? 0;
  result.avg_net_margin = null;
  result.est_annual_net_income = (epsCy * sharesOutstanding) / 1000;
  result.est_annual_net_income_adjusted = result.est_annual_net_income;
  result.est_next_net_income = (Number(result.eps_next_year) * sharesOutstanding) / 1000;
  result.quarters_used = incomeRows.length;
  result.margin_source = 'pb_valuation_mode';
  result.known_quarters = incomeRows.length;
  result.known_quarters_source = 'none';
  result.nav_next_year = roundTo(navNextYear, 2);
  result.bvps_growth_rate = roundTo(bvpsGrowth, 4);

  // Historical PB range using annual prices + balance sheet / equity-implied BPS
  const epsByYear = buildHistoricalEpsByYear(stockId, epsCy, bwibbu, targetYear);
  const pbKnownQuarters = getEpsData(stockId)
    .filter((r) => toWesternYear(r.year) === targetYear && !r.is_full_year && Number.isFinite(r.eps_basic))
    .sort((a, b) => a.quarter - b.quarter)
    .map((r) => r.eps_basic);
  const pbEpsPayload = buildEpsHistoryPayload(
    stockId,
    targetYear,
    Number(result.eps_this_year),
    Number(result.eps_next_year),
    pbKnownQuarters,
    epsByYear
  );
  result.eps_history = pbEpsPayload.eps_history;
  result.eps_quarters = pbEpsPayload.eps_quarters;
  const currentYear = new Date().getFullYear();
  const bsList = store.balanceSheets.get(stockId) ?? [];
  const sortedPrices = [...priceRows]
    .filter((r) => r.price_high > 0 && r.price_low > 0)
    .sort((a, b) => a.year - b.year);

  const pbRows: PbRangeRow[] = [];
  const safeGrowth = Math.max(0.02, Math.min(0.12, bvpsGrowth > 0 ? bvpsGrowth : 0.05));

  for (const row of sortedPrices) {
    const yr = Number(row.year);
    const ph = safeNumeric(row.price_high);
    const pl = safeNumeric(row.price_low);
    if (!Number.isFinite(ph) || !Number.isFinite(pl) || ph <= 0 || pl <= 0) continue;

    // Look up actual BPS for that year if available; otherwise back-project via BVPS growth
    const bsForYear = bsList.find((b) => toWesternYear(b.year) === yr && (b.nav_per_share || b.total_equity));
    let yearNav = 0;
    if (bsForYear?.nav_per_share && bsForYear.nav_per_share > 0) {
      yearNav = Number(bsForYear.nav_per_share);
    } else if (bsForYear?.total_equity && bsForYear.total_equity > 0) {
      yearNav = (Number(bsForYear.total_equity) * 1000) / sharesOutstanding;
    } else {
      const yearsDiff = Math.max(0, currentYear - yr);
      yearNav = navCurrent / (1 + safeGrowth) ** yearsDiff;
    }

    if (!Number.isFinite(yearNav) || yearNav <= 0) continue;
    let pbH = Math.min(PB_UPPER_LIMIT, Math.max(0.3, ph / yearNav));
    let pbL = Math.max(0.25, pl / yearNav);
    if (pbL >= pbH) pbL = pbH * 0.65;

    const rawAvg = safeNumeric(row.avg_close, 0);
    const avgClose = rawAvg > 0 ? rawAvg : (ph + pl) / 2;
    const adjAvg = safeNumeric(row.adj_avg_close, 0);
    const adjEnd = safeNumeric(row.adj_close_end, 0);

    pbRows.push({
      year: yr,
      nav_per_share: roundTo(yearNav, 2),
      eps: epsByYear[yr] ?? null,
      price_high: ph,
      price_low: pl,
      avg_close: roundTo(avgClose, 2),
      ...(adjAvg > 0 ? { adj_avg_close: roundTo(adjAvg, 2) } : {}),
      ...(adjEnd > 0 ? { adj_close_end: roundTo(adjEnd, 2) } : {}),
      pb_high: roundTo(pbH, 2),
      pb_low: roundTo(pbL, 2),
    });
  }

  // Always include current-year reference anchor if historical prices were missing
  if (!pbRows.length) {
    const indBench = getDynamicIndustryBenchmark(coInd);
    const refPb = Math.max(0.6, indBench.avg_pb || pbCurrent || 1.3);
    pbRows.push({
      year: targetYear,
      nav_per_share: roundTo(navCurrent, 2),
      eps: epsCy > 0 ? roundTo(epsCy, 2) : null,
      price_high: roundTo(navCurrent * Math.max(pbCurrent * 1.15, refPb * 1.25), 2),
      price_low: roundTo(navCurrent * Math.min(pbCurrent * 0.85, refPb * 0.8), 2),
      avg_close: roundTo(priceNow, 2),
      pb_high: roundTo(Math.max(pbCurrent * 1.15, refPb * 1.25), 2),
      pb_low: roundTo(Math.min(pbCurrent * 0.85, refPb * 0.8), 2),
    });
  }

  result.pb_table = pbRows;
  // Provide pe_table alias keeping true EPS (never substitute NAV as EPS)
  result.pe_table = pbRows.map((r) => ({
    year: r.year,
    eps: r.eps,
    nav_per_share: r.nav_per_share,
    price_high: r.price_high,
    price_low: r.price_low,
    avg_close: r.avg_close,
    ...(r.adj_avg_close ? { adj_avg_close: r.adj_avg_close } : {}),
    ...(r.adj_close_end ? { adj_close_end: r.adj_close_end } : {}),
    pe_high: r.pb_high,
    pe_low: r.pb_low,
  }));
  result.historical_price_range = buildHistoricalPriceRangeSummary(priceRows, priceNow);

  const pbHighAvg = mean(pbRows.map((r) => r.pb_high));
  const pbLowAvg = mean(pbRows.map((r) => r.pb_low));
  const pbHighLast = pbRows[pbRows.length - 1].pb_high;
  const pbLowLast = pbRows[pbRows.length - 1].pb_low;

  const multScale =
    multiplierScaleOverride !== undefined && multiplierScaleOverride !== null && Number.isFinite(multiplierScaleOverride)
      ? Math.max(0.4, Math.min(2.0, multiplierScaleOverride))
      : 1.0;

  const conRange = {
    label: '股價淨值比保守均值',
    pb_high_ref: roundTo(pbHighAvg * multScale, 2),
    pb_low_ref: roundTo(pbLowAvg * multScale, 2),
    pe_high_ref: roundTo(pbHighAvg * multScale, 2),
    pe_low_ref: roundTo(pbLowAvg * multScale, 2),
    price_upper: roundTo(pbHighAvg * multScale * navNextYear, 2),
    price_lower: roundTo(pbLowAvg * multScale * navNextYear, 2),
  };
  const staRange = {
    label: '近一年股價淨值比不動',
    pb_high_ref: roundTo(pbHighLast * multScale, 2),
    pb_low_ref: roundTo(pbLowLast * multScale, 2),
    pe_high_ref: roundTo(pbHighLast * multScale, 2),
    pe_low_ref: roundTo(pbLowLast * multScale, 2),
    price_upper: roundTo(pbHighLast * multScale * navNextYear, 2),
    price_lower: roundTo(pbLowLast * multScale * navNextYear, 2),
  };
  result.price_range_conservative = conRange;
  result.price_range_static_pe = staRange;

  if (pbRows.length >= 2) {
    const prev = pbRows[pbRows.length - 2];
    const curr = pbRows[pbRows.length - 1];
    result.pb_growth = (curr.pb_high - prev.pb_high) / prev.pb_high;
    result.pe_growth = result.pb_growth;
    result.eps_growth = (curr.nav_per_share - prev.nav_per_share) / prev.nav_per_share;
  }

  const rrCon = step8CalculateRiskReward(priceNow, cashDiv, conRange.price_upper, conRange.price_lower);
  const rrSta = step8CalculateRiskReward(priceNow, cashDiv, staRange.price_upper, staRange.price_lower);
  result.rr_conservative = rrCon;
  result.rr_static_pe = rrSta;

  const winningScenario: 'conservative' | 'static_pe' =
    rrSta.risk_reward > rrCon.risk_reward ? 'static_pe' : 'conservative';
  const winRr = winningScenario === 'static_pe' ? rrSta : rrCon;
  const bestRr = Math.max(rrCon.risk_reward, rrSta.risk_reward);
  result.best_risk_reward = bestRr;
  result.winning_scenario = winningScenario;
  result.rr_winning = winRr;

  const autoFinScore = autoCalculateFinancialScore(sortedMonthly, bwibbu, epsCy, growthRate, cashDiv);
  const fe = evaluateFinancialCriteria({
    stockId,
    industryCode: coInd,
    priceCurrent: priceNow,
    sharesOutstanding,
    epsThisYear: epsCy,
    revenueGrowthRate: growthRate,
    bestRiskReward: bestRr,
    upside: winRr.upside,
    downside: winRr.downside,
    bwibbu: bwibbu ?? {},
    avgNetMargin: null,
    valuationMode: 'PB',
  });
  result.financial_evaluation = fe;

  const hasOverrideScore = financialScoreOverride !== undefined && financialScoreOverride !== null;
  const fePassed = typeof fe.passed_checklist_count === 'number' ? fe.passed_checklist_count : autoFinScore;
  const feTotal =
    typeof fe.total_checklist_count === 'number' && fe.total_checklist_count > 0 ? fe.total_checklist_count : 9;
  const finScore = hasOverrideScore ? financialScoreOverride! : fePassed;
  result.financial_score = finScore;
  result.financial_total_criteria = feTotal;

  const mopsDescPb = [...getNormalizedMopsQuarters(stockId)].sort((a, b) =>
    b.year !== a.year ? b.year - a.year : b.quarter - a.quarter
  );
  const specEvalPb = evaluateNormativeSpec({
    stockId,
    company: company ?? null,
    mopsQuartersDesc: mopsDescPb,
    priceCurrent: priceNow,
    sharesOutstanding,
    annualPrices: priceRows,
    bwibbu: bwibbu ?? null,
    estAnnualRevenueK: typeof result.est_annual_revenue === 'number' ? result.est_annual_revenue : null,
    upsideDecimal: winRr.upside,
    shareholding: store.shareholding.get(stockId) ?? null,
    indBench: getDynamicIndustryBenchmark(coInd),
    valuationMode: 'PB',
  });
  result.spec_evaluation = specEvalPb;
  result.classification = hasOverrideScore
    ? classifyStock(bestRr, finScore, feTotal)
    : evaluateUnifiedTierClassification({
        riskReward: bestRr,
        financialEvaluation: fe as Record<string, any>,
        specEvaluation: specEvalPb as unknown as Record<string, any>,
      });

  const qualityWarnings = collectQualityWarnings({
    company,
    sharesOutstanding,
    mopsDesc: mopsDescPb,
    divInfo,
    cashDivUsed: cashDiv,
    growthWindowType: growthDetails?.window_type,
    growthWindowLabel: growthDetails?.window_label,
  });
  result.quality_warnings = qualityWarnings;
  result.warnings_count = qualityWarnings.filter((w) => w.severity !== 'info').length;

  return result;
}

export interface PeValuationOptions {
  stock_id: string;
  eps_by_year?: Record<number, number> | null;
  shares_outstanding?: number | null;
  known_quarterly_eps?: number[];
  cash_div?: number | null;
  financial_score?: number | null;
  industry_code?: string;
  n_quarters?: number;
  n_months?: number;
  allow_pb_mode?: boolean;
  growth_rate_override?: number | null;
  avg_net_margin_override?: number | null;
  multiplier_scale_override?: number | null;
  roe_override?: number | null;
  payout_override?: number | null;
}

export function peValuation(opts: PeValuationOptions): Record<string, unknown> {
  const stockId = String(opts.stock_id || '').trim();
  const nQuarters = opts.n_quarters ?? 4;
  const nMonths = opts.n_months ?? 6;
  const allowPbMode = opts.allow_pb_mode !== false;
  const result: Record<string, unknown> = {
    stock_id: stockId,
    status: '完成',
    valuation_mode: 'PE',
    valuation_mode_label: '本益比倍數 (P/E) 估值模式',
  };

  try {
    const monthlyRows = getMonthlyRevenue(stockId);
    const incomeRows = getIncomeStatement(stockId);
    const priceRows = getAnnualPriceRange(stockId);
    const bwibbu = getImpliedEpsFromPe(stockId);
    const company = store.companies.get(stockId);

    const coInd = company?.industry_code || company?.ind_code || opts.industry_code || 'ci';
    const isPbIndustry = isExcludedIndustry(coInd) || isExcludedIndustry(company?.industry_name);

    const sharesOutstanding = opts.shares_outstanding ?? company?.shares_outstanding ?? null;
    if (!sharesOutstanding || !Number.isFinite(sharesOutstanding) || sharesOutstanding <= 0) {
      throw new ValuationSkipError('流通在外股數異常');
    }
    result.shares_outstanding = sharesOutstanding;

    const divInfo = getLatestCashDividendInfo(stockId);
    const hasManualCashDiv = opts.cash_div !== undefined && opts.cash_div !== null;
    const cashDiv = hasManualCashDiv ? opts.cash_div! : divInfo.cash_div;
    result.cash_div = cashDiv;
    result.raw_cash_div = hasManualCashDiv ? cashDiv : divInfo.raw_cash_div;
    result.dividend_year = divInfo.dividend_year;
    result.dividend_period_count = divInfo.period_count;
    result.ex_div_date = divInfo.ex_div_date;
    result.actual_ex_div_date = divInfo.actual_ex_div_date;
    result.is_already_ex_div = hasManualCashDiv ? false : divInfo.is_already_ex_div;
    result.dividend_status = hasManualCashDiv
      ? cashDiv > 0
        ? 'active'
        : 'none'
      : divInfo.dividend_status;
    result.dividend_status_label = hasManualCashDiv
      ? `手動指定股利 ${cashDiv.toFixed(2)} 元`
      : divInfo.dividend_status_label;

    const peRow = getPeRatio(stockId);
    const priceNow = Number(peRow?.close_price ?? bwibbu?.close_price ?? 0);
    if (!priceNow || priceNow <= 0) {
      throw new ValuationSkipError('無有效收盤價資料');
    }
    result.price_current = priceNow;

    if (isPbIndustry) {
      if (!allowPbMode) {
        throw new ValuationSkipError(
          `產業 [${company?.industry_name || coInd}] 屬於建材營造或金融保險業，不適用本益比估值模型（已自動排除）`
        );
      }
      return runPbValuationModel({
        stockId,
        coInd,
        priceNow,
        cashDiv,
        divInfo: hasManualCashDiv ? null : divInfo,
        sharesOutstanding,
        monthlyRows,
        incomeRows,
        priceRows,
        bwibbu,
        financialScoreOverride: opts.financial_score,
        roeOverride: opts.roe_override,
        payoutOverride: opts.payout_override,
        multiplierScaleOverride: opts.multiplier_scale_override,
      });
    }

    result.company_history = buildCompanyHistory(stockId, sharesOutstanding);
    if (bwibbu?.pb_ratio) result.pb_current = roundTo(bwibbu.pb_ratio, 2);

    const sortedMonthly = [...monthlyRows].sort((a, b) =>
      b.year !== a.year ? b.year - a.year : b.month - a.month
    );

    // Step 1 (Stock-specific latest year/month + Seasonality-adjusted annual revenue)
    const revEst = step1EstimateFullYearRevenue(sortedMonthly);
    const estRev = revEst.est_annual_revenue;
    const targetYear = revEst.latest_year;
    result.est_annual_revenue = estRev;
    result.revenue_latest_year = targetYear;
    result.revenue_latest_ym = revEst.latest_ym;
    result.revenue_latest_month = revEst.latest_month;
    result.revenue_ytd = revEst.ytd_revenue;
    result.revenue_est_method = revEst.method;
    result.seasonal_ytd_share = revEst.seasonal_ytd_share;
    result.monthly_trend = sortedMonthly.slice(0, 12).map((r) => ({
      year: r.year,
      month: r.month,
      data_ym: r.data_ym,
      rev_month: r.rev_month ?? 0,
      rev_yoy_pct: r.rev_yoy_pct ?? 0,
      rev_mom_pct: r.rev_mom_pct ?? 0,
    }));

    // Step 3 known quarters: auto-extract targetYear quarters when omitted
    let knownQuarterlyEps: number[];
    let knownQuartersSource: 'manual' | 'auto_income' | 'none';
    if (Array.isArray(opts.known_quarterly_eps)) {
      knownQuarterlyEps = opts.known_quarterly_eps.filter((v) => Number.isFinite(v)).slice(0, 4);
      knownQuartersSource = knownQuarterlyEps.length > 0 ? 'manual' : 'none';
    } else {
      const byQ = new Map<number, number>();
      const sameYearRows = incomeRows
        .filter((r) => toWesternYear(r.year) === targetYear && Number.isFinite(r.eps_basic))
        .sort((a, b) => a.quarter - b.quarter);
      for (const r of sameYearRows) {
        if (r.quarter >= 1 && r.quarter <= 4 && !byQ.has(r.quarter)) {
          byQ.set(r.quarter, r.eps_basic);
        }
      }
      knownQuarterlyEps = Array.from(byQ.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, eps]) => eps);
      knownQuartersSource = knownQuarterlyEps.length > 0 ? 'auto_income' : 'none';
    }

    // Step 2 & 3 (Strict loss guard: never let BWIBBU fallback rescue negative income statements)
    let epsCy: number;
    let estAnnualNiForNy: number;
    const marginOverride =
      opts.avg_net_margin_override !== undefined &&
      opts.avg_net_margin_override !== null &&
      Number.isFinite(opts.avg_net_margin_override)
        ? Math.max(0.005, Math.min(0.85, opts.avg_net_margin_override))
        : null;

    if (marginOverride !== null && estRev > 0) {
      const estAnnualNiBase = estRev * marginOverride;
      const estQuarterlyNi = estAnnualNiBase / 4;
      result.avg_net_margin = marginOverride;
      result.est_annual_net_income = estAnnualNiBase;
      result.quarters_used = incomeRows.length || 4;
      result.margin_source = 'scenario_override';
      epsCy = step3EstimateEpsThisYear(
        estAnnualNiBase,
        sharesOutstanding,
        knownQuarterlyEps,
        estQuarterlyNi
      );
      estAnnualNiForNy =
        knownQuarterlyEps.length > 0 ? (epsCy * sharesOutstanding) / 1000 : estAnnualNiBase;
    } else if (incomeRows.length > 0) {
      const niEst = step2EstimateAnnualNetIncome(incomeRows, estRev, nQuarters);
      result.avg_net_margin = niEst.avg_net_margin;
      result.est_annual_net_income = niEst.est_annual_net_income;
      result.quarters_used = niEst.quarters_used;
      result.margin_source = 'income_statement';
      epsCy = step3EstimateEpsThisYear(
        niEst.est_annual_net_income,
        sharesOutstanding,
        knownQuarterlyEps,
        niEst.est_quarterly_net_income
      );
      estAnnualNiForNy =
        knownQuarterlyEps.length > 0
          ? (epsCy * sharesOutstanding) / 1000
          : niEst.est_annual_net_income;
    } else {
      epsCy = epsFallback(knownQuarterlyEps, bwibbu);
      estAnnualNiForNy = (epsCy * sharesOutstanding) / 1000;
      result.avg_net_margin = null;
      result.est_annual_net_income = estAnnualNiForNy;
      result.quarters_used = 0;
      result.margin_source = 'bwibbu_fallback';
    }

    result.est_annual_net_income_adjusted = estAnnualNiForNy;
    result.eps_this_year = epsCy;
    result.known_quarters = knownQuarterlyEps.length;
    result.known_quarters_eps = knownQuarterlyEps;
    result.known_quarters_source = knownQuartersSource;

    // Step 4 & 5
    const growthDetails = step4EstimateRevenueGrowthDetails(sortedMonthly, nMonths);
    const hasGrowthOverride =
      opts.growth_rate_override !== undefined &&
      opts.growth_rate_override !== null &&
      Number.isFinite(opts.growth_rate_override);
    const growth = hasGrowthOverride
      ? Math.max(-0.5, Math.min(1.5, opts.growth_rate_override!))
      : growthDetails.growth_rate;
    result.revenue_growth_rate = growth;
    result.geo_mean_growth = growthDetails.geo_mean_growth;
    result.latest_month_yoy = growthDetails.latest_month_yoy;
    result.growth_window_type = growthDetails.window_type;
    result.growth_window_label = growthDetails.window_label;
    result.growth_months_used = growthDetails.months_used;

    const ny = step5EstimateEpsNextYear(estAnnualNiForNy, sharesOutstanding, growth);
    result.eps_next_year = ny.est_next_eps;
    result.est_next_net_income = ny.est_next_net_income;

    // Historical EPS (past years require complete 4Q or full-year flag; ROC keys normalized)
    let epsByYear: Record<number, number>;
    if (opts.eps_by_year) {
      epsByYear = {};
      for (const [k, v] of Object.entries(opts.eps_by_year)) {
        const wy = toWesternYear(k);
        const num = Number(v);
        if (Number.isFinite(num) && num > 0) epsByYear[wy] = num;
      }
    } else {
      epsByYear = buildHistoricalEpsByYear(stockId, epsCy, bwibbu, targetYear);
    }

    // Step 6 (retain current estimated year targetYear per confirmed rule)
    const epsFull = { ...epsByYear, [targetYear]: epsCy };
    const peEpsPayload = buildEpsHistoryPayload(
      stockId,
      targetYear,
      epsCy,
      ny.est_next_eps,
      knownQuarterlyEps,
      epsByYear,
      opts.eps_by_year
    );
    result.eps_history = peEpsPayload.eps_history;
    result.eps_quarters = peEpsPayload.eps_quarters;
    const peBuilt = step6BuildPeRange(priceRows, epsFull, priceNow);
    result.pe_table = peBuilt.rows;
    result.historical_price_range = buildHistoricalPriceRangeSummary(priceRows, priceNow);
    if (peBuilt.peGrowth !== undefined) result.pe_growth = peBuilt.peGrowth;
    if (peBuilt.epsGrowth !== undefined) result.eps_growth = peBuilt.epsGrowth;
    const step61 = evaluateStep61GrowthDiagnostics(peBuilt.peGrowth, peBuilt.epsGrowth);
    result.pe_eps_growth_status = step61.status;
    result.pe_eps_growth_note = step61.note;

    // Step 7
    const multScale =
      opts.multiplier_scale_override !== undefined &&
      opts.multiplier_scale_override !== null &&
      Number.isFinite(opts.multiplier_scale_override)
        ? Math.max(0.4, Math.min(2.0, opts.multiplier_scale_override))
        : 1.0;
    const rawPriceRanges = step7EstimatePriceRange(peBuilt.rows, ny.est_next_eps);
    const priceRanges =
      multScale === 1.0
        ? rawPriceRanges
        : {
            conservative: {
              ...rawPriceRanges.conservative,
              pe_high_ref: rawPriceRanges.conservative.pe_high_ref * multScale,
              pe_low_ref: rawPriceRanges.conservative.pe_low_ref * multScale,
              price_upper: rawPriceRanges.conservative.price_upper * multScale,
              price_lower: rawPriceRanges.conservative.price_lower * multScale,
            },
            static_pe: {
              ...rawPriceRanges.static_pe,
              pe_high_ref: rawPriceRanges.static_pe.pe_high_ref * multScale,
              pe_low_ref: rawPriceRanges.static_pe.pe_low_ref * multScale,
              price_upper: rawPriceRanges.static_pe.price_upper * multScale,
              price_lower: rawPriceRanges.static_pe.price_lower * multScale,
            },
          };
    result.price_range_conservative = priceRanges.conservative;
    result.price_range_static_pe = priceRanges.static_pe;

    // Step 8
    const rrCon = step8CalculateRiskReward(
      priceNow,
      cashDiv,
      priceRanges.conservative.price_upper,
      priceRanges.conservative.price_lower
    );
    const rrSta = step8CalculateRiskReward(
      priceNow,
      cashDiv,
      priceRanges.static_pe.price_upper,
      priceRanges.static_pe.price_lower
    );
    result.rr_conservative = rrCon;
    result.rr_static_pe = rrSta;

    const winningScenario: 'conservative' | 'static_pe' =
      rrSta.risk_reward > rrCon.risk_reward ? 'static_pe' : 'conservative';
    const winRr = winningScenario === 'static_pe' ? rrSta : rrCon;
    const bestRr = Math.max(rrCon.risk_reward, rrSta.risk_reward);
    result.best_risk_reward = bestRr;
    result.winning_scenario = winningScenario;
    result.rr_winning = winRr;

    const autoFinScore = autoCalculateFinancialScore(sortedMonthly, bwibbu, epsCy, growth, cashDiv);
    const fe = evaluateFinancialCriteria({
      stockId,
      industryCode: coInd,
      priceCurrent: priceNow,
      sharesOutstanding,
      epsThisYear: epsCy,
      revenueGrowthRate: growth,
      bestRiskReward: bestRr,
      upside: winRr.upside,
      downside: winRr.downside,
      bwibbu: bwibbu ?? {},
      avgNetMargin: typeof result.avg_net_margin === 'number' ? result.avg_net_margin : null,
      valuationMode: 'PE',
    });
    result.financial_evaluation = fe;

    const hasOverrideScore = opts.financial_score !== undefined && opts.financial_score !== null;
    const fePassed = typeof fe.passed_checklist_count === 'number' ? fe.passed_checklist_count : autoFinScore;
    const feTotal =
      typeof fe.total_checklist_count === 'number' && fe.total_checklist_count > 0 ? fe.total_checklist_count : 9;
    const finScore = hasOverrideScore ? opts.financial_score! : fePassed;
    result.financial_score = finScore;
    result.financial_total_criteria = feTotal;

    const mopsDescPe = [...getNormalizedMopsQuarters(stockId)].sort((a, b) =>
      b.year !== a.year ? b.year - a.year : b.quarter - a.quarter
    );
    const specEvalPe = evaluateNormativeSpec({
      stockId,
      company: company ?? null,
      mopsQuartersDesc: mopsDescPe,
      priceCurrent: priceNow,
      sharesOutstanding,
      annualPrices: priceRows,
      bwibbu: bwibbu ?? null,
      estAnnualRevenueK: typeof result.est_annual_revenue === 'number' ? result.est_annual_revenue : null,
      upsideDecimal: winRr.upside,
      shareholding: store.shareholding.get(stockId) ?? null,
      indBench: getDynamicIndustryBenchmark(coInd),
      valuationMode: 'PE',
    });
    result.spec_evaluation = specEvalPe;
    result.classification = hasOverrideScore
      ? classifyStock(bestRr, finScore, feTotal)
      : evaluateUnifiedTierClassification({
          riskReward: bestRr,
          financialEvaluation: fe as Record<string, any>,
          specEvaluation: specEvalPe as unknown as Record<string, any>,
        });

    const qualityWarnings = collectQualityWarnings({
      company,
      sharesOutstanding,
      mopsDesc: mopsDescPe,
      divInfo: hasManualCashDiv ? null : divInfo,
      cashDivUsed: cashDiv,
      growthWindowType: growthDetails.window_type,
      growthWindowLabel: growthDetails.window_label,
      step61Warning: step61.warning,
    });
    result.quality_warnings = qualityWarnings;
    result.warnings_count = qualityWarnings.filter((w) => w.severity !== 'info').length;
  } catch (err) {
    if (err instanceof ValuationSkipError) {
      result.status = '跳過';
      result.reason = err.message;
    } else {
      result.status = '錯誤';
      result.reason = (err as Error).message;
    }
  }

  return result;
}
