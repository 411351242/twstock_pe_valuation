import { fetchWithRetry } from './httpClient.js';
import {
  getCandidateQuartersForCompany,
  getExpectedLatestMopsQuarterForCompany,
  QuarterFilingSchedule,
} from './mopsCalendar.js';
import {
  BalanceSheetRow,
  CompanyRow,
  IncomeStatementRow,
  MopsReportRow,
  store,
} from './store.js';

interface ParsedIxTag {
  name: string;
  ctx: string;
  sign: string;
  scale: string;
  valText: string;
}

function parseIxNumber(tag: ParsedIxTag): number | null {
  let s = tag.valText.replace(/,/g, '').replace(/\s+/g, '').trim();
  if (!s || s === '-' || s === '—') return null;
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  }
  const num = Number(s);
  if (!Number.isFinite(num)) return null;
  if (tag.sign === '-') negative = !negative;
  return negative ? -num : num;
}

function getQuarterDates(year: number, quarter: number): {
  qStart: string;
  qEnd: string;
  ytdStart: string;
} {
  const y = String(year);
  const ytdStart = `${y}0101`;
  switch (quarter) {
    case 1:
      return { qStart: `${y}0101`, qEnd: `${y}0331`, ytdStart };
    case 2:
      return { qStart: `${y}0401`, qEnd: `${y}0630`, ytdStart };
    case 3:
      return { qStart: `${y}0701`, qEnd: `${y}0930`, ytdStart };
    default:
      return { qStart: `${y}0101`, qEnd: `${y}1231`, ytdStart };
  }
}

function parseAuditorOpinion(html: string): { opinion: string; isUnqualified: number } {
  const compact = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, '');
  if (compact.includes('否定意見') || compact.includes('否定結論')) {
    return { opinion: '否定意見', isUnqualified: 0 };
  }
  if (compact.includes('無法表示意見') || compact.includes('無法表示結論')) {
    return { opinion: '無法表示意見', isUnqualified: 0 };
  }
  if (compact.includes('修正式無保留意見') || compact.includes('修正式無保留結論')) {
    return { opinion: '修正式無保留意見', isUnqualified: 1 };
  }
  if (compact.includes('無保留意見') || compact.includes('無保留結論')) {
    return { opinion: '無保留意見', isUnqualified: 1 };
  }
  if (compact.includes('保留意見') || compact.includes('保留結論')) {
    return { opinion: '保留意見', isUnqualified: 0 };
  }
  return { opinion: '無保留意見(核閱)', isUnqualified: 1 };
}

export function parseMopsIxbmlHtml(
  html: string,
  stockId: string,
  year: number,
  quarter: number
): MopsReportRow | null {
  const matches = Array.from(
    html.matchAll(/<ix:nonFraction\s+([^>]*)>([\s\S]*?)<\/ix:nonFraction>/gi)
  );
  if (matches.length < 10) return null;

  const tags: ParsedIxTag[] = matches.map((m) => ({
    name: m[1].match(/name="([^"]+)"/)?.[1] || '',
    ctx: m[1].match(/contextRef="([^"]+)"/)?.[1] || '',
    sign: m[1].match(/sign="([^"]+)"/)?.[1] || '',
    scale: m[1].match(/scale="([^"]+)"/)?.[1] || '0',
    valText: m[2].replace(/<[^>]+>/g, '').trim(),
  }));

  const { qStart, qEnd, ytdStart } = getQuarterDates(year, quarter);
  const asOfCtx = `AsOf${qEnd}`;
  const isSingleCtx = `From${qStart}To${qEnd}`;
  const ytdCtx = `From${ytdStart}To${qEnd}`;

  const lookup = (ctxCandidates: string[], tagNames: string[]): number | null => {
    for (const ctx of ctxCandidates) {
      for (const name of tagNames) {
        const hit = tags.find((t) => t.ctx === ctx && t.name === name);
        if (hit) {
          const n = parseIxNumber(hit);
          if (n !== null) return n;
        }
      }
    }
    return null;
  };

  // Income Statement (prefer single-quarter context for Q2/Q3; YTD for Q1 & Q4)
  const isCtxOrder = quarter === 2 || quarter === 3 ? [isSingleCtx, ytdCtx] : [ytdCtx, isSingleCtx];

  const revenue = lookup(isCtxOrder, [
    'ifrs-full:Revenue',
    'tifrs-bsci-ci:OperatingRevenue',
    'tifrs-bsci-fh:NetRevenue',
    'tifrs-bsci-basi:NetRevenue',
  ]);
  const grossProfit = lookup(isCtxOrder, [
    'tifrs-bsci-ci:GrossProfitLossFromOperations',
    'ifrs-full:GrossProfit',
  ]);
  const sellingExpenses = lookup(isCtxOrder, [
    'ifrs-full:SellingExpense',
    'ifrs-full:DistributionCosts',
    'tifrs-bsci-ci:SellingExpenses',
  ]);
  const adminExpenses = lookup(isCtxOrder, [
    'ifrs-full:AdministrativeExpense',
    'tifrs-bsci-ci:AdministrativeExpenses',
  ]);
  const rdExpenses = lookup(isCtxOrder, [
    'ifrs-full:ResearchAndDevelopmentExpense',
    'tifrs-bsci-ci:ResearchAndDevelopmentExpenses',
  ]);
  let operatingExpenses = lookup(isCtxOrder, [
    'ifrs-full:OperatingExpense',
    'tifrs-bsci-ci:OperatingExpenses',
  ]);
  const operatingProfit = lookup(isCtxOrder, [
    'ifrs-full:ProfitLossFromOperatingActivities',
    'tifrs-bsci-ci:OperatingIncomeLoss',
  ]);
  if (operatingExpenses === null) {
    const parts = [sellingExpenses, adminExpenses, rdExpenses].filter((v): v is number => v !== null);
    if (parts.length > 0) {
      operatingExpenses = parts.reduce((a, b) => a + b, 0);
    } else if (grossProfit !== null && operatingProfit !== null) {
      operatingExpenses = grossProfit - operatingProfit;
    }
  }
  let nonOp = lookup(isCtxOrder, [
    'tifrs-bsci-ci:NonoperatingIncomeAndExpenses',
    'ifrs-full:NonoperatingIncomeAndExpenses',
  ]);
  let pretaxIncome = lookup(isCtxOrder, [
    'ifrs-full:ProfitLossBeforeTax',
    'tifrs-SCF:ProfitLossBeforeTax',
    'tifrs-bsci-ci:ProfitLossFromContinuingOperationsBeforeTax',
  ]);
  if (pretaxIncome === null && operatingProfit !== null && nonOp !== null) {
    pretaxIncome = operatingProfit + nonOp;
  }
  if (nonOp === null && pretaxIncome !== null && operatingProfit !== null) {
    nonOp = pretaxIncome - operatingProfit;
  }
  const netIncome = lookup(isCtxOrder, [
    'ifrs-full:ProfitLossAttributableToOwnersOfParent',
    'ifrs-full:ProfitLoss',
    'ifrs-full:ProfitLossFromContinuingOperations',
  ]);

  let epsBasic: number | null = null;
  for (const ctx of isCtxOrder) {
    const epsTag = tags.find(
      (t) =>
        t.ctx === ctx &&
        (t.name === 'ifrs-full:BasicEarningsLossPerShare' ||
          t.name === 'tifrs-bsci-ci:BasicEarningsLossPerShareFromContinuingOperations')
    );
    if (epsTag) {
      epsBasic = parseIxNumber(epsTag);
      if (epsBasic !== null) break;
    }
  }

  // Balance Sheet (point-in-time AsOf qEnd)
  const bsCtxOrder = [asOfCtx, `${asOfCtx}_Total`];
  const totalAssets = lookup(bsCtxOrder, ['ifrs-full:Assets']);
  const currentAssets = lookup(bsCtxOrder, ['ifrs-full:CurrentAssets']);
  const totalLiabilities = lookup(bsCtxOrder, ['ifrs-full:Liabilities']);
  const currentLiabilities = lookup(bsCtxOrder, ['ifrs-full:CurrentLiabilities']);
  const totalEquity = lookup(bsCtxOrder, [
    'ifrs-full:EquityAttributableToOwnersOfParent',
    'ifrs-full:Equity',
  ]);
  const cashAndEquiv = lookup(bsCtxOrder, ['ifrs-full:CashAndCashEquivalents']);
  const inventories = lookup(bsCtxOrder, ['ifrs-full:Inventories']);
  const accountsReceivable = lookup(bsCtxOrder, [
    'tifrs-bsci-ci:AccountsReceivableNet',
    'ifrs-full:CurrentTradeReceivables',
    'tifrs-notes:TotalTradeAndOtherReceivables',
  ]);
  const accountsPayable = lookup(bsCtxOrder, [
    'ifrs-full:TradeAndOtherCurrentPayablesToTradeSuppliers',
    'tifrs-bsci-ci:AccountsPayable',
    'ifrs-full:CurrentTradePayables',
  ]);
  const bsBadDebtRaw = lookup(bsCtxOrder, [
    'ifrs-full:AllowanceAccountForCreditLossesTradeReceivables',
    'tifrs-notes:AllowanceForBadDebts',
    'ifrs-full:AllowanceForDoubtfulAccounts',
  ]);
  const fixedAssets = lookup(bsCtxOrder, ['ifrs-full:PropertyPlantAndEquipment']);
  const shareCapital = lookup(bsCtxOrder, ['ifrs-full:IssuedCapital']);

  // Cash Flow Statement (YTD cumulative From YYYY0101 To qEnd)
  const cfCtxOrder = [ytdCtx, isSingleCtx];
  const cfo = lookup(cfCtxOrder, ['ifrs-full:CashFlowsFromUsedInOperatingActivities']);
  const cfi = lookup(cfCtxOrder, [
    'tifrs-SCF:NetCashFlowsFromUsedInInvestingActivities',
    'ifrs-full:CashFlowsFromUsedInInvestingActivities',
  ]);
  const cff = lookup(cfCtxOrder, [
    'tifrs-SCF:CashFlowsFromUsedInFinancingActivities',
    'ifrs-full:CashFlowsFromUsedInFinancingActivities',
  ]);
  const ppePurchase = lookup(cfCtxOrder, [
    'ifrs-full:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities',
  ]);
  const capex = ppePurchase !== null ? Math.abs(ppePurchase) : null;
  const fcf = cfo !== null && capex !== null ? cfo - capex : null;

  // 備抵呆帳 / 預期信用減損：優先非零資產負債表備抵呆帳；其次損益表單季信用減損；再次現金流量表 YTD 呆帳提列/迴轉
  let badDebtAllowance: number | null = null;
  let badDebtIsFlow = 0;
  if (bsBadDebtRaw !== null && bsBadDebtRaw > 0) {
    badDebtAllowance = bsBadDebtRaw;
    badDebtIsFlow = 0;
  } else {
    const isBadDebt = lookup(isCtxOrder, [
      'ifrs-full:ImpairmentLossReversalOfImpairmentLossDeterminedInAccordanceWithIFRS9',
      'tifrs-bsci-ci:ExpectedCreditLossGain',
    ]);
    if (isBadDebt !== null) {
      badDebtAllowance = isBadDebt;
      badDebtIsFlow = 1;
    } else {
      const scfBadDebt = lookup(cfCtxOrder, [
        'tifrs-SCF:ProvisionReversalOfProvisionForBadDebtExpense',
        'tifrs-notes:ProvisionForImpairmentLoss',
        'tifrs-notes:ReversalOfImpairmentLossImpairmentLossRecognisedInProfitOrLossFinancialAssets_n',
      ]);
      if (scfBadDebt !== null) {
        badDebtAllowance = scfBadDebt;
        badDebtIsFlow = 2;
      } else if (bsBadDebtRaw !== null) {
        badDebtAllowance = bsBadDebtRaw;
        badDebtIsFlow = 0;
      }
    }
  }

  if (revenue === null && totalAssets === null && netIncome === null) {
    return null;
  }

  const { opinion, isUnqualified } = parseAuditorOpinion(html);

  return {
    stock_id: stockId,
    year,
    quarter,
    revenue,
    gross_profit: grossProfit,
    operating_profit: operatingProfit,
    net_income: netIncome,
    eps_basic: epsBasic,
    operating_expenses: operatingExpenses,
    selling_expenses: sellingExpenses,
    rd_expenses: rdExpenses,
    non_op_income_expenses: nonOp,
    pretax_income: pretaxIncome,
    total_assets: totalAssets,
    total_liabilities: totalLiabilities,
    total_equity: totalEquity,
    current_assets: currentAssets,
    current_liabilities: currentLiabilities,
    cash_and_equivalents: cashAndEquiv,
    inventories,
    accounts_receivable: accountsReceivable,
    accounts_payable: accountsPayable,
    bad_debt_allowance: badDebtAllowance,
    bad_debt_is_flow: badDebtIsFlow,
    fixed_assets: fixedAssets,
    share_capital: shareCapital,
    cfo,
    cfi,
    cff,
    capex,
    fcf,
    auditor_opinion: opinion,
    is_unqualified_opinion: isUnqualified,
    is_estimated: false,
    data_source: 'mops_ixbrl',
    updated_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
  };
}

export async function fetchMopsReportForQuarter(
  stockId: string,
  year: number,
  quarter: number
): Promise<MopsReportRow | null> {
  const sid = stockId.trim();
  for (const reportId of ['C', 'A']) {
    const url = `https://mopsov.twse.com.tw/server-java/t164sb01?step=1&CO_ID=${encodeURIComponent(
      sid
    )}&SYEAR=${year}&SSEASON=${quarter}&REPORT_ID=${reportId}`;
    try {
      const resp = await fetchWithRetry(
        url,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) StockValuationBot/1.0',
          },
        },
        { timeoutMs: 12000, retries: 2, baseDelayMs: 500 }
      );
      if (!resp.ok) continue;
      const buf = await resp.arrayBuffer();
      const html = new TextDecoder('big5').decode(buf);
      if (!html.includes('ix:nonFraction')) continue;
      const parsed = parseMopsIxbmlHtml(html, sid, year, quarter);
      if (parsed) return parsed;
    } catch {
      // try fallback reportId or return null
    }
  }
  return null;
}

/**
 * 依據台灣公開發行公司財報法定期限推算「該公司目前已過截止日、理應公告之最新季度」：
 * 若傳入 company，將依金控（5/30、11/29）、金融/KY 股（8/31）及百億資本額/金融（年報 75 日：平年 3/16、閏年 3/15）精準判定。
 */
export function getExpectedLatestMopsQuarter(
  now = new Date(),
  company?: Partial<CompanyRow> | null
): { year: number; quarter: number } {
  return getExpectedLatestMopsQuarterForCompany(now, company);
}

export function hasFreshLatestMopsQuarter(
  reports: MopsReportRow[],
  targetQuarters = 4,
  now = new Date(),
  company?: Partial<CompanyRow> | null
): boolean {
  const real = reports.filter((r) => !r.is_estimated);
  const minCount = Math.max(1, Math.min(4, targetQuarters));
  if (real.length < minCount) return false;
  const expected = getExpectedLatestMopsQuarter(now, company);
  return real.some((r) => r.year === expected.year && r.quarter === expected.quarter);
}

export function getRecentCandidateQuarters(
  count = 8,
  now = new Date(),
  company?: Partial<CompanyRow> | null
): { year: number; quarter: number }[] {
  return getCandidateQuartersForCompany(count, now, company).map(({ year, quarter }) => ({
    year,
    quarter,
  }));
}

export const getCandidateQuarters = getRecentCandidateQuarters;

const MOPS_OPTIONAL_NUMERIC_FIELDS: Array<keyof MopsReportRow> = [
  'revenue',
  'gross_profit',
  'operating_profit',
  'net_income',
  'eps_basic',
  'operating_expenses',
  'selling_expenses',
  'rd_expenses',
  'non_op_income_expenses',
  'pretax_income',
  'total_assets',
  'total_liabilities',
  'total_equity',
  'current_assets',
  'current_liabilities',
  'cash_and_equivalents',
  'inventories',
  'accounts_receivable',
  'accounts_payable',
  'bad_debt_allowance',
  'fixed_assets',
  'share_capital',
  'cfo',
  'cfi',
  'cff',
  'capex',
  'fcf',
];

/**
 * 非破壞性合併兩筆同公司同季別之 MOPS 財報資料：
 * - mops_ixbrl（單股完整 iXBRL 解析，含研發/推銷費用、存貨、應收/應付帳款、CapEx）永遠優先保留精細欄位，不被 mops_summary 或 finmind 的 null 覆蓋。
 * - 若既有僅為推估值或較粗略來源，則以新來源補齊並保留雙方非 null 欄位。
 */
export function mergeMopsReportPreferRicher(
  existing: MopsReportRow | undefined,
  incoming: MopsReportRow
): MopsReportRow {
  if (!existing || existing.is_estimated) {
    return incoming;
  }

  const existingIsIxbrl = existing.data_source === 'mops_ixbrl';
  const incomingIsIxbrl = incoming.data_source === 'mops_ixbrl';
  const preferExisting = existingIsIxbrl && !incomingIsIxbrl;

  const primary = preferExisting ? existing : incoming;
  const secondary = preferExisting ? incoming : existing;
  const merged: MopsReportRow = { ...primary };

  for (const field of MOPS_OPTIONAL_NUMERIC_FIELDS) {
    const pVal = primary[field];
    const sVal = secondary[field];
    if ((pVal === null || pVal === undefined) && sVal !== null && sVal !== undefined) {
      (merged as unknown as Record<string, unknown>)[field] = sVal;
    }
  }

  if (
    merged.bad_debt_allowance !== null &&
    merged.bad_debt_allowance !== undefined &&
    (primary.bad_debt_allowance === null || primary.bad_debt_allowance === undefined)
  ) {
    merged.bad_debt_is_flow = secondary.bad_debt_is_flow ?? 0;
  }

  if (merged.fcf === null && merged.cfo !== null && merged.capex !== null) {
    merged.fcf = Number(merged.cfo) - Number(merged.capex);
  }

  if (existingIsIxbrl || incomingIsIxbrl) {
    merged.data_source = 'mops_ixbrl';
    merged.auditor_opinion = existingIsIxbrl
      ? existing.auditor_opinion
      : incoming.auditor_opinion;
    merged.is_unqualified_opinion = existingIsIxbrl
      ? existing.is_unqualified_opinion
      : incoming.is_unqualified_opinion;
  }

  return merged;
}

export function upsertMopsReportsBatchIntoStore(rows: MopsReportRow[]): void {
  if (!rows.length) return;
  const mopsToPersist: MopsReportRow[] = [];
  const incToPersist: IncomeStatementRow[] = [];
  const bsToPersist: BalanceSheetRow[] = [];

  for (const rawRow of rows) {
    const sid = rawRow.stock_id;
    const existingList = [...(store.mopsReports.get(sid) ?? [])];
    const idx = existingList.findIndex(
      (r) => r.year === rawRow.year && r.quarter === rawRow.quarter
    );
    const mergedRow = mergeMopsReportPreferRicher(
      idx >= 0 ? existingList[idx] : undefined,
      rawRow
    );

    if (idx >= 0) existingList[idx] = mergedRow;
    else existingList.push(mergedRow);
    existingList.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
    store.mopsReports.set(sid, existingList.slice(0, 28));
    mopsToPersist.push(mergedRow);

    if (mergedRow.revenue !== null && mergedRow.net_income !== null) {
      const incList = [...(store.incomeStatements.get(sid) ?? [])];
      const iIdx = incList.findIndex(
        (r) => r.year === mergedRow.year && r.quarter === mergedRow.quarter
      );
      const compName = store.companies.get(sid)?.short_name || '';
      const incRow: IncomeStatementRow = {
        stock_id: sid,
        year: mergedRow.year,
        quarter: mergedRow.quarter,
        company_name: compName,
        revenue: Number(mergedRow.revenue ?? 0),
        net_income: Number(mergedRow.net_income ?? 0),
        eps_basic: Number(mergedRow.eps_basic ?? 0),
        operating_profit: Number(mergedRow.operating_profit ?? 0),
        updated_at: mergedRow.updated_at,
      };
      if (iIdx >= 0) incList[iIdx] = incRow;
      else incList.push(incRow);
      incList.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
      store.incomeStatements.set(sid, incList.slice(0, 28));
      incToPersist.push(incRow);
    }

    if (mergedRow.total_assets !== null) {
      const bsList = [...(store.balanceSheets.get(sid) ?? [])];
      const bIdx = bsList.findIndex(
        (r) => r.year === mergedRow.year && r.quarter === mergedRow.quarter
      );
      const totA = mergedRow.total_assets;
      const totL = mergedRow.total_liabilities;
      const debtRatio =
        totA && totL !== null && totA > 0 ? Math.round((totL / totA) * 10000) / 100 : null;
      const bsRow: BalanceSheetRow = {
        stock_id: sid,
        year: mergedRow.year,
        quarter: mergedRow.quarter,
        date_str: `${mergedRow.year}Q${mergedRow.quarter}`,
        total_assets: mergedRow.total_assets,
        current_assets: mergedRow.current_assets,
        non_current_assets:
          mergedRow.total_assets !== null && mergedRow.current_assets !== null
            ? mergedRow.total_assets - mergedRow.current_assets
            : null,
        total_liab: mergedRow.total_liabilities,
        current_liab: mergedRow.current_liabilities,
        non_current_liab:
          mergedRow.total_liabilities !== null && mergedRow.current_liabilities !== null
            ? mergedRow.total_liabilities - mergedRow.current_liabilities
            : null,
        total_equity: mergedRow.total_equity,
        stock_capital: mergedRow.share_capital,
        retained_earnings: null,
        nav_per_share: null,
        debt_ratio: debtRatio,
        updated_at: mergedRow.updated_at,
      };
      if (bIdx >= 0) bsList[bIdx] = bsRow;
      else bsList.push(bsRow);
      bsList.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
      store.balanceSheets.set(sid, bsList.slice(0, 28));
      bsToPersist.push(bsRow);
    }
  }

  store.bumpBenchmarkVersion();
  try {
    if (mopsToPersist.length) store.db.upsertMopsReports(mopsToPersist);
    if (incToPersist.length) store.db.upsertIncomeStatements(incToPersist);
    if (bsToPersist.length) store.db.upsertBalanceSheets(bsToPersist);
  } catch (err) {
    console.warn('[DB] Failed to persist MOPS batch:', (err as Error).message);
  }
}

export function upsertMopsReportIntoStore(row: MopsReportRow): void {
  upsertMopsReportsBatchIntoStore([row]);
}

export function isMopsRowUpgraded(
  row: MopsReportRow,
  requireIxbrlDetails = false
): boolean {
  if (row.is_estimated) return false;
  if (requireIxbrlDetails) {
    return row.data_source === 'mops_ixbrl' || row.data_source === 'finmind_statements';
  }
  if (row.data_source === 'finmind_statements' || row.data_source === 'mops_summary') {
    return true;
  }
  return (
    (row.pretax_income !== null && row.pretax_income !== undefined) ||
    (row.selling_expenses !== null && row.selling_expenses !== undefined) ||
    (row.rd_expenses !== null && row.rd_expenses !== undefined)
  );
}

export interface StockMopsNeedEvaluation {
  overdue_quarters: QuarterFilingSchedule[];
  overdue_upgrade_quarters: QuarterFilingSchedule[];
  in_window_quarters: QuarterFilingSchedule[];
  needs_overdue_sync: boolean;
  needs_in_window_probe: boolean;
  needs_upgrade: boolean;
}

export function evaluateStockMopsNeed(
  _stockId: string,
  reports: MopsReportRow[],
  targetQuarters = 18,
  now = new Date(),
  company?: Partial<CompanyRow> | null,
  requireIxbrlDetails = false
): StockMopsNeedEvaluation {
  const candidates = getCandidateQuartersForCompany(targetQuarters, now, company);
  const overdue: QuarterFilingSchedule[] = [];
  const overdueUpgrade: QuarterFilingSchedule[] = [];
  const inWindow: QuarterFilingSchedule[] = [];

  for (const cand of candidates) {
    const hit = reports.find(
      (r) => r.year === cand.year && r.quarter === cand.quarter && !r.is_estimated
    );
    if (hit && isMopsRowUpgraded(hit, requireIxbrlDetails)) continue;

    if (cand.phase === 'past_deadline') {
      if (!hit) {
        overdue.push(cand);
      } else {
        overdueUpgrade.push(cand);
      }
    } else if (cand.phase === 'in_window') {
      if (!hit) {
        inWindow.push(cand);
      }
    }
  }

  return {
    overdue_quarters: overdue,
    overdue_upgrade_quarters: overdueUpgrade,
    in_window_quarters: inWindow,
    needs_overdue_sync: overdue.length > 0,
    needs_in_window_probe: inWindow.length > 0,
    needs_upgrade: overdueUpgrade.length > 0,
  };
}

export async function fetchMopsHistoryForStock(
  stockId: string,
  targetQuarters = 18,
  forceRefresh = false,
  quarterConcurrency = 4,
  now = new Date(),
  requireIxbrlDetails = false
): Promise<{
  synced: MopsReportRow[];
  newlyAdded: number;
  overdueMissing: number;
  pendingNotDue: number;
}> {
  const sid = stockId.trim();
  const company = store.companies.get(sid) ?? null;
  const existing = store.mopsReports.get(sid) ?? [];

  let toFetch: QuarterFilingSchedule[];

  if (forceRefresh) {
    toFetch = getCandidateQuartersForCompany(targetQuarters, now, company);
  } else {
    const evalRes = evaluateStockMopsNeed(
      sid,
      existing,
      targetQuarters,
      now,
      company,
      requireIxbrlDetails
    );
    toFetch = [
      ...evalRes.overdue_quarters,
      ...evalRes.overdue_upgrade_quarters,
      ...evalRes.in_window_quarters,
    ];
  }

  let newlyAdded = 0;
  let overdueMissing = 0;
  let pendingNotDue = 0;

  const step = Math.max(1, quarterConcurrency);
  for (let i = 0; i < toFetch.length; i += step) {
    const batch = toFetch.slice(i, i + step);
    const results = await Promise.all(
      batch.map(async (q) => ({
        schedule: q,
        row: await fetchMopsReportForQuarter(sid, q.year, q.quarter),
      }))
    );
    for (const { schedule, row } of results) {
      if (row) {
        upsertMopsReportIntoStore(row);
        newlyAdded += 1;
      } else {
        const alreadyInStore = existing.some(
          (r) => r.year === schedule.year && r.quarter === schedule.quarter && !r.is_estimated
        );
        if (schedule.phase === 'in_window') {
          if (!alreadyInStore) pendingNotDue += 1;
        } else if (!alreadyInStore) {
          overdueMissing += 1;
        }
      }
    }
  }

  return {
    synced: store.mopsReports.get(sid) ?? [],
    newlyAdded,
    overdueMissing,
    pendingNotDue,
  };
}
