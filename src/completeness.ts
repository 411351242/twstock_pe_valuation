import { getCandidateQuartersForCompany, getExpectedLatestMopsQuarterForCompany } from './mopsCalendar.js';
import { store } from './store.js';

export const TARGET_MIN_QUARTERS = 14;
export const TARGET_FETCH_QUARTERS = 18;
export const TARGET_MIN_PRICE_YEARS = 3;
export const TARGET_FETCH_PRICE_YEARS = 6;
export const TARGET_MIN_REVENUE_MONTHS = 24;
export const TARGET_FETCH_REVENUE_MONTHS = 36;

export interface DesiredHistoryDepth {
  desiredQuarters: number;
  minQuarters: number;
  fetchQuarters: number;
  minPriceYears: number;
  desiredPriceYears: number;
  minRevenueMonths: number;
  fetchRevenueMonths: number;
  listedYears: number | null;
}

export interface StockCompletenessReport {
  stock_id: string;
  complete: boolean;
  missing_fields: string[];
  expected_latest_quarter: string;
  metrics: {
    has_quote: boolean;
    mops_quarters: number;
    cfo_quarters: number;
    min_quarters: number;
    fetch_quarters: number;
    has_latest_quarter: boolean;
    annual_price_years: number;
    min_price_years: number;
    revenue_months: number;
    min_revenue_months: number;
  };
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

export function resolveDesiredHistoryDepth(
  stockId: string,
  now = new Date()
): DesiredHistoryDepth {
  const company = store.companies.get(stockId.trim()) ?? null;
  const listedYears = parseListedYearsAgo(company?.listed_date, now);
  if (listedYears !== null && listedYears < 4.0) {
    const monthsListed = Math.max(3, Math.floor(listedYears * 12));
    const minQuarters = Math.max(2, Math.min(TARGET_MIN_QUARTERS, Math.floor(monthsListed / 3)));
    const fetchQuarters = Math.min(24, minQuarters + 4);
    const minPriceYears = Math.max(1, Math.min(TARGET_MIN_PRICE_YEARS, Math.ceil(listedYears)));
    const desiredPriceYears = Math.max(1, Math.min(TARGET_FETCH_PRICE_YEARS, Math.ceil(listedYears) + 1));
    const minRevenueMonths = Math.max(3, Math.min(TARGET_MIN_REVENUE_MONTHS, monthsListed));
    const fetchRevenueMonths = Math.max(6, Math.min(TARGET_FETCH_REVENUE_MONTHS, monthsListed + 6));
    return {
      desiredQuarters: minQuarters,
      minQuarters,
      fetchQuarters,
      minPriceYears,
      desiredPriceYears,
      minRevenueMonths,
      fetchRevenueMonths,
      listedYears,
    };
  }

  const oldest = getCandidateQuartersForCompany(TARGET_FETCH_QUARTERS, now, company).at(-1);
  const extraToQ1 = oldest ? oldest.quarter - 1 : 0;
  const fetchQuarters = Math.min(24, TARGET_FETCH_QUARTERS + extraToQ1);
  return {
    desiredQuarters: TARGET_MIN_QUARTERS,
    minQuarters: TARGET_MIN_QUARTERS,
    fetchQuarters,
    minPriceYears: TARGET_MIN_PRICE_YEARS,
    desiredPriceYears: TARGET_FETCH_PRICE_YEARS,
    minRevenueMonths: TARGET_MIN_REVENUE_MONTHS,
    fetchRevenueMonths: TARGET_FETCH_REVENUE_MONTHS,
    listedYears,
  };
}

export function evaluateStockCompleteness(
  stockId: string,
  now = new Date()
): StockCompletenessReport {
  const sid = stockId.trim();
  const company = store.companies.get(sid) ?? null;
  const depth = resolveDesiredHistoryDepth(sid, now);
  const expectedLatest = getExpectedLatestMopsQuarterForCompany(now, company);
  const expectedLabel = `${expectedLatest.year}Q${expectedLatest.quarter}`;

  if (!sid) {
    return {
      stock_id: sid,
      complete: false,
      missing_fields: ['無效股票代號'],
      expected_latest_quarter: expectedLabel,
      metrics: {
        has_quote: false,
        mops_quarters: 0,
        cfo_quarters: 0,
        min_quarters: depth.minQuarters,
        fetch_quarters: depth.fetchQuarters,
        has_latest_quarter: false,
        annual_price_years: 0,
        min_price_years: depth.minPriceYears,
        revenue_months: 0,
        min_revenue_months: depth.minRevenueMonths,
      },
    };
  }

  const missingFields: string[] = [];

  const quote = store.dailyBwibbu.get(sid);
  const hasQuote = Boolean(quote && Number.isFinite(Number(quote.close_price)) && Number(quote.close_price) > 0);
  if (!hasQuote) {
    missingFields.push('最新收盤價 (daily_bwibbu)');
  }

  const realMops = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated);
  const cfoReadyCount = realMops.filter((r) => r.cfo !== null && r.cfo !== undefined).length;
  const hasLatestQuarter = realMops.some(
    (r) => r.year === expectedLatest.year && r.quarter === expectedLatest.quarter
  );

  if (realMops.length < depth.minQuarters) {
    missingFields.push(`近${depth.minQuarters}季財報 (${realMops.length}/${depth.minQuarters})`);
  }
  if (cfoReadyCount < depth.minQuarters) {
    missingFields.push(`近${depth.minQuarters}季現金流CFO (${cfoReadyCount}/${depth.minQuarters})`);
  }
  if (!hasLatestQuarter) {
    missingFields.push(`最新法定財報 ${expectedLabel}`);
  }

  const prices = store.annualPrices.get(sid) ?? [];
  if (prices.length < depth.minPriceYears) {
    missingFields.push(`近${depth.minPriceYears}年年度股價 (${prices.length}/${depth.minPriceYears})`);
  }

  const revs = store.monthlyRevenues.get(sid) ?? [];
  if (revs.length < depth.minRevenueMonths) {
    missingFields.push(`近${depth.minRevenueMonths}個月營收 (${revs.length}/${depth.minRevenueMonths})`);
  }

  return {
    stock_id: sid,
    complete: missingFields.length === 0,
    missing_fields: missingFields,
    expected_latest_quarter: expectedLabel,
    metrics: {
      has_quote: hasQuote,
      mops_quarters: realMops.length,
      cfo_quarters: cfoReadyCount,
      min_quarters: depth.minQuarters,
      fetch_quarters: depth.fetchQuarters,
      has_latest_quarter: hasLatestQuarter,
      annual_price_years: prices.length,
      min_price_years: depth.minPriceYears,
      revenue_months: revs.length,
      min_revenue_months: depth.minRevenueMonths,
    },
  };
}
