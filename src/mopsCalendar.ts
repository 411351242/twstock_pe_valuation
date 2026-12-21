import type { CompanyRow } from './store.js';

export interface CompanyFilingProfile {
  is_financial: boolean;
  is_financial_holding: boolean;
  is_ky_stock: boolean;
  is_large_capital: boolean;
}

export type QuarterFilingPhase = 'not_open' | 'in_window' | 'past_deadline';

export interface QuarterFilingSchedule {
  year: number;
  quarter: number;
  window_start: string; // YYYY-MM-DD (Taipei)
  deadline: string; // YYYY-MM-DD (Taipei)
  phase: QuarterFilingPhase;
  rule_label: string;
}

export interface FilingSeasonStatus {
  taipei_date: string;
  in_filing_season: boolean;
  season_label: string;
  recommended_full_sync_interval_days: number;
  latest_passed_deadline: string | null;
}

const TEN_BILLION_NTD = 10_000_000_000;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function getTaipeiDateParts(now = new Date()): {
  year: number;
  month: number;
  day: number;
  ymd: string;
} {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const ymd = fmt.format(now); // YYYY-MM-DD
  const [yStr, mStr, dStr] = ymd.split('-');
  return {
    year: Number(yStr),
    month: Number(mStr),
    day: Number(dStr),
    ymd,
  };
}

/**
 * 依據公司基本資料判定台灣財報申報適用身分類別：
 * - 金控公司：Q1 補正至 5/30、Q3 補正至 11/29、Q2 至 8/31、年報 75 日內
 * - 金融業（金控、銀行、票券、保險、證券、期貨）：Q2 至 8/31、年報 75 日內
 * - 第一上市櫃（KY 股）：Q2 至 8/31
 * - 實收資本額達 100 億元以上：年報 75 日內（平年 3/16、閏年 3/15）
 */
export function classifyCompanyFilingProfile(
  company?: Partial<CompanyRow> | null
): CompanyFilingProfile {
  if (!company) {
    return {
      is_financial: false,
      is_financial_holding: false,
      is_ky_stock: false,
      is_large_capital: false,
    };
  }

  const indCode = String(company.industry_code ?? company.ind_code ?? '')
    .trim()
    .padStart(2, '0');
  const indName = String(company.industry_name ?? company.ind_name ?? '').trim();
  const fullName = String(company.company_name ?? '').trim();
  const shortName = String(company.short_name ?? '').trim();
  const paidCapital = Number(company.paid_capital ?? 0);

  const isFinancialHolding =
    (indCode === '17' || /金融|金控/.test(indName) || /金融控股/.test(fullName)) &&
    (/金融控股/.test(fullName) ||
      /金控/.test(fullName) ||
      /金控/.test(shortName) ||
      (indCode === '17' && shortName.endsWith('金')));

  const isFinancial =
    isFinancialHolding ||
    indCode === '17' ||
    /金融|保險|金控|銀行|證券|票券|期貨/.test(indName) ||
    /金融控股|商業銀行|銀行股份|證券股份|期貨股份|票券金融|產物保險|人壽保險|再保險/.test(fullName);

  const isKyStock = /-KY/i.test(shortName) || /-KY/i.test(fullName);
  const isLargeCapital = Number.isFinite(paidCapital) && paidCapital >= TEN_BILLION_NTD;

  return {
    is_financial: isFinancial,
    is_financial_holding: isFinancialHolding,
    is_ky_stock: isKyStock,
    is_large_capital: isLargeCapital,
  };
}

export function getQuarterFilingSchedule(
  fiscalYear: number,
  quarter: number,
  profile: CompanyFilingProfile,
  now = new Date()
): QuarterFilingSchedule {
  const { ymd: today } = getTaipeiDateParts(now);
  let windowStart: string;
  let deadline: string;
  let ruleLabel: string;

  if (quarter === 1) {
    windowStart = `${fiscalYear}-05-01`;
    if (profile.is_financial_holding) {
      deadline = `${fiscalYear}-05-30`;
      ruleLabel = '金控 Q1 展延 (5/30)';
    } else {
      deadline = `${fiscalYear}-05-15`;
      ruleLabel = '一般 Q1 (5/15)';
    }
  } else if (quarter === 2) {
    windowStart = `${fiscalYear}-08-01`;
    if (profile.is_financial || profile.is_ky_stock) {
      deadline = `${fiscalYear}-08-31`;
      ruleLabel = profile.is_ky_stock ? 'KY股 Q2 展延 (8/31)' : '金融業 Q2 展延 (8/31)';
    } else {
      deadline = `${fiscalYear}-08-14`;
      ruleLabel = '一般 Q2 (8/14)';
    }
  } else if (quarter === 3) {
    windowStart = `${fiscalYear}-11-01`;
    if (profile.is_financial_holding) {
      deadline = `${fiscalYear}-11-29`;
      ruleLabel = '金控 Q3 展延 (11/29)';
    } else {
      deadline = `${fiscalYear}-11-14`;
      ruleLabel = '一般 Q3 (11/14)';
    }
  } else {
    const filingYear = fiscalYear + 1;
    windowStart = `${filingYear}-03-01`;
    if (profile.is_large_capital || profile.is_financial) {
      const dayStr = isLeapYear(filingYear) ? '15' : '16';
      deadline = `${filingYear}-03-${dayStr}`;
      ruleLabel = profile.is_financial
        ? `金融業年報 75 日 (3/${dayStr})`
        : `百億資本額年報 75 日 (3/${dayStr})`;
    } else {
      deadline = `${filingYear}-03-31`;
      ruleLabel = '一般年報 (3/31)';
    }
  }

  let phase: QuarterFilingPhase;
  if (today > deadline) {
    phase = 'past_deadline';
  } else if (today >= windowStart) {
    phase = 'in_window';
  } else {
    phase = 'not_open';
  }

  return {
    year: fiscalYear,
    quarter,
    window_start: windowStart,
    deadline,
    phase,
    rule_label: ruleLabel,
  };
}

function getChronologicalQuartersDescending(startYear: number, totalCount: number): Array<{ year: number; quarter: number }> {
  const out: Array<{ year: number; quarter: number }> = [];
  let y = startYear;
  let q = 4;
  for (let i = 0; i < totalCount; i++) {
    out.push({ year: y, quarter: q });
    q -= 1;
    if (q < 1) {
      q = 4;
      y -= 1;
    }
  }
  return out;
}

/**
 * 依據台灣法定期限推算「該公司目前已過截止日、理應公告之最新季度」：
 * 若未傳入 company 則採用一般上市櫃公司標準期限。
 */
export function getExpectedLatestMopsQuarterForCompany(
  now = new Date(),
  company?: Partial<CompanyRow> | null
): { year: number; quarter: number } {
  const { year: calYear } = getTaipeiDateParts(now);
  const profile = classifyCompanyFilingProfile(company);
  const candidates = getChronologicalQuartersDescending(calYear, 12);

  for (const cand of candidates) {
    const sched = getQuarterFilingSchedule(cand.year, cand.quarter, profile, now);
    if (sched.phase === 'past_deadline') {
      return { year: cand.year, quarter: cand.quarter };
    }
  }
  return { year: calYear - 1, quarter: 3 };
}

/**
 * 取得該公司最近 count 季（包含「已過截止日」與「申報視窗中」可預先試抓之季度）。
 */
export function getCandidateQuartersForCompany(
  count = 8,
  now = new Date(),
  company?: Partial<CompanyRow> | null
): QuarterFilingSchedule[] {
  const { year: calYear } = getTaipeiDateParts(now);
  const profile = classifyCompanyFilingProfile(company);
  const allQuarters = getChronologicalQuartersDescending(calYear, count + 8);
  const active: QuarterFilingSchedule[] = [];

  for (const cand of allQuarters) {
    const sched = getQuarterFilingSchedule(cand.year, cand.quarter, profile, now);
    if (sched.phase === 'past_deadline' || sched.phase === 'in_window') {
      active.push(sched);
      if (active.length >= count) break;
    }
  }

  return active;
}

function getAllStatutoryDeadlinesForYear(calYear: number): Array<{ date: string; label: string }> {
  const d75 = isLeapYear(calYear) ? '15' : '16';
  return [
    { date: `${calYear}-03-${d75}`, label: `年報 75 日截止 (3/${d75})` },
    { date: `${calYear}-03-31`, label: '一般年報截止 (3/31)' },
    { date: `${calYear}-05-15`, label: '一般 Q1 截止 (5/15)' },
    { date: `${calYear}-05-30`, label: '金控 Q1 補正截止 (5/30)' },
    { date: `${calYear}-08-14`, label: '一般 Q2 截止 (8/14)' },
    { date: `${calYear}-08-31`, label: '金融與 KY 股 Q2 截止 (8/31)' },
    { date: `${calYear}-11-14`, label: '一般 Q3 截止 (11/14)' },
    { date: `${calYear}-11-29`, label: '金控 Q3 補正截止 (11/29)' },
  ];
}

/**
 * 判斷目前台北日期是否處於台灣財報申報旺季（含截止日後數日緩衝）：
 * - 年報期：03-01 ~ 04-07
 * - Q1 期：05-01 ~ 06-05
 * - Q2 期：08-01 ~ 09-05
 * - Q3 期：11-01 ~ 12-05
 * 旺季建議每 2 天執行一次 TWSE 完整同步，非財報季放寬至每 14 天。
 */
export function getFilingSeasonStatus(now = new Date()): FilingSeasonStatus {
  const { year, month, day, ymd } = getTaipeiDateParts(now);
  const mmdd = month * 100 + day;

  let inSeason = false;
  let seasonLabel = '非財報申報期（輕量日行情模式）';

  if (mmdd >= 301 && mmdd <= 407) {
    inSeason = true;
    seasonLabel = '年度財報 (Q4) 申報期';
  } else if (mmdd >= 501 && mmdd <= 605) {
    inSeason = true;
    seasonLabel = '第一季 (Q1) 財報申報期';
  } else if (mmdd >= 801 && mmdd <= 905) {
    inSeason = true;
    seasonLabel = '第二季 (Q2) 財報申報期';
  } else if (mmdd >= 1101 && mmdd <= 1205) {
    inSeason = true;
    seasonLabel = '第三季 (Q3) 財報申報期';
  }

  const allDeadlines = [
    ...getAllStatutoryDeadlinesForYear(year - 1),
    ...getAllStatutoryDeadlinesForYear(year),
  ].sort((a, b) => a.date.localeCompare(b.date));

  let latestPassed: string | null = null;
  for (const item of allDeadlines) {
    if (ymd > item.date) {
      latestPassed = item.date;
    }
  }

  return {
    taipei_date: ymd,
    in_filing_season: inSeason,
    season_label: seasonLabel,
    recommended_full_sync_interval_days: inSeason ? 2 : 14,
    latest_passed_deadline: latestPassed,
  };
}

/**
 * 檢查自上次完整同步以來，是否剛好跨過任何一個法定財報截止日（台北時間 24:00）。
 */
export function hasCrossedStatutoryDeadlineSince(lastSyncMs: number, nowMs = Date.now()): boolean {
  if (!Number.isFinite(lastSyncMs) || lastSyncMs <= 0) return true;
  const { year } = getTaipeiDateParts(new Date(nowMs));
  const deadlines = [
    ...getAllStatutoryDeadlinesForYear(year - 1),
    ...getAllStatutoryDeadlinesForYear(year),
  ];

  for (const item of deadlines) {
    const passedAtMs = Date.parse(`${item.date}T23:59:59+08:00`) + 1000;
    if (lastSyncMs < passedAtMs && nowMs >= passedAtMs) {
      return true;
    }
  }
  return false;
}
