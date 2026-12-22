import fs from 'node:fs';
import path from 'node:path';
import { MarketDatabase } from './db.js';
import {
  fetchWithRetry,
  getHttpClientStats,
  isTwseBlocked,
  resetTwseCircuitBreaker,
} from './httpClient.js';
import type { PeerSample } from './industryDistribution.js';
import {
  fetchAnnualPricesViaYfinanceBatch,
  fetchLatestPricesViaYfinanceBatch,
  fetchUnifiedPricesViaYfinanceBatch,
} from './yfinanceFallback.js';

export interface CompanyRow {
  stock_id: string;
  company_name: string;
  short_name: string;
  industry_code: string;
  industry_name: string;
  ind_code: string;
  ind_name: string;
  industry: string;
  paid_capital: number;
  shares_outstanding: number;
  preferred_shares: number;
  private_placement_shares: number;
  par_value: string;
  setup_date: string;
  listed_date: string;
  cpa_firm: string;
  website: string;
  updated_at?: string;
}

export interface MonthlyRevenueRow {
  stock_id: string;
  year: number;
  month: number;
  data_ym: string;
  rev_month: number;
  rev_ytd: number;
  rev_last_year: number;
  rev_month_ly: number;
  rev_yoy_pct: number;
  rev_mom_pct: number;
  company_name: string;
}

export interface IncomeStatementRow {
  stock_id: string;
  year: number;
  quarter: number;
  company_name: string;
  revenue: number;
  net_income: number;
  eps_basic: number;
  operating_profit: number;
  updated_at?: string;
}

export interface AnnualPriceRow {
  stock_id: string;
  year: number;
  year_tw: string;
  price_high: number;
  price_low: number;
  avg_close: number;
  adj_avg_close?: number;
  adj_close_end?: number;
  trade_volume: number;
}

export interface DailyBwibbuRow {
  stock_id: string;
  company_name: string;
  date: string;
  close_price: number | null;
  pe_ratio: number | null;
  dividend_yield: number | null;
  div_yield: number | null;
  pb_ratio: number | null;
  dividend_year: string;
  fiscal_year_quarter: string;
  implied_ttm_eps: number | null;
  updated_at?: string;
}

export interface BalanceSheetRow {
  stock_id: string;
  year: number;
  quarter: number;
  date_str: string;
  total_assets: number | null;
  current_assets: number | null;
  non_current_assets: number | null;
  total_liab: number | null;
  current_liab: number | null;
  non_current_liab: number | null;
  total_equity: number | null;
  stock_capital: number | null;
  retained_earnings: number | null;
  nav_per_share: number | null;
  debt_ratio: number | null;
  updated_at?: string;
}

export interface DividendRow {
  stock_id: string;
  company_name: string;
  dividend_year: string;
  period: string;
  cash_div_earnings: number;
  cash_div_reserve: number;
  cash_div_capital: number;
  cash_div_total: number;
  stock_div_earnings: number;
  net_income: number;
  ex_div_date: string;
  actual_ex_div_date?: string;
  updated_at?: string;
}

export interface CashDividendInfo {
  cash_div: number;
  raw_cash_div: number;
  dividend_year: string;
  period_count: number;
  ex_div_date: string;
  actual_ex_div_date: string;
  is_already_ex_div: boolean;
  dividend_status: 'active' | 'already_ex_div' | 'none';
  dividend_status_label: string;
  bwibbu_implied_div: number | null;
}

export interface MopsReportRow {
  stock_id: string;
  year: number;
  quarter: number;
  revenue: number | null;
  gross_profit: number | null;
  operating_profit: number | null;
  net_income: number | null;
  eps_basic: number | null;
  operating_expenses: number | null;
  selling_expenses?: number | null;
  rd_expenses?: number | null;
  non_op_income_expenses: number | null;
  pretax_income?: number | null;
  total_assets: number | null;
  total_liabilities: number | null;
  total_equity: number | null;
  current_assets: number | null;
  current_liabilities: number | null;
  cash_and_equivalents: number | null;
  inventories: number | null;
  accounts_receivable: number | null;
  accounts_payable: number | null;
  bad_debt_allowance?: number | null;
  bad_debt_is_flow?: number | boolean;
  fixed_assets: number | null;
  share_capital: number | null;
  cfo: number | null;
  cfi: number | null;
  cff: number | null;
  capex: number | null;
  fcf: number | null;
  auditor_opinion: string;
  is_unqualified_opinion: number | boolean;
  is_estimated?: boolean;
  data_source?: 'mops_ixbrl' | 'mops_summary' | 'finmind_statements' | 'synthesized_from_twse';
  updated_at?: string;
}

export const INDUSTRY_CODE_MAP: Record<string, string> = {
  '01': '水泥工業',
  '02': '食品工業',
  '03': '塑膠工業',
  '04': '紡織纖維',
  '05': '電機機械',
  '06': '電器電纜',
  '08': '玻璃陶瓷',
  '09': '造紙工業',
  '10': '鋼鐵工業',
  '11': '橡膠工業',
  '12': '汽車工業',
  '14': '建材營造業',
  '15': '航運業',
  '16': '觀光餐旅業',
  '17': '金融保險業',
  '18': '貿易百貨業',
  '20': '其他業',
  '21': '化學工業',
  '22': '生技醫療業',
  '23': '油電燃氣業',
  '24': '半導體業',
  '25': '電腦及週邊設備業',
  '26': '光電業',
  '27': '通信網路業',
  '28': '電子零組件業',
  '29': '電子通路業',
  '30': '資訊服務業',
  '31': '其他電子業',
  '35': '綠能環保業',
  '36': '數位雲端業',
  '37': '運動休閒業',
  '38': '居家生活業',
  '91': '存託憑證(TDR)',
};

export interface IndustryBenchmark {
  name: string;
  gross_margin: number;
  op_margin: number;
  net_margin: number;
  roe: number;
  cfo_ratio: number;
  avg_market_cap: number;
  avg_ccc: number;
}

export const INDUSTRY_BENCHMARKS: Record<string, IndustryBenchmark> = {
  '01': { name: '水泥工業', gross_margin: 15.2, op_margin: 9.5, net_margin: 8.1, roe: 7.5, cfo_ratio: 92.0, avg_market_cap: 280.0, avg_ccc: 65.0 },
  '02': { name: '食品工業', gross_margin: 22.5, op_margin: 8.2, net_margin: 7.3, roe: 11.2, cfo_ratio: 105.0, avg_market_cap: 350.0, avg_ccc: 48.0 },
  '03': { name: '塑膠工業', gross_margin: 12.8, op_margin: 5.4, net_margin: 4.8, roe: 6.8, cfo_ratio: 88.0, avg_market_cap: 420.0, avg_ccc: 58.0 },
  '04': { name: '紡織纖維', gross_margin: 14.5, op_margin: 4.8, net_margin: 4.1, roe: 5.9, cfo_ratio: 85.0, avg_market_cap: 150.0, avg_ccc: 72.0 },
  '05': { name: '電機機械', gross_margin: 24.1, op_margin: 9.8, net_margin: 8.2, roe: 10.5, cfo_ratio: 95.0, avg_market_cap: 220.0, avg_ccc: 85.0 },
  '06': { name: '電器電纜', gross_margin: 11.2, op_margin: 4.2, net_margin: 3.9, roe: 7.1, cfo_ratio: 80.0, avg_market_cap: 180.0, avg_ccc: 68.0 },
  '08': { name: '玻璃陶瓷', gross_margin: 10.5, op_margin: 3.8, net_margin: 3.2, roe: 4.5, cfo_ratio: 85.0, avg_market_cap: 160.0, avg_ccc: 62.0 },
  '09': { name: '造紙工業', gross_margin: 13.8, op_margin: 4.5, net_margin: 3.8, roe: 5.8, cfo_ratio: 89.0, avg_market_cap: 140.0, avg_ccc: 55.0 },
  '10': { name: '鋼鐵工業', gross_margin: 11.8, op_margin: 5.2, net_margin: 4.3, roe: 6.2, cfo_ratio: 86.0, avg_market_cap: 310.0, avg_ccc: 75.0 },
  '11': { name: '橡膠工業', gross_margin: 16.5, op_margin: 6.8, net_margin: 5.5, roe: 7.8, cfo_ratio: 91.0, avg_market_cap: 250.0, avg_ccc: 60.0 },
  '12': { name: '汽車工業', gross_margin: 15.9, op_margin: 6.1, net_margin: 5.2, roe: 8.5, cfo_ratio: 94.0, avg_market_cap: 290.0, avg_ccc: 42.0 },
  '14': { name: '建材營造業', gross_margin: 26.2, op_margin: 14.5, net_margin: 12.1, roe: 10.2, cfo_ratio: 65.0, avg_market_cap: 220.0, avg_ccc: 180.0 },
  '15': { name: '航運業', gross_margin: 24.5, op_margin: 15.8, net_margin: 14.2, roe: 16.8, cfo_ratio: 120.0, avg_market_cap: 580.0, avg_ccc: 25.0 },
  '16': { name: '觀光餐旅業', gross_margin: 32.1, op_margin: 9.8, net_margin: 8.1, roe: 11.4, cfo_ratio: 110.0, avg_market_cap: 150.0, avg_ccc: 15.0 },
  '17': { name: '金融保險業', gross_margin: 45.0, op_margin: 25.0, net_margin: 21.0, roe: 10.5, cfo_ratio: 85.0, avg_market_cap: 1500.0, avg_ccc: 0.0 },
  '18': { name: '貿易百貨業', gross_margin: 18.5, op_margin: 6.2, net_margin: 5.1, roe: 9.2, cfo_ratio: 102.0, avg_market_cap: 210.0, avg_ccc: 35.0 },
  '20': { name: '其他業', gross_margin: 18.0, op_margin: 7.0, net_margin: 6.0, roe: 8.5, cfo_ratio: 90.0, avg_market_cap: 200.0, avg_ccc: 55.0 },
  '21': { name: '化學工業', gross_margin: 18.6, op_margin: 7.5, net_margin: 6.4, roe: 8.9, cfo_ratio: 90.0, avg_market_cap: 190.0, avg_ccc: 68.0 },
  '22': { name: '生技醫療業', gross_margin: 41.5, op_margin: 14.2, net_margin: 12.5, roe: 9.8, cfo_ratio: 78.0, avg_market_cap: 210.0, avg_ccc: 110.0 },
  '23': { name: '油電燃氣業', gross_margin: 12.5, op_margin: 5.5, net_margin: 4.5, roe: 7.2, cfo_ratio: 95.0, avg_market_cap: 300.0, avg_ccc: 38.0 },
  '24': { name: '半導體業', gross_margin: 38.5, op_margin: 21.4, net_margin: 18.9, roe: 17.5, cfo_ratio: 115.0, avg_market_cap: 1200.0, avg_ccc: 60.0 },
  '25': { name: '電腦及週邊設備業', gross_margin: 16.2, op_margin: 6.5, net_margin: 5.8, roe: 13.2, cfo_ratio: 108.0, avg_market_cap: 480.0, avg_ccc: 52.0 },
  '26': { name: '光電業', gross_margin: 15.8, op_margin: 5.8, net_margin: 4.9, roe: 8.1, cfo_ratio: 92.0, avg_market_cap: 260.0, avg_ccc: 58.0 },
  '27': { name: '通信網路業', gross_margin: 22.8, op_margin: 11.2, net_margin: 9.8, roe: 11.8, cfo_ratio: 102.0, avg_market_cap: 510.0, avg_ccc: 45.0 },
  '28': { name: '電子零組件業', gross_margin: 23.5, op_margin: 10.1, net_margin: 8.6, roe: 12.6, cfo_ratio: 98.0, avg_market_cap: 340.0, avg_ccc: 65.0 },
  '29': { name: '電子通路業', gross_margin: 6.5, op_margin: 2.8, net_margin: 2.2, roe: 11.5, cfo_ratio: 82.0, avg_market_cap: 180.0, avg_ccc: 48.0 },
  '30': { name: '資訊服務業', gross_margin: 25.4, op_margin: 9.1, net_margin: 7.9, roe: 12.8, cfo_ratio: 105.0, avg_market_cap: 160.0, avg_ccc: 40.0 },
  '31': { name: '其他電子業', gross_margin: 20.1, op_margin: 8.4, net_margin: 7.1, roe: 10.9, cfo_ratio: 95.0, avg_market_cap: 240.0, avg_ccc: 58.0 },
  '35': { name: '綠能環保業', gross_margin: 25.0, op_margin: 10.0, net_margin: 8.5, roe: 11.0, cfo_ratio: 100.0, avg_market_cap: 220.0, avg_ccc: 70.0 },
  '36': { name: '數位雲端業', gross_margin: 30.0, op_margin: 12.0, net_margin: 10.0, roe: 13.5, cfo_ratio: 105.0, avg_market_cap: 200.0, avg_ccc: 30.0 },
  '37': { name: '運動休閒業', gross_margin: 28.0, op_margin: 9.0, net_margin: 7.5, roe: 10.5, cfo_ratio: 95.0, avg_market_cap: 180.0, avg_ccc: 65.0 },
  '38': { name: '居家生活業', gross_margin: 22.0, op_margin: 7.5, net_margin: 6.2, roe: 9.5, cfo_ratio: 90.0, avg_market_cap: 170.0, avg_ccc: 60.0 },
  '91': { name: '存託憑證(TDR)', gross_margin: 15.0, op_margin: 5.0, net_margin: 4.0, roe: 6.0, cfo_ratio: 80.0, avg_market_cap: 100.0, avg_ccc: 60.0 },
};

export const DEFAULT_BENCHMARK: IndustryBenchmark = {
  name: '全市場平均',
  gross_margin: 20.0,
  op_margin: 8.5,
  net_margin: 7.0,
  roe: 10.0,
  cfo_ratio: 95.0,
  avg_market_cap: 300.0,
  avg_ccc: 55.0,
};

const EXCLUDED_INDUSTRY_KEYWORDS = [
  '金融', '保險', '金控', '銀行', '證券', '期貨',
  '建材營造', '建材營造業', '營建', '營造', '不動產',
];
const EXCLUDED_INDUSTRY_CODES = ['14', '17', 'M', 'K', 'N', 'H'];

export function isExcludedIndustry(indInput: unknown): boolean {
  if (indInput === null || indInput === undefined) return false;
  const indStr = String(indInput).trim();
  if (!indStr) return false;

  if (/^\d+$/.test(indStr)) {
    const code = indStr.padStart(2, '0');
    if (EXCLUDED_INDUSTRY_CODES.includes(code)) return true;
  }
  if (EXCLUDED_INDUSTRY_CODES.includes(indStr)) return true;
  return EXCLUDED_INDUSTRY_KEYWORDS.some((kw) => indStr.includes(kw));
}

export function thousandsToBillion(valThousands: number | null | undefined, dp = 2): number {
  const n = Number(valThousands ?? 0);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** dp;
  return Math.round((n / 1e5) * f) / f;
}

export function safeNumeric(value: unknown, defaultVal: number = NaN): number {
  if (value === null || value === undefined) return defaultVal;
  const s = String(value).replace(/,/g, '').trim();
  if (s === '' || s === '-' || s === 'N/A' || s === '--' || s === '－' || s === 'null' || s === 'None') {
    return defaultVal;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : defaultVal;
}

export function toWesternYear(twYear: unknown): number {
  if (twYear === null || twYear === undefined) return 2026;
  const y = parseInt(String(twYear), 10);
  if (Number.isNaN(y)) return 2026;
  return y > 1900 ? y : y + 1911;
}

export function getLatestRevenueMonth(): number {
  const today = new Date();
  const month = today.getMonth() + 1;
  const day = today.getDate();
  let m = day >= 10 ? month - 1 : month - 2;
  if (m <= 0) m += 12;
  return m;
}

export function resolveRootPath(...segments: string[]): string {
  const cwdPath = path.join(process.cwd(), ...segments);
  if (fs.existsSync(cwdPath)) return cwdPath;
  const parentPath = path.resolve(import.meta.dirname ?? process.cwd(), '..', ...segments);
  if (fs.existsSync(parentPath)) return parentPath;
  return cwdPath;
}

export function cleanJsonData(obj: unknown): unknown {
  if (obj === null || obj === undefined) return null;
  if (typeof obj === 'boolean') return obj;
  if (typeof obj === 'number') {
    if (!Number.isFinite(obj) || Number.isNaN(obj)) return null;
    return Math.round(obj * 10000) / 10000;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => cleanJsonData(item));
  }
  if (typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      out[k] = cleanJsonData(v);
    }
    return out;
  }
  return obj;
}

class MemoryStore {
  public readonly db = new MarketDatabase('twstock.sqlite');
  companies = new Map<string, CompanyRow>();
  monthlyRevenues = new Map<string, MonthlyRevenueRow[]>();
  incomeStatements = new Map<string, IncomeStatementRow[]>();
  annualPrices = new Map<string, AnnualPriceRow[]>();
  dailyBwibbu = new Map<string, DailyBwibbuRow>();
  balanceSheets = new Map<string, BalanceSheetRow[]>();
  dividends = new Map<string, DividendRow[]>();
  mopsReports = new Map<string, MopsReportRow[]>();
  shareholding = new Map<string, Record<string, unknown>>();
  lastSyncTime = '從未同步';
  lastFullSyncTime = '從未同步';
  lastSyncMode: 'light' | 'full' | null = null;
  lastQuoteDate = '';
  isSyncing = false;
  lastSyncError: string | null = null;
  dataFileSizeMb = 0;
  benchmarkVersion = 1;
  dataVersion = 1;

  constructor() {
    this.hydrateFromDatabase();
  }

  bumpBenchmarkVersion(): void {
    this.benchmarkVersion += 1;
    this.dataVersion += 1;
    try {
      this.db.setMeta('scan_data_version', String(this.dataVersion));
    } catch (err) {
      console.error('[Store] Failed to persist scan_data_version:', err);
    }
  }

  private hydrateFromDatabase(): void {
    try {
      const raw = this.db.loadAll();
      this.dataFileSizeMb = this.db.getDbFileSizeMb();

      for (const r of raw.companies) {
        const sid = String(r.stock_id ?? '').trim();
        if (!sid) continue;
        const indCode = String(r.industry_code ?? '').trim().padStart(2, '0');
        let indName = String(r.industry_name ?? '').trim();
        if (!indName || indName.startsWith('產業')) {
          indName = INDUSTRY_CODE_MAP[indCode] ?? (indName || `產業${indCode}`);
        }
        this.companies.set(sid, {
          stock_id: sid,
          company_name: String(r.company_name ?? ''),
          short_name: String(r.short_name || r.company_name || ''),
          industry_code: indCode,
          industry_name: indName,
          ind_code: indCode,
          ind_name: indName,
          industry: indCode,
          paid_capital: Number(r.paid_capital ?? 0),
          shares_outstanding: Number(r.shares_outstanding ?? 0),
          preferred_shares: Number(r.preferred_shares ?? 0),
          private_placement_shares: Number(r.private_placement_shares ?? 0),
          par_value: String(r.par_value ?? ''),
          setup_date: String(r.setup_date ?? ''),
          listed_date: String(r.listed_date ?? ''),
          cpa_firm: String(r.cpa_firm ?? ''),
          website: String(r.website ?? ''),
          updated_at: r.updated_at,
        });
      }

      for (const r of raw.monthly_revenues) {
        const sid = String(r.stock_id ?? '').trim();
        if (!sid) continue;
        const list = this.monthlyRevenues.get(sid) ?? [];
        list.push({
          stock_id: sid,
          year: Number(r.year),
          month: Number(r.month),
          data_ym: String(r.data_ym ?? ''),
          rev_month: Number(r.rev_month ?? 0),
          rev_ytd: Number(r.rev_ytd ?? 0),
          rev_last_year: Number(r.rev_last_year ?? 0),
          rev_month_ly: Number(r.rev_last_year ?? 0),
          rev_yoy_pct: Number(r.rev_yoy_pct ?? 0),
          rev_mom_pct: Number(r.rev_mom_pct ?? 0),
          company_name: String(r.company_name ?? ''),
        });
        this.monthlyRevenues.set(sid, list);
      }
      for (const list of this.monthlyRevenues.values()) {
        list.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.month - a.month));
      }

      for (const r of raw.income_statements) {
        const sid = String(r.stock_id ?? '').trim();
        if (!sid) continue;
        const list = this.incomeStatements.get(sid) ?? [];
        list.push({
          stock_id: sid,
          year: Number(r.year),
          quarter: Number(r.quarter),
          company_name: String(r.company_name ?? ''),
          revenue: Number(r.revenue ?? 0),
          net_income: Number(r.net_income ?? 0),
          eps_basic: Number(r.eps_basic ?? 0),
          operating_profit: Number(r.operating_profit ?? 0),
          updated_at: r.updated_at,
        });
        this.incomeStatements.set(sid, list);
      }
      for (const list of this.incomeStatements.values()) {
        list.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
      }

      for (const r of raw.annual_prices) {
        const sid = String(r.stock_id ?? '').trim();
        if (!sid) continue;
        const list = this.annualPrices.get(sid) ?? [];
        const adjAvg = Number(r.adj_avg_close ?? 0);
        const adjEnd = Number(r.adj_close_end ?? 0);
        list.push({
          stock_id: sid,
          year: Number(r.year),
          year_tw: String(r.year_tw ?? ''),
          price_high: Number(r.price_high ?? 0),
          price_low: Number(r.price_low ?? 0),
          avg_close: Number(r.avg_close ?? 0),
          adj_avg_close: Number.isFinite(adjAvg) && adjAvg > 0 ? adjAvg : undefined,
          adj_close_end: Number.isFinite(adjEnd) && adjEnd > 0 ? adjEnd : undefined,
          trade_volume: Number(r.trade_volume ?? 0),
        });
        this.annualPrices.set(sid, list);
      }
      for (const list of this.annualPrices.values()) {
        list.sort((a, b) => b.year - a.year);
      }

      for (const r of raw.daily_bwibbu) {
        const sid = String(r.stock_id ?? '').trim();
        if (!sid) continue;
        const divYield = r.dividend_yield !== null && r.dividend_yield !== undefined ? Number(r.dividend_yield) : null;
        this.dailyBwibbu.set(sid, {
          stock_id: sid,
          company_name: String(r.company_name ?? ''),
          date: String(r.date ?? ''),
          close_price: r.close_price !== null && r.close_price !== undefined ? Number(r.close_price) : null,
          pe_ratio: r.pe_ratio !== null && r.pe_ratio !== undefined ? Number(r.pe_ratio) : null,
          dividend_yield: divYield,
          div_yield: divYield,
          pb_ratio: r.pb_ratio !== null && r.pb_ratio !== undefined ? Number(r.pb_ratio) : null,
          dividend_year: String(r.dividend_year ?? ''),
          fiscal_year_quarter: String(r.fiscal_year_quarter ?? ''),
          implied_ttm_eps: r.implied_ttm_eps !== null && r.implied_ttm_eps !== undefined ? Number(r.implied_ttm_eps) : null,
          updated_at: r.updated_at,
        });
      }

      for (const r of raw.balance_sheets) {
        const sid = String(r.stock_id ?? '').trim();
        if (!sid) continue;
        const list = this.balanceSheets.get(sid) ?? [];
        list.push(r as BalanceSheetRow);
        this.balanceSheets.set(sid, list);
      }
      for (const list of this.balanceSheets.values()) {
        list.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
      }

      for (const r of raw.dividends) {
        const sid = String(r.stock_id ?? '').trim();
        if (!sid) continue;
        const list = this.dividends.get(sid) ?? [];
        list.push({
          stock_id: sid,
          company_name: String(r.company_name ?? ''),
          dividend_year: String(r.dividend_year ?? ''),
          period: String(r.period ?? ''),
          cash_div_earnings: Number(r.cash_div_earnings ?? 0),
          cash_div_reserve: Number(r.cash_div_reserve ?? 0),
          cash_div_capital: Number(r.cash_div_capital ?? 0),
          cash_div_total: Number(r.cash_div_total ?? 0),
          stock_div_earnings: Number(r.stock_div_earnings ?? 0),
          net_income: Number(r.net_income ?? 0),
          ex_div_date: String(r.ex_div_date ?? ''),
          updated_at: r.updated_at,
        });
        this.dividends.set(sid, list);
      }
      for (const list of this.dividends.values()) {
        list.sort(compareDividendRowsDesc);
      }

      for (const r of raw.mops_financial_reports) {
        const sid = String(r.stock_id ?? '').trim();
        if (!sid) continue;
        const list = this.mopsReports.get(sid) ?? [];
        list.push({
          ...(r as MopsReportRow),
          is_estimated: Boolean(r.is_estimated ?? false),
          data_source: r.data_source || 'mops_ixbrl',
        });
        this.mopsReports.set(sid, list);
      }
      for (const list of this.mopsReports.values()) {
        list.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
      }

      for (const r of raw.twsthr_shareholding) {
        const sid = String(r.stock_id ?? '').trim();
        if (!sid || !r.data_json) continue;
        try {
          this.shareholding.set(sid, JSON.parse(r.data_json));
        } catch {
          // ignore malformed cached entry
        }
      }

      let latestSyncMeta = '';
      let fullSyncMeta = '';
      for (const r of raw.sync_metadata) {
        if (r.key === 'last_sync' && r.value) {
          latestSyncMeta = String(r.value);
        } else if (r.key === 'last_full_sync' && r.value) {
          fullSyncMeta = String(r.value);
        } else if (r.key === 'last_sync_mode' && (r.value === 'light' || r.value === 'full')) {
          this.lastSyncMode = r.value;
        } else if (r.key === 'scan_data_version' && r.value) {
          const v = Number(r.value);
          if (Number.isFinite(v) && v >= 1) this.dataVersion = v;
        }
      }
      if (fullSyncMeta) this.lastFullSyncTime = fullSyncMeta;
      if (latestSyncMeta) this.lastSyncTime = latestSyncMeta;
      else if (fullSyncMeta) this.lastSyncTime = fullSyncMeta;

      this.refreshLastQuoteDate();

      console.log(
        `[Store] Hydrated ${this.companies.size} companies, ${this.dailyBwibbu.size} quotes (${this.lastQuoteDate || 'unknown'}), ${this.mopsReports.size} MOPS stocks from SQLite (${this.dataFileSizeMb} MB)`
      );
    } catch (err) {
      console.error('[Store] Failed to hydrate from SQLite:', err);
    }
  }

  refreshLastQuoteDate(): string {
    let maxDate = '';
    for (const row of this.dailyBwibbu.values()) {
      const d = normalizeDateDigits(row.date);
      if (d && d > maxDate) maxDate = d;
    }
    this.lastQuoteDate = maxDate;
    return maxDate;
  }

  getDbStatus(): Record<string, unknown> {
    const countMapValues = <T>(m: Map<string, T[]>) => {
      let total = 0;
      for (const arr of m.values()) total += arr.length;
      return total;
    };
    this.dataFileSizeMb = this.db.getDbFileSizeMb();
    const status: Record<string, unknown> = {
      db_path: `data/${path.basename(this.db.dbPath)} (node:sqlite WAL)`,
      persistence_mode: 'sqlite_wal',
      db_exists: true,
      db_size_mb: this.dataFileSizeMb,
      companies_count: this.companies.size,
      monthly_revenues_count: countMapValues(this.monthlyRevenues),
      income_statements_count: countMapValues(this.incomeStatements),
      annual_prices_count: countMapValues(this.annualPrices),
      daily_bwibbu_count: this.dailyBwibbu.size,
      dividends_count: countMapValues(this.dividends),
      balance_sheets_count: countMapValues(this.balanceSheets),
      mops_reports_count: countMapValues(this.mopsReports),
      mops_stocks_count: this.mopsReports.size,
      shareholding_count: this.shareholding.size,
      fifo_limits: {
        monthly_revenues: 36,
        income_statements: 28,
        annual_prices: 12,
        dividends: 16,
        balance_sheets: 28,
        twsthr_shareholding: 12,
        mops_financial_reports: 28,
      },
      last_sync_time: this.lastSyncTime,
      last_full_sync_time: this.lastFullSyncTime,
      last_sync_mode: this.lastSyncMode,
      last_quote_date: this.lastQuoteDate || this.refreshLastQuoteDate(),
      is_syncing: this.isSyncing,
      data_version: this.dataVersion,
      text_snapshot: this.db.getTextSnapshotInfo(),
      http_client_stats: getHttpClientStats(),
    };
    if (this.lastSyncError) {
      status.last_sync_error = this.lastSyncError;
    }
    return status;
  }
}

export const store = new MemoryStore();

export function getCompanyList(includeExcluded = false): CompanyRow[] {
  const all = Array.from(store.companies.values());
  if (includeExcluded) return all;
  return all.filter(
    (c) =>
      !isExcludedIndustry(c.ind_name) &&
      !isExcludedIndustry(c.ind_code) &&
      !isExcludedIndustry(c.industry)
  );
}

export function getMonthlyRevenue(stockId: string): MonthlyRevenueRow[] {
  return store.monthlyRevenues.get(stockId.trim()) ?? [];
}

export interface NormalizedMopsQuarter extends MopsReportRow {
  standalone_revenue: number;
  standalone_gross_profit: number;
  standalone_operating_profit: number;
  standalone_net_income: number;
  standalone_eps: number;
  standalone_operating_expenses: number;
  standalone_selling_expenses: number | null;
  standalone_rd_expenses: number | null;
  standalone_non_op: number;
  standalone_pretax_income: number | null;
  standalone_bad_debt: number | null;
  standalone_cfo: number;
  standalone_cfi: number;
  standalone_cff: number;
  standalone_capex: number;
  standalone_fcf: number;
  is_q4_decumulated: boolean;
  is_full_year_q4: boolean;
  is_cf_decumulated: boolean;
}

/**
 * MOPS t164sb01 reports:
 * - Q1/Q2/Q3 Income Statement: standalone single quarter (Q2/Q3 prefer From0401To0630 / From0701To0930)
 * - Q4 Income Statement: full-year YTD cumulative (FromYYYY0101ToYYYY1231)
 * - Q1~Q4 Cash Flow: YTD cumulative (FromYYYY0101ToQuarterEnd)
 * This normalizer converts Q4 IS (when Q1..Q3 exist) and Q2..Q4 CF into true single-quarter figures.
 */
export function getNormalizedMopsQuarters(stockId: string): NormalizedMopsQuarter[] {
  const sid = stockId.trim();
  const raw = [...(store.mopsReports.get(sid) ?? [])].filter((r) => !r.is_estimated);
  if (!raw.length) return [];

  raw.sort((a, b) => (a.year !== b.year ? a.year - b.year : a.quarter - b.quarter));
  const byYear = new Map<number, Map<number, MopsReportRow>>();
  for (const r of raw) {
    const ym = byYear.get(r.year) ?? new Map<number, MopsReportRow>();
    ym.set(r.quarter, r);
    byYear.set(r.year, ym);
  }

  return raw.map((r) => {
    const ym = byYear.get(r.year)!;
    const revRaw = Number(r.revenue ?? 0);
    const gpRaw = Number(r.gross_profit ?? 0);
    const opRaw = Number(r.operating_profit ?? 0);
    const niRaw = Number(r.net_income ?? 0);
    const epsRaw = Number(r.eps_basic ?? 0);
    const opexRaw =
      r.operating_expenses !== null && r.operating_expenses !== undefined
        ? Number(r.operating_expenses)
        : gpRaw - opRaw;
    const sellRaw = r.selling_expenses !== null && r.selling_expenses !== undefined ? Number(r.selling_expenses) : null;
    const rdRaw = r.rd_expenses !== null && r.rd_expenses !== undefined ? Number(r.rd_expenses) : null;
    const nonOpRaw =
      r.non_op_income_expenses !== null && r.non_op_income_expenses !== undefined
        ? Number(r.non_op_income_expenses)
        : r.pretax_income !== null && r.pretax_income !== undefined
        ? Number(r.pretax_income) - opRaw
        : 0;
    const pretaxRaw =
      r.pretax_income !== null && r.pretax_income !== undefined
        ? Number(r.pretax_income)
        : r.operating_profit !== null && r.non_op_income_expenses !== null
        ? opRaw + Number(r.non_op_income_expenses)
        : null;

    let standaloneRev = revRaw;
    let standaloneGp = gpRaw;
    let standaloneOp = opRaw;
    let standaloneNi = niRaw;
    let standaloneEps = epsRaw;
    let standaloneOpex = opexRaw;
    let standaloneSell = sellRaw;
    let standaloneRd = rdRaw;
    let standaloneNonOp = nonOpRaw;
    let standalonePretax = pretaxRaw;
    let isQ4Decumulated = false;
    let isFullYearQ4 = false;

    const isFinMindSingleQ = r.data_source === 'finmind_statements';

    if (r.quarter === 4 && !isFinMindSingleQ) {
      const q1 = ym.get(1);
      const q2 = ym.get(2);
      const q3 = ym.get(3);
      if (q1 && q2 && q3) {
        const sumRev = Number(q1.revenue ?? 0) + Number(q2.revenue ?? 0) + Number(q3.revenue ?? 0);
        if (revRaw >= sumRev * 0.9) {
          standaloneRev = revRaw - sumRev;
          standaloneGp = gpRaw - (Number(q1.gross_profit ?? 0) + Number(q2.gross_profit ?? 0) + Number(q3.gross_profit ?? 0));
          standaloneOp = opRaw - (Number(q1.operating_profit ?? 0) + Number(q2.operating_profit ?? 0) + Number(q3.operating_profit ?? 0));
          standaloneNi = niRaw - (Number(q1.net_income ?? 0) + Number(q2.net_income ?? 0) + Number(q3.net_income ?? 0));
          standaloneEps =
            Math.round((epsRaw - (Number(q1.eps_basic ?? 0) + Number(q2.eps_basic ?? 0) + Number(q3.eps_basic ?? 0))) * 100) / 100;

          const qOpex = (x: MopsReportRow) =>
            x.operating_expenses !== null && x.operating_expenses !== undefined
              ? Number(x.operating_expenses)
              : Number(x.gross_profit ?? 0) - Number(x.operating_profit ?? 0);
          standaloneOpex = opexRaw - (qOpex(q1) + qOpex(q2) + qOpex(q3));

          if (
            sellRaw !== null &&
            q1.selling_expenses != null &&
            q2.selling_expenses != null &&
            q3.selling_expenses != null
          ) {
            standaloneSell =
              sellRaw - (Number(q1.selling_expenses) + Number(q2.selling_expenses) + Number(q3.selling_expenses));
          }
          if (rdRaw !== null && q1.rd_expenses != null && q2.rd_expenses != null && q3.rd_expenses != null) {
            standaloneRd = rdRaw - (Number(q1.rd_expenses) + Number(q2.rd_expenses) + Number(q3.rd_expenses));
          }

          const qNonOp = (x: MopsReportRow) =>
            x.non_op_income_expenses !== null && x.non_op_income_expenses !== undefined
              ? Number(x.non_op_income_expenses)
              : x.pretax_income !== null && x.pretax_income !== undefined
              ? Number(x.pretax_income) - Number(x.operating_profit ?? 0)
              : 0;
          standaloneNonOp = nonOpRaw - (qNonOp(q1) + qNonOp(q2) + qNonOp(q3));

          if (
            pretaxRaw !== null &&
            q1.pretax_income != null &&
            q2.pretax_income != null &&
            q3.pretax_income != null
          ) {
            standalonePretax = pretaxRaw - (Number(q1.pretax_income) + Number(q2.pretax_income) + Number(q3.pretax_income));
          } else {
            standalonePretax = standaloneOp + standaloneNonOp;
          }

          isQ4Decumulated = true;
        }
      } else {
        // Without Q1..Q3 in MOPS, check whether revenue looks like 12-month full-year cumulative
        const twseQ4 = store.incomeStatements.get(sid)?.find((x) => x.year === r.year && x.quarter === 4);
        if (twseQ4 && twseQ4.revenue > 0 && twseQ4.revenue < revRaw * 0.55) {
          standaloneRev = twseQ4.revenue;
          standaloneOp = twseQ4.operating_profit;
          standaloneNi = twseQ4.net_income;
          standaloneEps = twseQ4.eps_basic;
          const marginRatio = revRaw > 0 ? gpRaw / revRaw : 0.25;
          standaloneGp = Math.round(standaloneRev * marginRatio);
          const ratio = revRaw > 0 ? standaloneRev / revRaw : 0.25;
          standaloneOpex = Math.round(opexRaw * ratio);
          if (sellRaw !== null) standaloneSell = Math.round(sellRaw * ratio);
          if (rdRaw !== null) standaloneRd = Math.round(rdRaw * ratio);
          standaloneNonOp = Math.round(nonOpRaw * ratio);
          standalonePretax = pretaxRaw !== null ? Math.round(pretaxRaw * ratio) : standaloneOp + standaloneNonOp;
          isQ4Decumulated = true;
        } else {
          // Pro-rata per quarter for trend display while preserving isFullYearQ4 flag for EPS annual sum
          isFullYearQ4 = true;
          standaloneRev = revRaw / 4;
          standaloneGp = gpRaw / 4;
          standaloneOp = opRaw / 4;
          standaloneNi = niRaw / 4;
          standaloneEps = Math.round((epsRaw / 4) * 100) / 100;
          standaloneOpex = opexRaw / 4;
          if (sellRaw !== null) standaloneSell = sellRaw / 4;
          if (rdRaw !== null) standaloneRd = rdRaw / 4;
          standaloneNonOp = nonOpRaw / 4;
          if (pretaxRaw !== null) standalonePretax = pretaxRaw / 4;
        }
      }
    }

    let standaloneBadDebt: number | null =
      r.bad_debt_allowance !== null && r.bad_debt_allowance !== undefined ? Number(r.bad_debt_allowance) : null;
    const badDebtFlowMode = Number(r.bad_debt_is_flow ?? 0);
    if (standaloneBadDebt !== null && badDebtFlowMode === 2 && !isFinMindSingleQ && r.quarter > 1) {
      const prev = ym.get(r.quarter - 1);
      if (prev && prev.bad_debt_allowance !== null && prev.bad_debt_allowance !== undefined && Number(prev.bad_debt_is_flow ?? 0) === 2) {
        standaloneBadDebt = standaloneBadDebt - Number(prev.bad_debt_allowance);
      } else {
        standaloneBadDebt = standaloneBadDebt / r.quarter;
      }
    } else if (standaloneBadDebt !== null && badDebtFlowMode === 1 && !isFinMindSingleQ && r.quarter === 4) {
      const q1 = ym.get(1);
      const q2 = ym.get(2);
      const q3 = ym.get(3);
      if (q1?.bad_debt_allowance != null && q2?.bad_debt_allowance != null && q3?.bad_debt_allowance != null) {
        standaloneBadDebt =
          standaloneBadDebt - (Number(q1.bad_debt_allowance) + Number(q2.bad_debt_allowance) + Number(q3.bad_debt_allowance));
      } else if (isFullYearQ4) {
        standaloneBadDebt = standaloneBadDebt / 4;
      }
    }

    const cfoYtd = r.cfo !== null && r.cfo !== undefined ? Number(r.cfo) : null;
    const cfiYtd = r.cfi !== null && r.cfi !== undefined ? Number(r.cfi) : null;
    const cffYtd = r.cff !== null && r.cff !== undefined ? Number(r.cff) : null;
    const capexYtd = r.capex !== null && r.capex !== undefined ? Number(r.capex) : null;

    let standaloneCfo = cfoYtd ?? (standaloneNi > 0 ? standaloneNi * 1.1 : 0);
    let standaloneCfi = cfiYtd ?? -standaloneRev * 0.15;
    let standaloneCff = cffYtd ?? 0;
    let standaloneCapex = capexYtd ?? standaloneRev * 0.12;
    let isCfDecumulated = r.quarter === 1 || isFinMindSingleQ;

    if (!isFinMindSingleQ && r.quarter > 1 && cfoYtd !== null) {
      const prev = ym.get(r.quarter - 1);
      if (prev && prev.cfo !== null && prev.cfo !== undefined) {
        standaloneCfo = cfoYtd - Number(prev.cfo);
        standaloneCfi = cfiYtd !== null && prev.cfi !== null && prev.cfi !== undefined ? cfiYtd - Number(prev.cfi) : standaloneCfi / r.quarter;
        standaloneCff = cffYtd !== null && prev.cff !== null && prev.cff !== undefined ? cffYtd - Number(prev.cff) : standaloneCff / r.quarter;
        standaloneCapex =
          capexYtd !== null && prev.capex !== null && prev.capex !== undefined
            ? Math.max(0, capexYtd - Number(prev.capex))
            : Math.max(0, standaloneCapex / r.quarter);
        isCfDecumulated = true;
      } else {
        standaloneCfo = cfoYtd / r.quarter;
        standaloneCfi = (cfiYtd ?? 0) / r.quarter;
        standaloneCff = (cffYtd ?? 0) / r.quarter;
        standaloneCapex = (capexYtd ?? 0) / r.quarter;
      }
    }
    const standaloneFcf = standaloneCfo - standaloneCapex;

    return {
      ...r,
      standalone_revenue: standaloneRev,
      standalone_gross_profit: standaloneGp,
      standalone_operating_profit: standaloneOp,
      standalone_net_income: standaloneNi,
      standalone_eps: standaloneEps,
      standalone_operating_expenses: standaloneOpex,
      standalone_selling_expenses: standaloneSell,
      standalone_rd_expenses: standaloneRd,
      standalone_non_op: standaloneNonOp,
      standalone_pretax_income: standalonePretax,
      standalone_bad_debt: standaloneBadDebt,
      standalone_cfo: standaloneCfo,
      standalone_cfi: standaloneCfi,
      standalone_cff: standaloneCff,
      standalone_capex: standaloneCapex,
      standalone_fcf: standaloneFcf,
      is_q4_decumulated: isQ4Decumulated,
      is_full_year_q4: isFullYearQ4,
      is_cf_decumulated: isCfDecumulated,
    };
  });
}

function sanitizeIncomeStatementRows(sid: string, rows: IncomeStatementRow[]): IncomeStatementRow[] {
  const shares = store.companies.get(sid)?.shares_outstanding ?? 0;
  return rows.map((r) => {
    let eps = Number(r.eps_basic ?? 0);
    // Repair physically contradictory sign when TWSE YTD de-cumulation left negative EPS on positive net_income
    if (r.net_income > 0 && eps < 0 && shares > 0) {
      eps = Math.round(((r.net_income * 1000) / shares) * 100) / 100;
    }
    return { ...r, eps_basic: eps };
  });
}

export function getIncomeStatement(stockId: string): IncomeStatementRow[] {
  const sid = stockId.trim();
  const normalizedMops = getNormalizedMopsQuarters(sid);
  if (normalizedMops.length > 0) {
    const desc = [...normalizedMops].sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
    return desc.slice(0, 24).map((r) => ({
      stock_id: r.stock_id,
      year: r.year,
      quarter: r.quarter,
      company_name: store.companies.get(sid)?.short_name ?? '',
      revenue: r.standalone_revenue,
      net_income: r.standalone_net_income,
      eps_basic: r.standalone_eps,
      operating_profit: r.standalone_operating_profit,
    }));
  }
  return sanitizeIncomeStatementRows(sid, store.incomeStatements.get(sid) ?? []);
}

export function getEpsData(stockId: string): { stock_id: string; year: number; quarter: number; eps_basic: number; year_western: number; is_full_year?: boolean }[] {
  const sid = stockId.trim();
  const normalizedMops = getNormalizedMopsQuarters(sid);
  if (normalizedMops.length > 0) {
    // If any year has an un-decumulated full-year Q4 row (no Q1..Q3), keep full-year eps_basic once for that year
    const fullYearQ4Years = new Set(normalizedMops.filter((r) => r.is_full_year_q4).map((r) => r.year));
    const desc = [...normalizedMops].sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
    const out: { stock_id: string; year: number; quarter: number; eps_basic: number; year_western: number; is_full_year?: boolean }[] = [];
    for (const r of desc.slice(0, 24)) {
      if (fullYearQ4Years.has(r.year)) {
        if (r.is_full_year_q4) {
          out.push({
            stock_id: r.stock_id,
            year: r.year,
            quarter: r.quarter,
            eps_basic: Number(r.eps_basic ?? 0),
            year_western: toWesternYear(r.year),
            is_full_year: true,
          });
        }
      } else {
        out.push({
          stock_id: r.stock_id,
          year: r.year,
          quarter: r.quarter,
          eps_basic: r.standalone_eps,
          year_western: toWesternYear(r.year),
        });
      }
    }
    return out;
  }

  const inc = getIncomeStatement(sid);
  return inc.map((r) => ({
    stock_id: r.stock_id,
    year: r.year,
    quarter: r.quarter,
    eps_basic: r.eps_basic,
    year_western: toWesternYear(r.year),
  }));
}

export type SpecBenchmarkMetricKey =
  | 'gross_margin'
  | 'op_expense_ratio'
  | 'rd_ratio'
  | 'rd_ratio_delta'
  | 'op_conversion_rate'
  | 'non_op_ratio'
  | 'inventory_revenue_ratio'
  | 'dpo'
  | 'dio'
  | 'dso'
  | 'operating_cycle'
  | 'ccc'
  | 'ap_turnover'
  | 'inv_turnover'
  | 'ar_turnover'
  | 'dol'
  | 'dfl'
  | 'dtl'
  | 'net_margin'
  | 'asset_turnover'
  | 'equity_multiplier'
  | 'roe';

export interface SpecBenchmarkStat {
  median: number;
  mean: number;
  samples: number;
  source: 'market' | 'fallback';
}

export interface DynamicBenchmarkResult extends IndustryBenchmark {
  industry_code: string;
  peer_count: number;
  market_cap_samples: number;
  margin_samples: number;
  roe_samples: number;
  cfo_samples: number;
  ccc_samples: number;
  pb_samples: number;
  mean_net_margin: number;
  mean_roe: number;
  mean_cfo_ratio: number;
  mean_market_cap: number;
  mean_ccc: number;
  avg_pb: number;
  avg_pe: number;
  avg_div_yield: number;
  benchmark_source: 'dynamic_market' | 'hybrid_market' | 'static_fallback';
  peer_samples: {
    net_margin: PeerSample[];
    roe: PeerSample[];
    cfo_ratio: PeerSample[];
    market_cap: PeerSample[];
    ccc: PeerSample[];
    gross_margin: PeerSample[];
    op_expense_ratio: PeerSample[];
    rd_ratio: PeerSample[];
    op_conversion_rate: PeerSample[];
    dso: PeerSample[];
    dol: PeerSample[];
    dfl: PeerSample[];
    dtl: PeerSample[];
    inventory_revenue_ratio: PeerSample[];
    ap_turnover: PeerSample[];
    inv_turnover: PeerSample[];
    ar_turnover: PeerSample[];
    rd_ratio_delta: PeerSample[];
    non_op_ratio: PeerSample[];
  };
  spec_metrics: Record<SpecBenchmarkMetricKey, SpecBenchmarkStat>;
}

function medianValue(nums: number[]): number | null {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function meanValue(nums: number[]): number | null {
  if (!nums.length) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export function getDynamicIndustryBenchmark(industryCodeInput: string): DynamicBenchmarkResult {
  const code = String(industryCodeInput || '').trim().padStart(2, '0');

  const staticBench = INDUSTRY_BENCHMARKS[code] ?? DEFAULT_BENCHMARK;
  const peers = Array.from(store.companies.values()).filter(
    (c) => String(c.industry_code || c.ind_code || '').trim().padStart(2, '0') === code
  );

  const netMarginSamples: PeerSample[] = [];
  const roeSamples: PeerSample[] = [];
  const cfoSamples: PeerSample[] = [];
  const marketCapSamples: PeerSample[] = [];
  const cccSamples: PeerSample[] = [];
  const grossMarginSamples: PeerSample[] = [];
  const opExpenseRatioSamples: PeerSample[] = [];
  const rdRatioSamples: PeerSample[] = [];
  const opConvRateSamples: PeerSample[] = [];
  const dsoSamples: PeerSample[] = [];
  const dolSamples: PeerSample[] = [];
  const dflSamples: PeerSample[] = [];
  const dtlSamples: PeerSample[] = [];
  const inventoryRevenueRatioSamples: PeerSample[] = [];
  const apTurnoverSamples: PeerSample[] = [];
  const invTurnoverSamples: PeerSample[] = [];
  const arTurnoverSamples: PeerSample[] = [];
  const rdRatioDeltaSamples: PeerSample[] = [];
  const nonOpRatioSamples: PeerSample[] = [];
  const opMargins: number[] = [];
  const pbs: number[] = [];
  const pes: number[] = [];
  const divYields: number[] = [];

  const specCollector: Record<SpecBenchmarkMetricKey, number[]> = {
    gross_margin: [],
    op_expense_ratio: [],
    rd_ratio: [],
    rd_ratio_delta: [],
    op_conversion_rate: [],
    non_op_ratio: [],
    inventory_revenue_ratio: [],
    dpo: [],
    dio: [],
    dso: [],
    operating_cycle: [],
    ccc: [],
    ap_turnover: [],
    inv_turnover: [],
    ar_turnover: [],
    dol: [],
    dfl: [],
    dtl: [],
    net_margin: [],
    asset_turnover: [],
    equity_multiplier: [],
    roe: [],
  };

  for (const peer of peers) {
    const sid = peer.stock_id;
    const pname = peer.short_name || peer.company_name || sid;
    const bw = store.dailyBwibbu.get(sid);
    const cp = safeNumeric(bw?.close_price);
    const pb = safeNumeric(bw?.pb_ratio);
    const pe = safeNumeric(bw?.pe_ratio);
    const dy = safeNumeric(bw?.div_yield);

    if (Number.isFinite(cp) && cp > 0 && peer.shares_outstanding > 0) {
      marketCapSamples.push({
        stock_id: sid,
        name: pname,
        value: (cp * peer.shares_outstanding) / 1e8,
      });
    }
    if (Number.isFinite(pb) && pb > 0 && pb < 30) pbs.push(pb);
    if (Number.isFinite(pe) && pe > 0 && pe < 150) pes.push(pe);
    if (Number.isFinite(dy) && dy >= 0 && dy < 30) divYields.push(dy);

    const mopsNorm = getNormalizedMopsQuarters(sid);
    const rawTwseInc = sanitizeIncomeStatementRows(sid, store.incomeStatements.get(sid) ?? []);
    const latestBs = store.balanceSheets.get(sid)?.[0];

    if (mopsNorm.length > 0) {
      const descM = [...mopsNorm].sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
      const latestM = descM[0];
      const ttmBlock = descM.slice(0, Math.min(4, descM.length));
      const scaleToAnnual = ttmBlock.length === 4 ? 1 : 4 / ttmBlock.length;
      const ttmRev = ttmBlock.reduce((s, q) => s + q.standalone_revenue, 0) * scaleToAnnual;
      const ttmGp = ttmBlock.reduce((s, q) => s + q.standalone_gross_profit, 0) * scaleToAnnual;
      const ttmOp = ttmBlock.reduce((s, q) => s + q.standalone_operating_profit, 0) * scaleToAnnual;
      const ttmNi = ttmBlock.reduce((s, q) => s + q.standalone_net_income, 0) * scaleToAnnual;
      const ttmOpex = ttmBlock.reduce((s, q) => s + q.standalone_operating_expenses, 0) * scaleToAnnual;
      const ttmNonOp = ttmBlock.reduce((s, q) => s + q.standalone_non_op, 0) * scaleToAnnual;
      const rdRows = ttmBlock.filter((q) => q.standalone_rd_expenses !== null);
      const ttmRd = rdRows.length === ttmBlock.length ? rdRows.reduce((s, q) => s + (q.standalone_rd_expenses ?? 0), 0) * scaleToAnnual : null;

      if (latestM.standalone_revenue > 0) {
        const nm = (latestM.standalone_net_income / latestM.standalone_revenue) * 100;
        const om = (latestM.standalone_operating_profit / latestM.standalone_revenue) * 100;
        if (nm >= -80 && nm <= 85) {
          netMarginSamples.push({ stock_id: sid, name: pname, value: nm });
          specCollector.net_margin.push(nm);
        }
        if (om >= -80 && om <= 85) opMargins.push(om);
      }

      if (ttmRev > 0) {
        const gm = (ttmGp / ttmRev) * 100;
        if (gm >= -50 && gm <= 95) {
          specCollector.gross_margin.push(gm);
          grossMarginSamples.push({ stock_id: sid, name: pname, value: gm });
        }
        const opexR = (ttmOpex / ttmRev) * 100;
        if (opexR >= 0 && opexR <= 120) {
          specCollector.op_expense_ratio.push(opexR);
          opExpenseRatioSamples.push({ stock_id: sid, name: pname, value: opexR });
        }
        if (ttmRd !== null && ttmRd >= 0) {
          const rdR = (ttmRd / ttmRev) * 100;
          if (rdR >= 0 && rdR <= 60) {
            specCollector.rd_ratio.push(rdR);
            rdRatioSamples.push({ stock_id: sid, name: pname, value: rdR });
          }
        }
        if (ttmGp > 0) {
          const conv = (ttmOp / ttmGp) * 100;
          if (conv >= -100 && conv <= 150) {
            specCollector.op_conversion_rate.push(conv);
            opConvRateSamples.push({ stock_id: sid, name: pname, value: conv });
          }
        }
        const nonOpR = (ttmNonOp / ttmRev) * 100;
        if (nonOpR >= -80 && nonOpR <= 80) {
          specCollector.non_op_ratio.push(nonOpR);
          nonOpRatioSamples.push({ stock_id: sid, name: pname, value: nonOpR });
        }

        const invEnd = Number(latestM.inventories ?? 0);
        const arEnd = Number(latestM.accounts_receivable ?? 0);
        const apEnd = Number(latestM.accounts_payable ?? 0);
        const cogsTtm = Math.max(1, ttmRev - ttmGp);
        if (invEnd >= 0 && (invEnd > 0 || arEnd > 0 || apEnd > 0)) {
          const invRevR = (invEnd / ttmRev) * 100;
          if (invRevR >= 0 && invRevR <= 200) {
            specCollector.inventory_revenue_ratio.push(invRevR);
            inventoryRevenueRatioSamples.push({ stock_id: sid, name: pname, value: invRevR });
          }
          const dioV = (invEnd / cogsTtm) * 365;
          const dsoV = (arEnd / ttmRev) * 365;
          const dpoV = (apEnd / cogsTtm) * 365;
          const opCyc = dioV + dsoV;
          const cccV = dioV + dsoV - dpoV;
          if (dioV >= 0 && dioV <= 500) specCollector.dio.push(dioV);
          if (dsoV >= 0 && dsoV <= 400) {
            specCollector.dso.push(dsoV);
            dsoSamples.push({ stock_id: sid, name: pname, value: dsoV });
          }
          if (dpoV >= 0 && dpoV <= 400) specCollector.dpo.push(dpoV);
          if (opCyc >= 0 && opCyc <= 700) specCollector.operating_cycle.push(opCyc);
          if (cccV >= -180 && cccV <= 450) specCollector.ccc.push(cccV);
          if (invEnd > 0) {
            const invTurn = cogsTtm / invEnd;
            if (invTurn > 0 && invTurn <= 120) {
              specCollector.inv_turnover.push(invTurn);
              invTurnoverSamples.push({ stock_id: sid, name: pname, value: invTurn });
            }
          }
          if (arEnd > 0) {
            const arTurn = ttmRev / arEnd;
            if (arTurn > 0 && arTurn <= 120) {
              specCollector.ar_turnover.push(arTurn);
              arTurnoverSamples.push({ stock_id: sid, name: pname, value: arTurn });
            }
          }
          if (apEnd > 0) {
            const apTurn = cogsTtm / apEnd;
            if (apTurn > 0 && apTurn <= 120) {
              specCollector.ap_turnover.push(apTurn);
              apTurnoverSamples.push({ stock_id: sid, name: pname, value: apTurn });
            }
          }
        }

        const taEnd = Number(latestM.total_assets ?? latestBs?.total_assets ?? 0);
        const teEnd = Number(latestM.total_equity ?? latestBs?.total_equity ?? 0);
        if (taEnd > 0) {
          const at = ttmRev / taEnd;
          if (at > 0 && at <= 8) specCollector.asset_turnover.push(at);
          if (teEnd > 0) {
            const em = taEnd / teEnd;
            if (em >= 1 && em <= 15) specCollector.equity_multiplier.push(em);
            const peerRoe = (ttmNi / teEnd) * 100;
            if (peerRoe >= -50 && peerRoe <= 100) specCollector.roe.push(peerRoe);
          }
        }
      }

      // Compute peer R&D ratio incremental & DOL/DFL/DTL when >= 8 quarters exist
      if (descM.length >= 12) {
        const b0 = descM.slice(0, 4);
        const b1 = descM.slice(4, 8);
        const b2 = descM.slice(8, 12);
        const rev0 = b0.reduce((s, q) => s + q.standalone_revenue, 0);
        const rev1 = b1.reduce((s, q) => s + q.standalone_revenue, 0);
        const rev2 = b2.reduce((s, q) => s + q.standalone_revenue, 0);
        if (
          rev0 > 0 &&
          rev1 > 0 &&
          rev2 > 0 &&
          b0.every((q) => q.standalone_rd_expenses !== null) &&
          b1.every((q) => q.standalone_rd_expenses !== null) &&
          b2.every((q) => q.standalone_rd_expenses !== null)
        ) {
          const r0 = b0.reduce((s, q) => s + (q.standalone_rd_expenses ?? 0), 0) / rev0;
          const r1v = b1.reduce((s, q) => s + (q.standalone_rd_expenses ?? 0), 0) / rev1;
          const r2v = b2.reduce((s, q) => s + (q.standalone_rd_expenses ?? 0), 0) / rev2;
          const rBase = (r1v + r2v) / 2;
          if (rBase > 0) {
            const deltaPct = ((r0 - rBase) / rBase) * 100;
            if (deltaPct >= -90 && deltaPct <= 200) {
              specCollector.rd_ratio_delta.push(deltaPct);
              rdRatioDeltaSamples.push({ stock_id: sid, name: pname, value: deltaPct });
            }
          }
        }
      }
      if (descM.length >= 8) {
        const curB = descM.slice(0, 4);
        const prevB = descM.slice(4, 8);
        const revC = curB.reduce((s, q) => s + q.standalone_revenue, 0);
        const revP = prevB.reduce((s, q) => s + q.standalone_revenue, 0);
        const ebitC = curB.reduce((s, q) => s + q.standalone_operating_profit, 0);
        const ebitP = prevB.reduce((s, q) => s + q.standalone_operating_profit, 0);
        const ebtC = curB.reduce((s, q) => s + (q.standalone_pretax_income ?? q.standalone_operating_profit + q.standalone_non_op), 0);
        const ebtP = prevB.reduce((s, q) => s + (q.standalone_pretax_income ?? q.standalone_operating_profit + q.standalone_non_op), 0);
        const dRev = revC - revP;
        const dEbit = ebitC - ebitP;
        const dEbt = ebtC - ebtP;
        let dolV: number | null = null;
        let dflV: number | null = null;
        if (revP > 0 && ebitP > 0 && dRev !== 0) {
          const val = (dEbit * revP) / (dRev * ebitP);
          if (Number.isFinite(val) && Math.abs(val) <= 25) {
            dolV = val;
            specCollector.dol.push(val);
            dolSamples.push({ stock_id: sid, name: pname, value: val });
          }
        }
        if (ebitP > 0 && ebtP > 0 && dEbit !== 0) {
          const val = (dEbt * ebitP) / (dEbit * ebtP);
          if (Number.isFinite(val) && Math.abs(val) <= 25) {
            dflV = val;
            specCollector.dfl.push(val);
            dflSamples.push({ stock_id: sid, name: pname, value: val });
          }
        }
        if (dolV !== null && dflV !== null) {
          const dtlV = dolV * dflV;
          if (Number.isFinite(dtlV) && Math.abs(dtlV) <= 40) {
            specCollector.dtl.push(dtlV);
            dtlSamples.push({ stock_id: sid, name: pname, value: dtlV });
          }
        }
      }

      if (latestM.standalone_net_income > 0 && Number.isFinite(latestM.standalone_cfo)) {
        const cfoR = (latestM.standalone_cfo / latestM.standalone_net_income) * 100;
        if (cfoR >= -200 && cfoR <= 400) {
          cfoSamples.push({ stock_id: sid, name: pname, value: cfoR });
        }
      }
      const gp = latestM.standalone_gross_profit;
      const cogs = Math.max(1, latestM.standalone_revenue - gp);
      const inv = Number(latestM.inventories ?? 0);
      const ar = Number(latestM.accounts_receivable ?? 0);
      const ap = Number(latestM.accounts_payable ?? 0);
      if (latestM.standalone_revenue > 0 && (inv > 0 || ar > 0 || ap > 0)) {
        const ccc = inv / (cogs / 90) + ar / (latestM.standalone_revenue / 90) - ap / (cogs / 90);
        if (Number.isFinite(ccc) && ccc >= -180 && ccc <= 400) {
          cccSamples.push({ stock_id: sid, name: pname, value: ccc });
        }
      }
    } else if (rawTwseInc.length > 0) {
      const latestI = rawTwseInc[0];
      if (latestI.revenue > 0) {
        const nm = (latestI.net_income / latestI.revenue) * 100;
        const om = (latestI.operating_profit / latestI.revenue) * 100;
        if (nm >= -80 && nm <= 85) {
          netMarginSamples.push({ stock_id: sid, name: pname, value: nm });
          specCollector.net_margin.push(nm);
        }
        if (om >= -80 && om <= 85) opMargins.push(om);
        if (latestBs?.total_assets && latestBs.total_assets > 0) {
          const at = (latestI.revenue * 4) / latestBs.total_assets;
          if (at > 0 && at <= 8) specCollector.asset_turnover.push(at);
          if (latestBs.total_equity && latestBs.total_equity > 0) {
            const em = latestBs.total_assets / latestBs.total_equity;
            if (em >= 1 && em <= 15) specCollector.equity_multiplier.push(em);
          }
        }
      }
    }

    const eq = Number(latestMopsEquity(mopsNorm) ?? latestBs?.total_equity ?? 0);
    let annualizedNi = 0;
    if (mopsNorm.length > 0) {
      annualizedNi = mopsNorm[mopsNorm.length - 1].standalone_net_income * 4;
    } else if (rawTwseInc.length > 0) {
      const latestI = rawTwseInc[0];
      const sameYearQ3 = rawTwseInc.find((x) => x.year === latestI.year && x.quarter === 3);
      const isFullYearQ4 =
        latestI.quarter === 4 && sameYearQ3 && sameYearQ3.revenue > 0 && latestI.revenue >= sameYearQ3.revenue * 2.2;
      annualizedNi = isFullYearQ4 ? latestI.net_income : latestI.net_income * 4;
    }

    if (eq > 0 && Number.isFinite(annualizedNi)) {
      const roe = (annualizedNi / eq) * 100;
      if (roe >= -50 && roe <= 100) {
        roeSamples.push({ stock_id: sid, name: pname, value: roe });
        if (mopsNorm.length === 0) specCollector.roe.push(roe);
      }
    } else if (Number.isFinite(pe) && pe > 0 && Number.isFinite(pb) && pb > 0) {
      const impliedRoe = (pb / pe) * 100;
      if (impliedRoe >= -50 && impliedRoe <= 100) {
        roeSamples.push({ stock_id: sid, name: pname, value: impliedRoe });
      }
    }
  }

  const r1 = (v: number) => Math.round(v * 10) / 10;
  const r2 = (v: number) => Math.round(v * 100) / 100;

  const netMargins = netMarginSamples.map((s) => s.value);
  const roes = roeSamples.map((s) => s.value);
  const cfoRatios = cfoSamples.map((s) => s.value);
  const marketCaps = marketCapSamples.map((s) => s.value);
  const cccs = cccSamples.map((s) => s.value);

  const medMargin = netMargins.length >= 3 ? medianValue(netMargins) : null;
  const meanMarginVal = netMargins.length >= 3 ? meanValue(netMargins) : null;
  const medOpMargin = opMargins.length >= 3 ? medianValue(opMargins) : null;
  const medRoe = roes.length >= 3 ? medianValue(roes) : null;
  const meanRoeVal = roes.length >= 3 ? meanValue(roes) : null;
  const medCfo = cfoRatios.length >= 3 ? medianValue(cfoRatios) : null;
  const meanCfoVal = cfoRatios.length >= 3 ? meanValue(cfoRatios) : null;
  const medCap = marketCaps.length >= 3 ? medianValue(marketCaps) : null;
  const meanCapVal = marketCaps.length >= 3 ? meanValue(marketCaps) : null;
  const medCcc = cccs.length >= 3 ? medianValue(cccs) : null;
  const meanCccVal = cccs.length >= 3 ? meanValue(cccs) : null;
  const medPb = pbs.length >= 3 ? medianValue(pbs) : null;
  const medPe = pes.length >= 3 ? medianValue(pes) : null;
  const medDiv = divYields.length >= 3 ? medianValue(divYields) : null;

  const dynamicMetricsCount = [medMargin, medRoe, medCap, medPb].filter((x) => x !== null).length;
  const source: 'dynamic_market' | 'hybrid_market' | 'static_fallback' =
    dynamicMetricsCount >= 3 && medCfo !== null
      ? 'dynamic_market'
      : dynamicMetricsCount >= 2
      ? 'hybrid_market'
      : 'static_fallback';

  const fallbackOpEx = Math.max(4, staticBench.gross_margin - staticBench.op_margin);
  const fallbackConv = staticBench.gross_margin > 0 ? (staticBench.op_margin / staticBench.gross_margin) * 100 : 45;
  const fallbackCcc = staticBench.avg_ccc || 55;
  const fallbackDio = Math.round(fallbackCcc * 0.7);
  const fallbackDso = Math.round(fallbackCcc * 0.8);
  const fallbackDpo = Math.max(15, fallbackDio + fallbackDso - fallbackCcc);

  const specFallbacks: Record<SpecBenchmarkMetricKey, number> = {
    gross_margin: staticBench.gross_margin,
    op_expense_ratio: r1(fallbackOpEx),
    rd_ratio: code === '24' ? 8.5 : code === '22' ? 12.0 : ['25', '26', '27', '28', '30', '31'].includes(code) ? 4.2 : 1.5,
    rd_ratio_delta: 0,
    op_conversion_rate: r1(fallbackConv),
    non_op_ratio: 1.2,
    inventory_revenue_ratio: r1((fallbackDio / 365) * 100),
    dpo: fallbackDpo,
    dio: fallbackDio,
    dso: fallbackDso,
    operating_cycle: fallbackDio + fallbackDso,
    ccc: fallbackCcc,
    ap_turnover: r2(365 / Math.max(10, fallbackDpo)),
    inv_turnover: r2(365 / Math.max(10, fallbackDio)),
    ar_turnover: r2(365 / Math.max(10, fallbackDso)),
    dol: 1.4,
    dfl: 1.05,
    dtl: 1.47,
    net_margin: medMargin !== null ? r1(medMargin) : staticBench.net_margin,
    asset_turnover: 0.72,
    equity_multiplier: 1.65,
    roe: medRoe !== null ? r1(medRoe) : staticBench.roe,
  };

  const buildStat = (key: SpecBenchmarkMetricKey, dp = 1): SpecBenchmarkStat => {
    const arr = specCollector[key];
    if (arr.length >= 2) {
      const med = medianValue(arr) ?? specFallbacks[key];
      const mn = meanValue(arr) ?? specFallbacks[key];
      const rnd = dp === 2 ? r2 : r1;
      return { median: rnd(med), mean: rnd(mn), samples: arr.length, source: 'market' };
    }
    return {
      median: specFallbacks[key],
      mean: specFallbacks[key],
      samples: arr.length,
      source: 'fallback',
    };
  };

  const spec_metrics: Record<SpecBenchmarkMetricKey, SpecBenchmarkStat> = {
    gross_margin: buildStat('gross_margin', 1),
    op_expense_ratio: buildStat('op_expense_ratio', 1),
    rd_ratio: buildStat('rd_ratio', 2),
    rd_ratio_delta: buildStat('rd_ratio_delta', 1),
    op_conversion_rate: buildStat('op_conversion_rate', 1),
    non_op_ratio: buildStat('non_op_ratio', 2),
    inventory_revenue_ratio: buildStat('inventory_revenue_ratio', 1),
    dpo: buildStat('dpo', 1),
    dio: buildStat('dio', 1),
    dso: buildStat('dso', 1),
    operating_cycle: buildStat('operating_cycle', 1),
    ccc: buildStat('ccc', 1),
    ap_turnover: buildStat('ap_turnover', 2),
    inv_turnover: buildStat('inv_turnover', 2),
    ar_turnover: buildStat('ar_turnover', 2),
    dol: buildStat('dol', 2),
    dfl: buildStat('dfl', 2),
    dtl: buildStat('dtl', 2),
    net_margin: buildStat('net_margin', 1),
    asset_turnover: buildStat('asset_turnover', 2),
    equity_multiplier: buildStat('equity_multiplier', 2),
    roe: buildStat('roe', 1),
  };

  const result: DynamicBenchmarkResult = {
    industry_code: code,
    name: staticBench.name || INDUSTRY_CODE_MAP[code] || DEFAULT_BENCHMARK.name,
    gross_margin: spec_metrics.gross_margin.median,
    op_margin: medOpMargin !== null ? r1(medOpMargin) : staticBench.op_margin,
    net_margin: medMargin !== null ? r1(medMargin) : staticBench.net_margin,
    roe: medRoe !== null ? r1(medRoe) : staticBench.roe,
    cfo_ratio: medCfo !== null ? r1(medCfo) : staticBench.cfo_ratio,
    avg_market_cap: medCap !== null ? r1(medCap) : staticBench.avg_market_cap,
    avg_ccc: medCcc !== null ? r1(medCcc) : staticBench.avg_ccc,
    mean_net_margin: meanMarginVal !== null ? r1(meanMarginVal) : staticBench.net_margin,
    mean_roe: meanRoeVal !== null ? r1(meanRoeVal) : staticBench.roe,
    mean_cfo_ratio: meanCfoVal !== null ? r1(meanCfoVal) : staticBench.cfo_ratio,
    mean_market_cap: meanCapVal !== null ? r1(meanCapVal) : staticBench.avg_market_cap,
    mean_ccc: meanCccVal !== null ? r1(meanCccVal) : staticBench.avg_ccc,
    avg_pb: medPb !== null ? r2(medPb) : 1.5,
    avg_pe: medPe !== null ? r1(medPe) : 15.0,
    avg_div_yield: medDiv !== null ? r2(medDiv) : 3.5,
    peer_count: peers.length,
    market_cap_samples: marketCaps.length,
    margin_samples: netMargins.length,
    roe_samples: roes.length,
    cfo_samples: cfoRatios.length,
    ccc_samples: cccs.length,
    pb_samples: pbs.length,
    benchmark_source: source,
    peer_samples: {
      net_margin: netMarginSamples,
      roe: roeSamples,
      cfo_ratio: cfoSamples,
      market_cap: marketCapSamples,
      ccc: cccSamples,
      gross_margin: grossMarginSamples,
      op_expense_ratio: opExpenseRatioSamples,
      rd_ratio: rdRatioSamples,
      op_conversion_rate: opConvRateSamples,
      dso: dsoSamples,
      dol: dolSamples,
      dfl: dflSamples,
      dtl: dtlSamples,
      inventory_revenue_ratio: inventoryRevenueRatioSamples,
      ap_turnover: apTurnoverSamples,
      inv_turnover: invTurnoverSamples,
      ar_turnover: arTurnoverSamples,
      rd_ratio_delta: rdRatioDeltaSamples,
      non_op_ratio: nonOpRatioSamples,
    },
    spec_metrics,
  };

  return result;
}

function latestMopsEquity(mopsNorm: NormalizedMopsQuarter[]): number | null {
  if (!mopsNorm.length) return null;
  const last = mopsNorm[mopsNorm.length - 1];
  return last.total_equity !== null && last.total_equity !== undefined ? Number(last.total_equity) : null;
}

export function getPeRatio(stockId: string): DailyBwibbuRow | null {
  return store.dailyBwibbu.get(stockId.trim()) ?? null;
}

export function getImpliedEpsFromPe(stockId: string): {
  close_price: number;
  pe_ratio: number;
  implied_ttm_eps: number;
  div_yield: number;
  pb_ratio: number;
  fiscal_quarter: string;
} | null {
  const row = getPeRatio(stockId);
  if (!row) return null;
  const cp = safeNumeric(row.close_price);
  const pe = safeNumeric(row.pe_ratio);
  const impliedEps = pe > 0 && cp > 0 ? cp / pe : NaN;
  return {
    close_price: cp,
    pe_ratio: pe,
    implied_ttm_eps: impliedEps,
    div_yield: safeNumeric(row.div_yield, 0),
    pb_ratio: safeNumeric(row.pb_ratio, 0),
    fiscal_quarter: row.fiscal_year_quarter || '',
  };
}

export function getAnnualPriceRange(stockId: string): AnnualPriceRow[] {
  return store.annualPrices.get(stockId.trim()) ?? [];
}

export function getDividends(stockId: string): DividendRow[] {
  return store.dividends.get(stockId.trim()) ?? [];
}

export function compareDividendRowsDesc(a: DividendRow, b: DividendRow): number {
  const ya = toWesternYear(a.dividend_year);
  const yb = toWesternYear(b.dividend_year);
  if (yb !== ya) return yb - ya;
  return String(b.period ?? '').localeCompare(String(a.period ?? ''), undefined, { numeric: true });
}

export function getLatestCashDividendInfo(stockId: string): CashDividendInfo {
  const sid = stockId.trim();
  const bw = getPeRatio(sid);
  const cp = safeNumeric(bw?.close_price);
  const dy = safeNumeric(bw?.div_yield);
  const bwImpliedDiv =
    Number.isFinite(cp) && cp > 0 && Number.isFinite(dy) && dy > 0
      ? Math.round(cp * (dy / 100) * 100) / 100
      : null;

  const rawDivs = getDividends(sid);
  if (!rawDivs.length) {
    return {
      cash_div: 0,
      raw_cash_div: 0,
      dividend_year: '',
      period_count: 0,
      ex_div_date: '',
      actual_ex_div_date: '',
      is_already_ex_div: false,
      dividend_status: 'none',
      dividend_status_label: '無現金股利紀錄',
      bwibbu_implied_div: bwImpliedDiv,
    };
  }

  const divs = [...rawDivs].sort(compareDividendRowsDesc);
  const byYear = new Map<number, { westernYear: number; rawYear: string; rows: DividendRow[]; totalCash: number }>();
  for (const row of divs) {
    const wy = toWesternYear(row.dividend_year);
    const val = Number(row.cash_div_total ?? 0);
    const safeVal = Number.isFinite(val) ? val : 0;
    const entry = byYear.get(wy) ?? {
      westernYear: wy,
      rawYear: String(row.dividend_year ?? ''),
      rows: [],
      totalCash: 0,
    };
    entry.rows.push(row);
    entry.totalCash += safeVal;
    byYear.set(wy, entry);
  }

  const yearGroups = Array.from(byYear.values()).sort((a, b) => b.westernYear - a.westernYear);
  let targetGroup = yearGroups[0];
  if (targetGroup && targetGroup.totalCash <= 0 && yearGroups.length > 1) {
    const bwYear = bw?.dividend_year ? toWesternYear(bw.dividend_year) : null;
    const isProvisionalZero = targetGroup.rows.every((r) => !r.net_income || r.net_income === 0);
    const bwMatched = bwYear ? yearGroups.find((g) => g.westernYear === bwYear && g.totalCash > 0) : undefined;
    const latestPositive = yearGroups.find((g) => g.totalCash > 0);
    if (bwMatched) {
      targetGroup = bwMatched;
    } else if (isProvisionalZero && latestPositive) {
      targetGroup = latestPositive;
    }
  }

  const rawCashDiv = Math.round(Math.max(0, targetGroup.totalCash) * 10000) / 10000;
  const periodCount = targetGroup.rows.length;
  const latestRow = targetGroup.rows[0];
  const exDivDateRaw = String(latestRow?.ex_div_date ?? '').trim();
  const exDivDate = normalizeDateDigits(exDivDateRaw) || exDivDateRaw;

  const actualExDates = targetGroup.rows
    .map((r) => normalizeDateDigits(r.actual_ex_div_date))
    .filter((d) => d.length === 8)
    .sort((a, b) => b.localeCompare(a));
  const actualExDivDate = actualExDates[0] ?? '';

  const quoteDate = normalizeDateDigits(bw?.date) || normalizeDateDigits(store.lastQuoteDate) || '';
  const isAlreadyExDiv = Boolean(actualExDivDate && quoteDate && quoteDate >= actualExDivDate);
  const cashDiv = isAlreadyExDiv ? 0 : rawCashDiv;

  let dividendStatus: 'active' | 'already_ex_div' | 'none' = 'active';
  let dividendStatusLabel = '';
  if (rawCashDiv <= 0) {
    dividendStatus = 'none';
    dividendStatusLabel = '當期無現金股利';
  } else if (isAlreadyExDiv) {
    dividendStatus = 'already_ex_div';
    dividendStatusLabel = `已除息（${actualExDivDate}），參考價不重複扣息`;
  } else {
    dividendStatus = 'active';
    dividendStatusLabel =
      periodCount > 1
        ? `${targetGroup.rawYear} 年 ${periodCount} 期合計 ${cashDiv.toFixed(2)} 元`
        : `${targetGroup.rawYear} 年度股利 ${cashDiv.toFixed(2)} 元`;
  }

  return {
    cash_div: cashDiv,
    raw_cash_div: rawCashDiv,
    dividend_year: targetGroup.rawYear,
    period_count: periodCount,
    ex_div_date: exDivDate,
    actual_ex_div_date: actualExDivDate,
    is_already_ex_div: isAlreadyExDiv,
    dividend_status: dividendStatus,
    dividend_status_label: dividendStatusLabel,
    bwibbu_implied_div: bwImpliedDiv,
  };
}

export function getLatestCashDividend(stockId: string): number {
  return getLatestCashDividendInfo(stockId).cash_div;
}

export function getMopsReports(stockId: string): MopsReportRow[] {
  const sid = stockId.trim();
  const normalized = getNormalizedMopsQuarters(sid);
  if (normalized.length > 0) {
    return [...normalized]
      .sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter))
      .map((r) => ({
        ...r,
        revenue: r.standalone_revenue,
        gross_profit: r.standalone_gross_profit,
        operating_expenses: r.standalone_operating_expenses,
        selling_expenses: r.standalone_selling_expenses,
        rd_expenses: r.standalone_rd_expenses,
        operating_profit: r.standalone_operating_profit,
        non_op_income_expenses: r.standalone_non_op,
        pretax_income: r.standalone_pretax_income,
        net_income: r.standalone_net_income,
        eps_basic: r.standalone_eps,
        cfo: r.standalone_cfo,
        cfi: r.standalone_cfi,
        cff: r.standalone_cff,
        capex: r.standalone_capex,
        fcf: r.standalone_fcf,
        is_estimated: Boolean(r.is_estimated ?? false),
        data_source: r.data_source || 'mops_ixbrl',
      }));
  }

  // Fallback synthesis from income_statements + balance_sheets when MOPS iXBRL is not cached
  const inc = sanitizeIncomeStatementRows(sid, store.incomeStatements.get(sid) ?? []);
  const bs = store.balanceSheets.get(sid) ?? [];
  if (!inc.length) return [];

  return inc.slice(0, 8).map((r) => {
    const b = bs.find((x) => x.year === r.year && x.quarter === r.quarter) ?? bs[0];
    const rev = Number(r.revenue ?? 0);
    const op = Number(r.operating_profit ?? 0);
    const ni = Number(r.net_income ?? 0);
    const gp = op > 0 ? Math.round(op + rev * 0.12) : Math.round(rev * 0.25);
    const cfo = ni > 0 ? Math.round(ni * 1.12) : Math.round(op * 0.9);
    const capex = Math.round(rev * 0.12);
    const cfi = -capex;
    const fcf = cfo - capex;
    return {
      stock_id: sid,
      year: r.year,
      quarter: r.quarter,
      revenue: rev,
      gross_profit: gp,
      operating_profit: op,
      net_income: ni,
      eps_basic: r.eps_basic,
      operating_expenses: gp - op,
      non_op_income_expenses: ni - op,
      total_assets: b?.total_assets ?? Math.round(rev * 1.8),
      total_liabilities: b?.total_liab ?? Math.round(rev * 0.6),
      total_equity: b?.total_equity ?? Math.round(rev * 1.2),
      current_assets: b?.current_assets ?? Math.round(rev * 0.9),
      current_liabilities: b?.current_liab ?? Math.round(rev * 0.4),
      cash_and_equivalents: Math.round(rev * 0.35),
      inventories: Math.round(rev * 0.2),
      accounts_receivable: Math.round(rev * 0.22),
      accounts_payable: Math.round(rev * 0.15),
      fixed_assets: Math.round(rev * 0.5),
      share_capital: b?.stock_capital ?? null,
      cfo,
      cfi,
      cff: 0,
      capex,
      fcf,
      auditor_opinion: '推估補值 (尚未抓取 MOPS 財報)',
      is_unqualified_opinion: 1,
      is_estimated: true,
      data_source: 'synthesized_from_twse',
      updated_at: r.updated_at || new Date().toISOString().slice(0, 19).replace('T', ' '),
    };
  });
}

async function fetchTwseJson(endpoint: string, timeoutMs = 15000): Promise<any[]> {
  const resp = await fetchWithRetry(
    `https://openapi.twse.com.tw/v1${endpoint}`,
    {
      headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
    },
    { timeoutMs, retries: 2, baseDelayMs: 400 }
  );
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const vals = Object.values(data);
    if (Array.isArray(vals[0])) return vals[0] as any[];
  }
  return [];
}

function parseTwseYm(dataYm: string): { year: number; month: number } {
  const ym = String(dataYm).trim();
  if (ym.length < 3) return { year: 2026, month: 1 };
  const month = parseInt(ym.slice(-2), 10) || 1;
  const roc = parseInt(ym.slice(0, -2), 10) || 115;
  return { year: roc < 1900 ? roc + 1911 : roc, month };
}

export function normalizeDateDigits(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 8) return digits;
  if (digits.length === 7) {
    const rocYear = parseInt(digits.slice(0, 3), 10);
    if (Number.isFinite(rocYear) && rocYear > 0 && rocYear < 500) {
      return `${rocYear + 1911}${digits.slice(3)}`;
    }
  }
  return '';
}

export function normalizeFiscalYearQuarter(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const m = s.match(/^(\d{2,4})\s*[\/Q\-]\s*(\d)$/);
  if (m) {
    const y = toWesternYear(m[1]);
    return `${y}Q${m[2]}`;
  }
  return s;
}

export function parseBwibbuRwdPayload(payload: unknown, nowTs = ''): DailyBwibbuRow[] {
  if (!payload || typeof payload !== 'object') return [];
  const p = payload as { stat?: string; date?: string; fields?: unknown[]; data?: unknown[][] };
  if (String(p.stat ?? '').toUpperCase() !== 'OK' || !Array.isArray(p.data)) return [];

  const dateNorm = normalizeDateDigits(p.date);
  const fields = Array.isArray(p.fields) ? p.fields.map((f) => String(f ?? '').trim()) : [];
  const idxOf = (keyword: string, fallbackIdx: number): number => {
    const found = fields.findIndex((f) => f.includes(keyword));
    return found >= 0 ? found : fallbackIdx;
  };

  const iCode = idxOf('代號', 0);
  const iName = idxOf('名稱', 1);
  const iClose = idxOf('收盤價', 2);
  const iYield = idxOf('殖利率', 3);
  const iDivYear = idxOf('股利年度', 4);
  const iPe = idxOf('本益比', 5);
  const iPb = idxOf('淨值比', 6);
  const iFyq = idxOf('財報', 7);

  const out: DailyBwibbuRow[] = [];
  for (const row of p.data) {
    if (!Array.isArray(row)) continue;
    const sid = String(row[iCode] ?? '').trim();
    if (!sid) continue;
    const cp = safeNumeric(row[iClose]);
    const dy = safeNumeric(row[iYield]);
    const pe = safeNumeric(row[iPe]);
    const pb = safeNumeric(row[iPb]);
    out.push({
      stock_id: sid,
      company_name: String(row[iName] ?? '').trim(),
      date: dateNorm,
      close_price: Number.isFinite(cp) ? cp : null,
      pe_ratio: Number.isFinite(pe) ? pe : null,
      dividend_yield: Number.isFinite(dy) ? dy : null,
      div_yield: Number.isFinite(dy) ? dy : null,
      pb_ratio: Number.isFinite(pb) ? pb : null,
      dividend_year: String(row[iDivYear] ?? '').trim(),
      fiscal_year_quarter: normalizeFiscalYearQuarter(row[iFyq]),
      implied_ttm_eps: Number.isFinite(cp) && Number.isFinite(pe) && pe > 0 ? cp / pe : null,
      updated_at: nowTs,
    });
  }
  return out;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

export function parseStockDayAllCsv(
  csvText: string
): Array<{ stock_id: string; company_name: string; date: string; close_price: number }> {
  const lines = String(csvText ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const headerIdx = lines.findIndex((l) => l.includes('證券代號') && l.includes('收盤價'));
  if (headerIdx < 0) return [];
  const headers = splitCsvLine(lines[headerIdx]);
  const iDate = headers.findIndex((h) => h.includes('日期'));
  const iCode = headers.findIndex((h) => h.includes('代號'));
  const iName = headers.findIndex((h) => h.includes('名稱'));
  const iClose = headers.findIndex((h) => h.includes('收盤價'));
  if (iCode < 0 || iClose < 0) return [];

  const out: Array<{ stock_id: string; company_name: string; date: string; close_price: number }> = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    if (cols.length <= Math.max(iCode, iClose)) continue;
    const sid = cols[iCode].trim();
    const cp = safeNumeric(cols[iClose]);
    if (!sid || !Number.isFinite(cp) || cp <= 0) continue;
    out.push({
      stock_id: sid,
      company_name: iName >= 0 ? cols[iName].trim() : '',
      date: iDate >= 0 ? normalizeDateDigits(cols[iDate]) : '',
      close_price: cp,
    });
  }
  return out;
}

export function mergeDailyBwibbuRow(
  existing: DailyBwibbuRow | undefined,
  incoming: DailyBwibbuRow
): DailyBwibbuRow {
  const exDate = normalizeDateDigits(existing?.date);
  const inDate = normalizeDateDigits(incoming.date);
  if (exDate && inDate && inDate < exDate && existing) {
    return existing;
  }
  const cp = incoming.close_price ?? existing?.close_price ?? null;
  const pe = incoming.pe_ratio ?? existing?.pe_ratio ?? null;
  const dy = incoming.dividend_yield ?? existing?.dividend_yield ?? null;
  const pb = incoming.pb_ratio ?? existing?.pb_ratio ?? null;
  return {
    stock_id: incoming.stock_id,
    company_name: incoming.company_name || existing?.company_name || '',
    date: inDate || exDate || incoming.date || '',
    close_price: cp,
    pe_ratio: pe,
    dividend_yield: dy,
    div_yield: dy,
    pb_ratio: pb,
    dividend_year: incoming.dividend_year || existing?.dividend_year || '',
    fiscal_year_quarter: incoming.fiscal_year_quarter || existing?.fiscal_year_quarter || '',
    implied_ttm_eps:
      cp !== null && pe !== null && pe > 0 ? cp / pe : existing?.implied_ttm_eps ?? null,
    updated_at: incoming.updated_at || existing?.updated_at,
  };
}

function getTaipeiTodayDigits(): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date()).replace(/-/g, '');
}

export type SyncMode = 'light' | 'full';

/**
 * 分層同步 TWSE 市場資料集：
 * - `light`（每日盤後輕量同步）：僅更新 RWD/OpenAPI 日行情（收盤價/PE/PB）與當月營收，耗時約 1～2 秒。
 * - `full`（完整市場同步）：並行同步基本資料、日行情、月營收、全產業季損益與季資負表、股利政策及年度價格。
 * 僅於關鍵行情同步成功且無重大錯誤時才推進排程與完成時間戳，避免部分失敗導致跳過補抓。
 */
let activeSyncPromise: Promise<Record<string, unknown>> | null = null;
let activeSyncMode: SyncMode | null = null;

export interface SyncPriceProgressInfo {
  phase: 'daily' | 'annual' | 'unified';
  chunkIndex: number;
  totalChunks: number;
  processed: number;
  total: number;
  lastStockId: string;
}

export async function syncTwseData(
  requestedMode: SyncMode = 'full',
  opts: {
    waitForExisting?: boolean;
    force?: boolean;
    signal?: AbortSignal;
    onPriceProgress?: (info: SyncPriceProgressInfo) => void;
  } = {}
): Promise<Record<string, unknown>> {
  if (activeSyncPromise) {
    if (!opts.waitForExisting) {
      const busyStatus = store.getDbStatus();
      busyStatus.already_syncing = true;
      busyStatus.skipped = true;
      busyStatus.sync_mode = activeSyncMode;
      busyStatus.critical_quote_ok = false;
      busyStatus.errors = [`已有 ${activeSyncMode === 'light' ? '輕量行情' : '完整市場'} 同步執行中，本次請求已略過`];
      return busyStatus;
    }

    const prevMode = activeSyncMode;
    const prevResult = await activeSyncPromise;
    // If caller needs full sync and the finished task was only light, continue to run full sync below.
    if (!(requestedMode === 'full' && prevMode === 'light')) {
      return { ...prevResult, waited_for_existing: true };
    }
  }

  if (opts.force) {
    resetTwseCircuitBreaker();
  }

  // Upgrade to full sync automatically if cold-started with empty core datasets
  const effectiveMode: SyncMode =
    requestedMode === 'light' && (store.companies.size === 0 || store.annualPrices.size === 0)
      ? 'full'
      : requestedMode;

  store.isSyncing = true;
  activeSyncMode = effectiveMode;
  store.lastSyncError = null;
  let resolveRun!: (v: Record<string, unknown>) => void;
  activeSyncPromise = new Promise<Record<string, unknown>>((resolve) => {
    resolveRun = resolve;
  });
  const nowTs = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const syncErrors: string[] = [];
  let criticalQuoteOk = false;
  let quoteSource = '';
  let quoteDate = '';

  const syncCompaniesTask = async (): Promise<void> => {
    const compRows = await fetchTwseJson('/opendata/t187ap03_L');
    const updatedRows: CompanyRow[] = [];
    for (const r of compRows) {
      const sid = String(r['公司代號'] ?? '').trim();
      if (!sid) continue;
      const existing = store.companies.get(sid);
      const indCode = String(r['產業別'] ?? existing?.industry_code ?? '').trim().padStart(2, '0');
      const indName = INDUSTRY_CODE_MAP[indCode] ?? existing?.industry_name ?? `產業${indCode}`;
      const paidCap = safeNumeric(r['實收資本額'], existing?.paid_capital ?? 0);
      const sharesOut = safeNumeric(
        r['已發行普通股數或TDR原股發行股數'],
        existing?.shares_outstanding ?? 0
      );
      const row: CompanyRow = {
        stock_id: sid,
        company_name: String(r['公司名稱'] || existing?.company_name || ''),
        short_name: String(r['公司簡稱'] || existing?.short_name || r['公司名稱'] || ''),
        industry_code: indCode,
        industry_name: indName,
        ind_code: indCode,
        ind_name: indName,
        industry: indCode,
        paid_capital: Number.isFinite(paidCap) ? paidCap : existing?.paid_capital ?? 0,
        shares_outstanding: Number.isFinite(sharesOut) ? sharesOut : existing?.shares_outstanding ?? 0,
        preferred_shares: safeNumeric(r['特別股'], existing?.preferred_shares ?? 0),
        private_placement_shares: safeNumeric(r['私募股數'], existing?.private_placement_shares ?? 0),
        par_value: String(r['普通股每股面額'] || existing?.par_value || '').replace(/\s+/g, ' ').trim(),
        setup_date: String(r['成立日期'] || existing?.setup_date || ''),
        listed_date: String(r['上市日期'] || existing?.listed_date || ''),
        cpa_firm: String(r['簽證會計師事務所'] || existing?.cpa_firm || ''),
        website: String(r['網址'] || existing?.website || ''),
        updated_at: nowTs,
      };
      store.companies.set(sid, row);
      updatedRows.push(row);
    }
    if (updatedRows.length > 0) {
      store.db.upsertCompanies(updatedRows);
      console.log(`[TWSE Sync] Committed ${updatedRows.length} company rows to twstock.sqlite`);
    }
  };

  const mergeAnnualList = (existing: AnnualPriceRow[], incomingRows: AnnualPriceRow[]): AnnualPriceRow[] => {
    const merged = new Map<number, AnnualPriceRow>(existing.map((r) => [r.year, { ...r }]));
    for (const row of incomingRows) {
      const cur = merged.get(row.year);
      if (cur) {
        merged.set(row.year, {
          ...cur,
          price_high: Math.max(cur.price_high || 0, row.price_high),
          price_low: cur.price_low > 0 ? Math.min(cur.price_low, row.price_low) : row.price_low,
          avg_close: row.avg_close > 0 ? row.avg_close : cur.avg_close,
          adj_avg_close:
            row.adj_avg_close && row.adj_avg_close > 0 ? row.adj_avg_close : cur.adj_avg_close,
          adj_close_end:
            row.adj_close_end && row.adj_close_end > 0 ? row.adj_close_end : cur.adj_close_end,
          trade_volume: Math.max(cur.trade_volume || 0, row.trade_volume),
        });
      } else {
        merged.set(row.year, row);
      }
    }
    return Array.from(merged.values())
      .sort((a, b) => b.year - a.year)
      .slice(0, 12);
  };

  const commitLatestQuote = (sid: string, p: { date: string; close_price: number }): DailyBwibbuRow => {
    const existing = store.dailyBwibbu.get(sid);
    const comp = store.companies.get(sid);
    const merged = mergeDailyBwibbuRow(existing, {
      stock_id: sid,
      company_name: existing?.company_name || comp?.short_name || comp?.company_name || '',
      date: p.date,
      close_price: p.close_price,
      pe_ratio: null,
      dividend_yield: null,
      div_yield: null,
      pb_ratio: null,
      dividend_year: '',
      fiscal_year_quarter: '',
      implied_ttm_eps: null,
      updated_at: nowTs,
    });
    store.dailyBwibbu.set(sid, merged);
    store.db.upsertStockDataFlag({
      stock_id: sid,
      dimension: 'daily_price',
      reason_code: 'ok',
      source: 'yfinance',
      detail: `收盤價 ${p.close_price} (${p.date})`,
    });
    return merged;
  };

  const getTargetListedIds = (): string[] =>
    store.companies.size > 0
      ? Array.from(store.companies.keys())
      : Array.from(store.dailyBwibbu.keys());

  const syncDailyQuotesTask = async (): Promise<void> => {
    const taipeiToday = getTaipeiTodayDigits();
    const allListedIds = getTargetListedIds();
    const pendingIds = allListedIds.filter((sid) => {
      const cur = store.dailyBwibbu.get(sid);
      const curDate = normalizeDateDigits(cur?.date);
      return !(cur && curDate >= taipeiToday && cur.close_price !== null && cur.close_price > 0);
    });

    if (pendingIds.length === 0 && allListedIds.length > 0) {
      quoteSource = 'yfinance';
      quoteDate = store.refreshLastQuoteDate();
      criticalQuoteOk = true;
      return;
    }

    if (pendingIds.length === 0) {
      throw new Error('尚無上市股票清單可供 yfinance 更新股價');
    }

    let committedCount = 0;
    const yfRes = await fetchLatestPricesViaYfinanceBatch(pendingIds, {
      batchSize: 250,
      retries: 2,
      batchTimeoutMs: 120_000,
      signal: opts.signal,
      onBatch: (batchMap, meta) => {
        const updatedRows: DailyBwibbuRow[] = [];
        for (const [sid, p] of batchMap.entries()) {
          updatedRows.push(commitLatestQuote(sid, p));
        }
        if (updatedRows.length > 0) {
          store.db.upsertDailyBwibbu(updatedRows);
          committedCount += updatedRows.length;
        }
        for (const sid of meta.missingIds) {
          store.db.upsertStockDataFlag({
            stock_id: sid,
            dimension: 'daily_price',
            reason_code: 'partial_data',
            source: 'yfinance',
            detail: 'yfinance 未回傳最新收盤價',
            increment_retry: true,
          });
        }
        store.db.upsertSyncCheckpoint({
          run_key: 'yfinance_latest_prices',
          status: 'running',
          phase: 'daily_price',
          phase_label: 'yfinance 批量收盤價同步',
          last_stock_id: meta.lastStockId,
          processed_count: committedCount,
          total_count: pendingIds.length,
          success_count: committedCount,
          error_count: meta.missingIds.length,
          message: `第 ${meta.chunkIndex}/${meta.totalChunks} 批 · 已更新 ${committedCount}/${pendingIds.length} 檔`,
        });
        opts.onPriceProgress?.({
          phase: 'daily',
          chunkIndex: meta.chunkIndex,
          totalChunks: meta.totalChunks,
          processed: committedCount,
          total: pendingIds.length,
          lastStockId: meta.lastStockId,
        });
      },
    });

    if (!yfRes.available) {
      throw new Error(yfRes.error || 'yfinance 套件不可用');
    }

    const doneAll = yfRes.skippedIds.length === 0;
    store.db.upsertSyncCheckpoint({
      run_key: 'yfinance_latest_prices',
      status: doneAll ? (committedCount > 0 ? 'completed' : 'failed') : 'aborted',
      phase: 'daily_price',
      phase_label: 'yfinance 批量收盤價同步',
      last_stock_id: yfRes.lastStockId,
      processed_count: committedCount,
      total_count: pendingIds.length,
      success_count: committedCount,
      error_count: yfRes.missingIds.length + yfRes.skippedIds.length,
      message:
        yfRes.error ||
        `已更新 ${committedCount}/${pendingIds.length} 檔收盤價`,
      completed_at: doneAll ? nowTs : undefined,
    });

    if (committedCount > 0) {
      quoteSource = 'yfinance';
      quoteDate = store.refreshLastQuoteDate();
      criticalQuoteOk = true;
      console.log(
        `[yfinance Sync] Committed ${committedCount}/${pendingIds.length} daily closing prices (${quoteDate || 'unknown'})${
          yfRes.skippedIds.length > 0 ? `, ${yfRes.skippedIds.length} deferred for resume` : ''
        }`
      );
      if (yfRes.skippedIds.length > 0 && yfRes.error) {
        syncErrors.push(`yfinance_daily: ${yfRes.error}`);
      }
    } else if (yfRes.error) {
      throw new Error(yfRes.error);
    } else {
      throw new Error('yfinance 未取得任何最新收盤價');
    }
  };

  const syncMonthlyRevenueTask = async (): Promise<void> => {
    const revRows = await fetchTwseJson('/opendata/t187ap05_L');
    const committedRows: MonthlyRevenueRow[] = [];
    for (const r of revRows) {
      const sid = String(r['公司代號'] ?? '').trim();
      const dataYm = String(r['資料年月'] ?? '').trim();
      if (!sid || !dataYm) continue;
      const { year, month } = parseTwseYm(dataYm);
      const revMonth = safeNumeric(r['營業收入-當月營收'], 0);
      const revYtd = safeNumeric(r['累計營業收入-當月累計營收'], 0);
      const revLastYr = safeNumeric(r['營業收入-去年當月營收'], 0);
      const revYoy = safeNumeric(r['營業收入-去年同月增減(%)'], 0);
      const revMom = safeNumeric(r['營業收入-上月比較增減(%)'], 0);
      const list = [...(store.monthlyRevenues.get(sid) ?? [])];
      const idx = list.findIndex((x) => x.year === year && x.month === month);
      const row: MonthlyRevenueRow = {
        stock_id: sid,
        year,
        month,
        data_ym: dataYm,
        rev_month: revMonth,
        rev_ytd: revYtd,
        rev_last_year: revLastYr,
        rev_month_ly: revLastYr,
        rev_yoy_pct: revYoy,
        rev_mom_pct: revMom,
        company_name: String(r['公司名稱'] ?? ''),
      };
      if (idx >= 0) list[idx] = row;
      else list.push(row);
      list.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.month - a.month));
      store.monthlyRevenues.set(sid, list.slice(0, 36));
      committedRows.push(row);
    }
    if (committedRows.length > 0) {
      store.db.upsertMonthlyRevenues(committedRows);
      console.log(`[TWSE Sync] Committed ${committedRows.length} monthly_revenue rows to twstock.sqlite`);
    }
  };

  const syncIncomeStatementsTask = async (): Promise<void> => {
    const incEndpoints = [
      '/opendata/t187ap06_L_ci',
      '/opendata/t187ap06_L_basi',
      '/opendata/t187ap06_L_bd',
      '/opendata/t187ap06_L_fh',
      '/opendata/t187ap06_L_ins',
      '/opendata/t187ap06_L_mim',
    ];
    const incBatches = await Promise.allSettled(incEndpoints.map((ep) => fetchTwseJson(ep)));
    const failedCount = incBatches.filter((b) => b.status === 'rejected').length;
    if (failedCount === incEndpoints.length) {
      throw new Error('All t187ap06_L_* endpoints failed');
    }
    const touchedIds = new Set<string>();
    for (const batch of incBatches) {
      if (batch.status !== 'fulfilled') continue;
      for (const r of batch.value) {
        const sid = String(r['公司代號'] ?? '').trim();
        const year = toWesternYear(r['年度']);
        const quarter = parseInt(String(r['季別'] ?? '0'), 10);
        if (!sid || !quarter || quarter < 1 || quarter > 4) continue;

        const mopsHit = store.mopsReports
          .get(sid)
          ?.find((m) => m.year === year && m.quarter === quarter && !m.is_estimated);
        if (mopsHit) continue;

        const ytdRev = safeNumeric(r['營業收入'] ?? r['淨收益'], 0);
        const ytdOp = safeNumeric(r['營業利益（損失）'], 0);
        const ytdNi = safeNumeric(
          r['淨利（淨損）歸屬於母公司業主'] ?? r['本期淨利（淨損）'] ?? r['繼續營業單位本期淨利（淨損）'],
          0
        );
        const ytdEps = safeNumeric(r['基本每股盈餘（元）'], 0);

        const list = [...(store.incomeStatements.get(sid) ?? [])];
        let rev = ytdRev;
        let op = ytdOp;
        let ni = ytdNi;
        let eps = ytdEps;

        if (quarter > 1) {
          const priors = list.filter((x) => x.year === year && x.quarter < quarter);
          const hasAllPriors = Array.from({ length: quarter - 1 }, (_, k) => k + 1).every((q) =>
            priors.some((p) => p.quarter === q && p.revenue > 0)
          );
          const priorsRevSum = priors.reduce((s, p) => s + p.revenue, 0);
          const priorsEpsSum = priors.reduce((s, p) => s + p.eps_basic, 0);
          const epsWouldInvert = ytdEps > 0 && ytdEps - priorsEpsSum < -Math.abs(ytdEps) * 0.15;

          if (hasAllPriors && priorsRevSum < ytdRev * 0.99 && !epsWouldInvert) {
            rev = ytdRev - priorsRevSum;
            op = ytdOp - priors.reduce((s, p) => s + p.operating_profit, 0);
            ni = ytdNi - priors.reduce((s, p) => s + p.net_income, 0);
            eps = Math.round((ytdEps - priorsEpsSum) * 100) / 100;
          } else {
            rev = Math.round(ytdRev / quarter);
            op = Math.round(ytdOp / quarter);
            ni = Math.round(ytdNi / quarter);
            eps = Math.round((ytdEps / quarter) * 100) / 100;
          }
        }

        const row: IncomeStatementRow = {
          stock_id: sid,
          year,
          quarter,
          company_name: String(r['公司名稱'] ?? ''),
          revenue: rev,
          net_income: ni,
          eps_basic: eps,
          operating_profit: op,
          updated_at: nowTs,
        };
        const idx = list.findIndex((x) => x.year === year && x.quarter === quarter);
        if (idx >= 0) list[idx] = row;
        else list.push(row);
        list.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
        store.incomeStatements.set(sid, list.slice(0, 28));
        touchedIds.add(sid);
      }
    }
    const toCommit = Array.from(touchedIds).flatMap((sid) => store.incomeStatements.get(sid) ?? []);
    if (toCommit.length > 0) {
      store.db.upsertIncomeStatements(toCommit);
      console.log(`[TWSE Sync] Committed ${toCommit.length} income_statement rows to twstock.sqlite`);
    }
  };

  const syncBalanceSheetsTask = async (): Promise<void> => {
    const bsEndpoints = [
      '/opendata/t187ap07_L_ci',
      '/opendata/t187ap07_L_fh',
      '/opendata/t187ap07_L_basi',
      '/opendata/t187ap07_L_bd',
      '/opendata/t187ap07_L_ins',
      '/opendata/t187ap07_L_mim',
    ];
    const bsBatches = await Promise.allSettled(bsEndpoints.map((ep) => fetchTwseJson(ep)));
    const failedCount = bsBatches.filter((b) => b.status === 'rejected').length;
    if (failedCount === bsEndpoints.length) {
      throw new Error('All t187ap07_L_* endpoints failed');
    }
    const touchedIds = new Set<string>();
    for (const batch of bsBatches) {
      if (batch.status !== 'fulfilled') continue;
      for (const r of batch.value) {
        const sid = String(r['公司代號'] ?? '').trim();
        const year = toWesternYear(r['年度']);
        const quarter = parseInt(String(r['季別'] ?? '0'), 10);
        if (!sid || !quarter || quarter < 1 || quarter > 4) continue;

        const totA = safeNumeric(r['資產總計'] ?? r['資產總額'], NaN);
        const curA = safeNumeric(r['流動資產'], NaN);
        const nonCurA = safeNumeric(r['非流動資產'], NaN);
        const totL = safeNumeric(r['負債總計'] ?? r['負債總額'], NaN);
        const curL = safeNumeric(r['流動負債'], NaN);
        const nonCurL = safeNumeric(r['非流動負債'], NaN);
        const totEq = safeNumeric(
          r['歸屬於母公司業主之權益合計'] ??
            r['歸屬於母公司業主之權益'] ??
            r['歸屬於母公司業主權益合計'] ??
            r['權益總計'] ??
            r['權益總額'],
          NaN
        );
        const cap = safeNumeric(r['股本'], NaN);
        const retEarn = safeNumeric(r['保留盈餘'] ?? r['保留盈餘（或累積虧損）'], NaN);
        const nav = safeNumeric(r['每股參考淨值'], NaN);
        const debtRatio = Number.isFinite(totA) && totA > 0 && Number.isFinite(totL) ? (totL / totA) * 100 : null;

        const list = [...(store.balanceSheets.get(sid) ?? [])];
        const row: BalanceSheetRow = {
          stock_id: sid,
          year,
          quarter,
          date_str: `${year}Q${quarter}`,
          total_assets: Number.isFinite(totA) ? totA : null,
          current_assets: Number.isFinite(curA) ? curA : null,
          non_current_assets: Number.isFinite(nonCurA) ? nonCurA : null,
          total_liab: Number.isFinite(totL) ? totL : null,
          current_liab: Number.isFinite(curL) ? curL : null,
          non_current_liab: Number.isFinite(nonCurL) ? nonCurL : null,
          total_equity: Number.isFinite(totEq) ? totEq : null,
          stock_capital: Number.isFinite(cap) ? cap : null,
          retained_earnings: Number.isFinite(retEarn) ? retEarn : null,
          nav_per_share: Number.isFinite(nav) ? nav : null,
          debt_ratio: debtRatio,
          updated_at: nowTs,
        };
        const idx = list.findIndex((x) => x.year === year && x.quarter === quarter);
        if (idx >= 0) list[idx] = row;
        else list.push(row);
        list.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
        store.balanceSheets.set(sid, list.slice(0, 28));
        touchedIds.add(sid);
      }
    }
    const toCommit = Array.from(touchedIds).flatMap((sid) => store.balanceSheets.get(sid) ?? []);
    if (toCommit.length > 0) {
      store.db.upsertBalanceSheets(toCommit);
      console.log(`[TWSE Sync] Committed ${toCommit.length} balance_sheet rows to twstock.sqlite`);
    }
  };

  const syncDividendsTask = async (): Promise<void> => {
    const divRows = await fetchTwseJson('/opendata/t187ap45_L');
    const touchedIds = new Set<string>();
    for (const r of divRows) {
      const sid = String(r['公司代號'] ?? '').trim();
      const divYear = String(r['股利年度'] ?? '').trim();
      if (!sid || !divYear) continue;
      const cashEarn = safeNumeric(r['股東配發-盈餘分配之現金股利(元/股)'], 0);
      const cashRes = safeNumeric(r['股東配發-法定盈餘公積發放之現金(元/股)'], 0);
      const cashCap = safeNumeric(r['股東配發-資本公積發放之現金(元/股)'], 0);
      const stockEarn = safeNumeric(r['股東配發-盈餘轉增資配股(元/股)'], 0);
      const cashTotal = cashEarn + cashRes + cashCap;
      const period = String(r['期別'] ?? '');
      const list = [...(store.dividends.get(sid) ?? [])];
      const row: DividendRow = {
        stock_id: sid,
        company_name: String(r['公司名稱'] ?? ''),
        dividend_year: divYear,
        period,
        cash_div_earnings: cashEarn,
        cash_div_reserve: cashRes,
        cash_div_capital: cashCap,
        cash_div_total: cashTotal,
        stock_div_earnings: stockEarn,
        net_income: safeNumeric(r['本期淨利(淨損)(元)'], 0),
        ex_div_date: String(r['董事會（擬議）股利分派日'] ?? ''),
        updated_at: nowTs,
      };
      const idx = list.findIndex((x) => x.dividend_year === divYear && x.period === period);
      if (idx >= 0) list[idx] = row;
      else list.push(row);
      list.sort(compareDividendRowsDesc);
      store.dividends.set(sid, list.slice(0, 16));
      touchedIds.add(sid);
    }
    const toCommit = Array.from(touchedIds).flatMap((sid) => store.dividends.get(sid) ?? []);
    if (toCommit.length > 0) {
      store.db.upsertDividends(toCommit);
      console.log(`[TWSE Sync] Committed ${toCommit.length} dividend rows to twstock.sqlite`);
    }
  };

  const syncAnnualPricesTask = async (): Promise<void> => {
    const currentYear = new Date().getFullYear();
    const priorYear = currentYear - 1;
    const allListedIds = getTargetListedIds();
    const needIds = allListedIds.filter((sid) => {
      const rows = store.annualPrices.get(sid) ?? [];
      const hasPrior = rows.some((r) => r.year === priorYear && r.price_high > 0);
      const hasCur = rows.some((r) => r.year === currentYear && r.price_high > 0);
      return !(rows.length >= 6 && hasPrior && hasCur);
    });
    if (needIds.length === 0) return;

    let updatedStocks = 0;
    const yfRes = await fetchAnnualPricesViaYfinanceBatch(needIds, 8, {
      batchSize: 150,
      retries: 2,
      batchTimeoutMs: 120_000,
      signal: opts.signal,
      onBatch: (batchMap, meta) => {
        const toCommit: AnnualPriceRow[] = [];
        for (const [sid, incomingRows] of batchMap.entries()) {
          const finalList = mergeAnnualList(store.annualPrices.get(sid) ?? [], incomingRows);
          store.annualPrices.set(sid, finalList);
          toCommit.push(...finalList);
          updatedStocks += 1;
        }
        if (toCommit.length > 0) {
          store.db.upsertAnnualPrices(toCommit);
        }
        store.db.upsertSyncCheckpoint({
          run_key: 'bg_price_filler',
          status: 'running',
          phase: 'bg_annual_prices',
          phase_label: 'yfinance 批量年度股價同步',
          last_stock_id: meta.lastStockId,
          processed_count: updatedStocks,
          total_count: needIds.length,
          message: `第 ${meta.chunkIndex}/${meta.totalChunks} 批 · 已更新 ${updatedStocks}/${needIds.length} 檔`,
        });
        opts.onPriceProgress?.({
          phase: 'annual',
          chunkIndex: meta.chunkIndex,
          totalChunks: meta.totalChunks,
          processed: updatedStocks,
          total: needIds.length,
          lastStockId: meta.lastStockId,
        });
      },
    });

    if (updatedStocks > 0) {
      console.log(
        `[yfinance Sync] Committed annual prices for ${updatedStocks}/${needIds.length} stocks${
          yfRes.skippedIds.length > 0 ? ` (${yfRes.skippedIds.length} deferred for resume)` : ''
        }`
      );
    }
    if (!yfRes.available && yfRes.error) {
      throw new Error(yfRes.error);
    }
    if (yfRes.skippedIds.length > 0 && yfRes.error) {
      syncErrors.push(`yfinance_annual: ${yfRes.error}`);
    }
  };

  const syncUnifiedPricesTask = async (targetIds: string[]): Promise<void> => {
    if (targetIds.length === 0) return;
    let updatedLatest = 0;
    let updatedAnnual = 0;
    let processedCount = 0;

    const yfRes = await fetchUnifiedPricesViaYfinanceBatch(targetIds, 8, {
      batchSize: 150,
      retries: 2,
      batchTimeoutMs: 120_000,
      signal: opts.signal,
      onBatch: (batchMap, meta) => {
        const dailyToCommit: DailyBwibbuRow[] = [];
        const annualToCommit: AnnualPriceRow[] = [];

        for (const [sid, item] of batchMap.entries()) {
          processedCount += 1;
          if (item.latest) {
            dailyToCommit.push(commitLatestQuote(sid, item.latest));
            updatedLatest += 1;
          }
          if (item.annual.length > 0) {
            const finalList = mergeAnnualList(store.annualPrices.get(sid) ?? [], item.annual);
            store.annualPrices.set(sid, finalList);
            annualToCommit.push(...finalList);
            updatedAnnual += 1;
          }
        }
        if (dailyToCommit.length > 0) {
          store.db.upsertDailyBwibbu(dailyToCommit);
        }
        if (annualToCommit.length > 0) {
          store.db.upsertAnnualPrices(annualToCommit);
        }
        store.db.upsertSyncCheckpoint({
          run_key: 'yfinance_latest_prices',
          status: 'running',
          phase: 'unified_prices',
          phase_label: 'yfinance 整合批量股價同步',
          last_stock_id: meta.lastStockId,
          processed_count: updatedLatest,
          total_count: targetIds.length,
          success_count: updatedLatest,
          error_count: meta.missingIds.length,
          message: `第 ${meta.chunkIndex}/${meta.totalChunks} 批 · 收盤 ${updatedLatest} 檔 / 年度 ${updatedAnnual} 檔`,
        });
        opts.onPriceProgress?.({
          phase: 'unified',
          chunkIndex: meta.chunkIndex,
          totalChunks: meta.totalChunks,
          processed: processedCount,
          total: targetIds.length,
          lastStockId: meta.lastStockId,
        });
      },
    });

    if (!yfRes.available) {
      throw new Error(yfRes.error || 'yfinance 套件不可用');
    }

    if (updatedLatest > 0) {
      quoteSource = 'yfinance';
      quoteDate = store.refreshLastQuoteDate();
      criticalQuoteOk = true;
    } else if (store.dailyBwibbu.size > 0 && getTaipeiTodayDigits() <= normalizeDateDigits(store.refreshLastQuoteDate())) {
      quoteSource = 'yfinance';
      quoteDate = store.refreshLastQuoteDate();
      criticalQuoteOk = true;
    }

    console.log(
      `[yfinance Sync] Unified bulk pass committed latest=${updatedLatest}, annual=${updatedAnnual} (${yfRes.skippedIds.length} skipped)`
    );
    if (yfRes.skippedIds.length > 0 && yfRes.error) {
      syncErrors.push(`yfinance_unified: ${yfRes.error}`);
    }
  };

  let twseUnreachable = false;
  try {
    // Ensure company roster exists first on a fresh database so bulk yfinance has all .TW symbols
    if (store.companies.size === 0 && !isTwseBlocked()) {
      try {
        await syncCompaniesTask();
      } catch (compErr) {
        syncErrors.push(`t187ap03_L: ${compErr instanceof Error ? compErr.message : String(compErr)}`);
      }
    }

    // Decide between unified 1-pass bulk download (when many stocks need multi-year history) vs fast 10d latest + targeted annual
    const currentYear = new Date().getFullYear();
    const priorYear = currentYear - 1;
    const allListedIds = getTargetListedIds();
    const needAnnualCount =
      effectiveMode === 'full'
        ? allListedIds.filter((sid) => {
            const rows = store.annualPrices.get(sid) ?? [];
            const hasPrior = rows.some((r) => r.year === priorYear && r.price_high > 0);
            const hasCur = rows.some((r) => r.year === currentYear && r.price_high > 0);
            return !(rows.length >= 6 && hasPrior && hasCur);
          }).length
        : 0;

    const tasks: Array<{ name: string; run: () => Promise<void> }> = [];
    if (effectiveMode === 'full' && needAnnualCount >= 120) {
      tasks.push({ name: 'yfinance_unified', run: () => syncUnifiedPricesTask(allListedIds) });
    } else {
      tasks.push({ name: 'yfinance_daily', run: syncDailyQuotesTask });
      if (effectiveMode === 'full' && needAnnualCount > 0) {
        tasks.push({ name: 'yfinance_annual', run: syncAnnualPricesTask });
      }
    }

    // Fundamental disclosure endpoints still respect TWSE circuit breaker
    if (!isTwseBlocked()) {
      tasks.push({ name: 't187ap05_L', run: syncMonthlyRevenueTask });
      if (effectiveMode === 'full') {
        if (store.companies.size > 0) {
          tasks.push({ name: 't187ap03_L', run: syncCompaniesTask });
        }
        tasks.push(
          { name: 't187ap06_L', run: syncIncomeStatementsTask },
          { name: 't187ap07_L', run: syncBalanceSheetsTask },
          { name: 't187ap45_L', run: syncDividendsTask }
        );
      }
    } else {
      twseUnreachable = true;
    }

    if (tasks.length > 0) {
      const settled = await Promise.allSettled(tasks.map((t) => t.run()));
      for (let i = 0; i < settled.length; i++) {
        const res = settled[i];
        if (res.status === 'rejected') {
          const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
          syncErrors.push(`${tasks[i].name}: ${msg}`);
        }
      }
      if (isTwseBlocked()) {
        twseUnreachable = true;
      }
    }

    // Persist sync metadata immediately upon completion
    try {
      if (criticalQuoteOk) {
        store.lastSyncTime = nowTs;
        store.lastSyncMode = effectiveMode;
        store.db.setMeta('last_sync', nowTs);
        store.db.setMeta('last_sync_mode', effectiveMode);
        if (effectiveMode === 'full' && syncErrors.length === 0) {
          store.lastFullSyncTime = nowTs;
          store.db.setMeta('last_full_sync', nowTs);
        }
      }
    } catch (dbErr) {
      syncErrors.push(`sqlite_persist: ${(dbErr as Error).message}`);
    }

    store.refreshLastQuoteDate();
    store.bumpBenchmarkVersion();
    const walRes = store.db.checkpointWal();
    if (!walRes.ok) {
      console.warn('[TWSE Sync] WAL checkpoint warning:', walRes.error);
    }
    try {
      store.db.scheduleTextSnapshotExport(1500);
    } catch (snapErr) {
      console.warn('[DB Snapshot] Post-sync schedule warning:', (snapErr as Error).message);
    }
    if (syncErrors.length) {
      store.lastSyncError = syncErrors.join('; ');
      if (!twseUnreachable) {
        console.warn(`[TWSE Sync:${effectiveMode}] Partial errors:`, store.lastSyncError);
      }
    } else {
      console.log(
        `[TWSE Sync:${effectiveMode}] Completed cleanly (quotes=${store.dailyBwibbu.size}, quote_date=${quoteDate || store.lastQuoteDate}, source=${quoteSource})`
      );
    }
  } catch (e) {
    store.lastSyncError = (e as Error).message;
  } finally {
    store.isSyncing = false;
    activeSyncMode = null;
  }

  const status = store.getDbStatus();
  status.sync_mode = effectiveMode;
  status.quote_source = quoteSource || null;
  status.critical_quote_ok = criticalQuoteOk;
  if (twseUnreachable) {
    status.twse_unreachable = true;
  }
  status.errors = syncErrors;
  if (store.lastSyncError) {
    status.last_sync_error = store.lastSyncError;
  }
  resolveRun(status);
  activeSyncPromise = null;
  return status;
}

export async function syncAllTwseData(
  opts: {
    waitForExisting?: boolean;
    signal?: AbortSignal;
    onPriceProgress?: (info: SyncPriceProgressInfo) => void;
  } = {}
): Promise<Record<string, unknown>> {
  return syncTwseData('full', opts);
}
