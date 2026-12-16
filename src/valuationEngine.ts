import { evaluateFinancialCriteria } from './financialEvaluator.js';
import { evaluateNormativeSpec } from './specAnalyzer.js';
import {
  AnnualPriceRow,
  IncomeStatementRow,
  MonthlyRevenueRow,
  getAnnualPriceRange,
  getDynamicIndustryBenchmark,
  getEpsData,
  getImpliedEpsFromPe,
  getIncomeStatement,
  getLatestCashDividend,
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
// - RR_THRESHOLD (2.0)：classifyStock 分類 Tier 1–3 的基準；全市場掃描預設篩選與 9 項檢核指標 #9 門檻為 1.5
export const EPS_MIN_THRESHOLD = 0.1;
export const PE_UPPER_LIMIT = 150;
export const PB_UPPER_LIMIT = 12;
export const RR_THRESHOLD = 2.0;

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
    throw new ValuationSkipError('損益表無資料且 BWIBBU 無法提供 EPS，無法進行估值');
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
  const kq = knownQuarterlyEps.length;
  const uq = 4 - kq;

  let eps: number;
  if (kq === 0) {
    eps = (estAnnualNi * 1000) / sharesOutstanding;
  } else {
    const knownSum = knownQuarterlyEps.reduce((a, b) => a + b, 0);
    const estUnknown = ((estQuarterlyNi * 1000) / sharesOutstanding) * uq;
    eps = knownSum + estUnknown;
  }

  if (Math.abs(eps) < EPS_MIN_THRESHOLD) {
    throw new ValuationSkipError(`預估 EPS=${eps.toFixed(4)} 過小，P/E 計算失真`);
  }
  return eps;
}

function step4EstimateRevenueGrowth(monthlyRows: MonthlyRevenueRow[], nMonths = 6): number {
  if (!monthlyRows.length) {
    throw new ValuationSkipError('無月營收年增率資料');
  }
  const yoySeries = monthlyRows
    .slice(0, nMonths)
    .map((r) => r.rev_yoy_pct)
    .filter((v) => Number.isFinite(v));

  if (!yoySeries.length) {
    throw new ValuationSkipError('年增率資料不足');
  }

  const yoyDecimal = yoySeries.map((v) => Math.max(-0.95, v / 100.0));
  const product = yoyDecimal.reduce((acc, v) => acc * (1 + v), 1);
  const geoMean = product >= 0 ? product ** (1 / yoyDecimal.length) - 1 : -1;
  const latestYoy = yoyDecimal[0];
  return Math.min(Number.isFinite(geoMean) ? geoMean : latestYoy, latestYoy);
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
  pe_high: number;
  pe_low: number;
}

interface PbRangeRow {
  year: number;
  nav_per_share: number;
  eps: number | null;
  price_high: number;
  price_low: number;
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
    if (!row) {
      if (currentPrice && currentPrice > 0) {
        ph = currentPrice * Math.sqrt(alpha);
        pl = currentPrice / Math.sqrt(alpha);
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
    }

    if (!Number.isFinite(ph) || !Number.isFinite(pl) || ph <= 0 || pl <= 0) continue;

    let peH = ph / eps;
    let peL = pl / eps;
    if (peH > PE_UPPER_LIMIT) peH = PE_UPPER_LIMIT;
    if (peL < 3.0) peL = 3.0;
    if (peL >= peH) peL = peH * 0.5;

    records.push({
      year,
      eps,
      price_high: ph,
      price_low: pl,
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
  if (downside > 0.001) {
    rr = upside > 0 ? upside / downside : 0.0;
  } else {
    rr = upside > 0 ? Math.max(1.0, upside * 15.0) : 0.0;
  }

  return {
    ref_price: ref,
    upside,
    downside,
    risk_reward: Math.round(Math.max(0.0, rr) * 100) / 100,
  };
}

/**
 * 依據最佳盈虧比與財務評分產出 Tier 0–3 分級（與前端掃描篩選器一致）：
 * - Tier 0: 盈虧比 < RR_THRESHOLD (2.0)
 * - Tier 1: ratio < 0.4（多項不符）
 * - Tier 2: ratio < 0.75（部分符合）
 * - Tier 3: ratio >= 0.75（幾乎符合）
 * 預設分母 totalCriteria = 7，對應 autoCalculateFinancialScore 的 7 項量化指標。
 */
function classifyStock(riskReward: number, financialScore = 0, totalCriteria = 7) {
  const ratio = totalCriteria > 0 ? financialScore / totalCriteria : 0;
  if (riskReward < RR_THRESHOLD) {
    return {
      tier: 0,
      label: '不符合門檻（盈虧比不足）',
      risk_reward: riskReward,
      financial_ratio: ratio,
    };
  }

  let tier = 3;
  let label = '第三類：盈虧比大，財務指標幾乎符合';
  if (ratio < 0.4) {
    tier = 1;
    label = '第一類：盈虧比大，財務指標多項不符';
  } else if (ratio < 0.75) {
    tier = 2;
    label = '第二類：盈虧比大，財務指標部分符合';
  }

  return {
    tier,
    label,
    risk_reward: riskReward,
    financial_ratio: ratio,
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

function buildHistoricalEpsByYear(
  stockId: string,
  fallbackEps: number,
  bwibbu: { implied_ttm_eps?: number } | null
): Record<number, number> {
  const epsRows = getEpsData(stockId);
  const yearSums = new Map<number, number>();
  for (const r of epsRows) {
    const wy = toWesternYear(r.year);
    if (Number.isFinite(r.eps_basic)) {
      if (r.is_full_year) {
        yearSums.set(wy, r.eps_basic);
      } else {
        yearSums.set(wy, (yearSums.get(wy) ?? 0) + r.eps_basic);
      }
    }
  }
  const epsByYear: Record<number, number> = {};
  for (const [wy, total] of yearSums.entries()) {
    if (total > 0) epsByYear[wy] = roundTo(total, 2);
  }
  if (Object.keys(epsByYear).length === 0) {
    const ttm = bwibbu?.implied_ttm_eps ?? fallbackEps;
    if (Number.isFinite(ttm) && ttm > 0) {
      epsByYear[new Date().getFullYear() - 1] = roundTo(ttm * 0.9, 2);
    }
  }
  return epsByYear;
}

function runPbValuationModel(opts: {
  stockId: string;
  coInd: string;
  priceNow: number;
  cashDiv: number;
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

  const result: Record<string, unknown> = {
    stock_id: stockId,
    status: '完成',
    valuation_mode: 'PB',
    valuation_mode_label: '股價淨值比 (P/B) 估值模式',
    shares_outstanding: sharesOutstanding,
    cash_div: cashDiv,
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
  result.est_annual_revenue = revEst?.est_annual_revenue ?? 0;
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
  if (monthlyRows.length > 0) {
    try {
      growthRate = step4EstimateRevenueGrowth(monthlyRows, 6);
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
  result.avg_net_margin = null;
  result.est_annual_net_income = (epsCy * sharesOutstanding) / 1000;
  result.est_next_net_income = (Number(result.eps_next_year) * sharesOutstanding) / 1000;
  result.quarters_used = incomeRows.length;
  result.margin_source = 'pb_valuation_mode';
  result.known_quarters = incomeRows.length;
  result.nav_next_year = roundTo(navNextYear, 2);
  result.bvps_growth_rate = roundTo(bvpsGrowth, 4);

  // Historical PB range using annual prices + balance sheet / equity-implied BPS
  const epsByYear = buildHistoricalEpsByYear(stockId, epsCy, bwibbu);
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

    pbRows.push({
      year: yr,
      nav_per_share: roundTo(yearNav, 2),
      eps: epsByYear[yr] ?? null,
      price_high: ph,
      price_low: pl,
      pb_high: roundTo(pbH, 2),
      pb_low: roundTo(pbL, 2),
    });
  }

  // Always include current-year reference anchor if historical prices were missing
  if (!pbRows.length) {
    const indBench = getDynamicIndustryBenchmark(coInd);
    const refPb = Math.max(0.6, indBench.avg_pb || pbCurrent || 1.3);
    pbRows.push({
      year: currentYear,
      nav_per_share: roundTo(navCurrent, 2),
      eps: epsCy > 0 ? roundTo(epsCy, 2) : null,
      price_high: roundTo(navCurrent * Math.max(pbCurrent * 1.15, refPb * 1.25), 2),
      price_low: roundTo(navCurrent * Math.min(pbCurrent * 0.85, refPb * 0.8), 2),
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
    pe_high: r.pb_high,
    pe_low: r.pb_low,
  }));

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

  const bestRr = Math.max(rrCon.risk_reward, rrSta.risk_reward);
  result.best_risk_reward = bestRr;

  const finScore =
    financialScoreOverride !== undefined && financialScoreOverride !== null
      ? financialScoreOverride
      : autoCalculateFinancialScore(monthlyRows, bwibbu, epsCy, growthRate, cashDiv);
  result.financial_score = finScore;
  result.classification = classifyStock(bestRr, finScore);

  result.financial_evaluation = evaluateFinancialCriteria({
    stockId,
    industryCode: coInd,
    priceCurrent: priceNow,
    sharesOutstanding,
    epsThisYear: epsCy,
    revenueGrowthRate: growthRate,
    bestRiskReward: bestRr,
    upside: rrCon.upside,
    downside: rrCon.downside,
    bwibbu: bwibbu ?? {},
    avgNetMargin: null,
    valuationMode: 'PB',
  });

  const mopsDescPb = [...getNormalizedMopsQuarters(stockId)].sort((a, b) =>
    b.year !== a.year ? b.year - a.year : b.quarter - a.quarter
  );
  result.spec_evaluation = evaluateNormativeSpec({
    stockId,
    company: store.companies.get(stockId) ?? null,
    mopsQuartersDesc: mopsDescPb,
    priceCurrent: priceNow,
    sharesOutstanding,
    annualPrices: priceRows,
    bwibbu: bwibbu ?? null,
    estAnnualRevenueK: typeof result.est_annual_revenue === 'number' ? result.est_annual_revenue : null,
    upsideDecimal: rrCon.upside,
    shareholding: store.shareholding.get(stockId) ?? null,
    indBench: getDynamicIndustryBenchmark(coInd),
    valuationMode: 'PB',
  });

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
  const knownQuarterlyEps = opts.known_quarterly_eps ?? [];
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

    const cashDiv =
      opts.cash_div !== undefined && opts.cash_div !== null
        ? opts.cash_div
        : getLatestCashDividend(stockId);
    result.cash_div = cashDiv;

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

    // Step 1 (Stock-specific latest month + Seasonality-adjusted annual revenue)
    const revEst = step1EstimateFullYearRevenue(sortedMonthly);
    const estRev = revEst.est_annual_revenue;
    result.est_annual_revenue = estRev;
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

    // Step 2 & 3
    let epsCy: number;
    let estAnnualNiForNy: number;
    const marginOverride =
      opts.avg_net_margin_override !== undefined &&
      opts.avg_net_margin_override !== null &&
      Number.isFinite(opts.avg_net_margin_override)
        ? Math.max(0.005, Math.min(0.85, opts.avg_net_margin_override))
        : null;

    if (marginOverride !== null && estRev > 0) {
      estAnnualNiForNy = estRev * marginOverride;
      const estQuarterlyNi = estAnnualNiForNy / 4;
      result.avg_net_margin = marginOverride;
      result.est_annual_net_income = estAnnualNiForNy;
      result.quarters_used = incomeRows.length || 4;
      result.margin_source = 'scenario_override';
      epsCy = step3EstimateEpsThisYear(
        estAnnualNiForNy,
        sharesOutstanding,
        knownQuarterlyEps,
        estQuarterlyNi
      );
    } else if (incomeRows.length > 0) {
      try {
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
        estAnnualNiForNy = niEst.est_annual_net_income;
      } catch {
        epsCy = epsFallback(knownQuarterlyEps, bwibbu);
        estAnnualNiForNy = (epsCy * sharesOutstanding) / 1000;
        result.avg_net_margin = null;
        result.est_annual_net_income = estAnnualNiForNy;
        result.quarters_used = 0;
        result.margin_source = 'bwibbu_fallback';
      }
    } else {
      epsCy = epsFallback(knownQuarterlyEps, bwibbu);
      estAnnualNiForNy = (epsCy * sharesOutstanding) / 1000;
      result.avg_net_margin = null;
      result.est_annual_net_income = estAnnualNiForNy;
      result.quarters_used = 0;
      result.margin_source = 'bwibbu_fallback';
    }

    result.eps_this_year = epsCy;
    result.known_quarters = knownQuarterlyEps.length;

    // Step 4 & 5
    const growth =
      opts.growth_rate_override !== undefined &&
      opts.growth_rate_override !== null &&
      Number.isFinite(opts.growth_rate_override)
        ? Math.max(-0.5, Math.min(1.5, opts.growth_rate_override))
        : step4EstimateRevenueGrowth(sortedMonthly, nMonths);
    result.revenue_growth_rate = growth;
    result.growth_months_used = sortedMonthly.slice(0, nMonths).filter((r) => Number.isFinite(r.rev_yoy_pct)).length;

    const ny = step5EstimateEpsNextYear(estAnnualNiForNy, sharesOutstanding, growth);
    result.eps_next_year = ny.est_next_eps;
    result.est_next_net_income = ny.est_next_net_income;

    // Historical EPS
    const epsByYear: Record<number, number> = opts.eps_by_year
      ? { ...opts.eps_by_year }
      : buildHistoricalEpsByYear(stockId, epsCy, bwibbu);

    const finScore =
      opts.financial_score !== undefined && opts.financial_score !== null
        ? opts.financial_score
        : autoCalculateFinancialScore(monthlyRows, bwibbu, epsCy, growth, cashDiv);
    result.financial_score = finScore;

    // Step 6
    const epsFull = { ...epsByYear, [new Date().getFullYear()]: epsCy };
    const peBuilt = step6BuildPeRange(priceRows, epsFull, priceNow);
    result.pe_table = peBuilt.rows;
    if (peBuilt.peGrowth !== undefined) result.pe_growth = peBuilt.peGrowth;
    if (peBuilt.epsGrowth !== undefined) result.eps_growth = peBuilt.epsGrowth;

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

    const bestRr = Math.max(rrCon.risk_reward, rrSta.risk_reward);
    result.best_risk_reward = bestRr;

    result.classification = classifyStock(bestRr, finScore);

    result.financial_evaluation = evaluateFinancialCriteria({
      stockId,
      industryCode: coInd,
      priceCurrent: priceNow,
      sharesOutstanding,
      epsThisYear: epsCy,
      revenueGrowthRate: growth,
      bestRiskReward: bestRr,
      upside: rrCon.upside,
      downside: rrCon.downside,
      bwibbu: bwibbu ?? {},
      avgNetMargin: typeof result.avg_net_margin === 'number' ? result.avg_net_margin : null,
      valuationMode: 'PE',
    });

    const mopsDescPe = [...getNormalizedMopsQuarters(stockId)].sort((a, b) =>
      b.year !== a.year ? b.year - a.year : b.quarter - a.quarter
    );
    result.spec_evaluation = evaluateNormativeSpec({
      stockId,
      company: company ?? null,
      mopsQuartersDesc: mopsDescPe,
      priceCurrent: priceNow,
      sharesOutstanding,
      annualPrices: priceRows,
      bwibbu: bwibbu ?? null,
      estAnnualRevenueK: typeof result.est_annual_revenue === 'number' ? result.est_annual_revenue : null,
      upsideDecimal: rrCon.upside,
      shareholding: store.shareholding.get(stockId) ?? null,
      indBench: getDynamicIndustryBenchmark(coInd),
      valuationMode: 'PE',
    });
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
