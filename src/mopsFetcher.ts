import { fetchWithRetry } from './httpClient.js';
import {
  BalanceSheetRow,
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
 * 依據台灣公開發行公司財報法定期限推算「目前應已公告之最新季度」：
 * - Q3 財報（11/14 截止）→ 11/15 起應具備當年 Q3
 * - Q2 財報（8/14 截止）→ 8/15 起應具備當年 Q2
 * - Q1 財報（5/15 截止）→ 5/16 起應具備當年 Q1
 * - 年報/Q4（3/31 截止）→ 4/1 起應具備去年 Q4
 */
export function getExpectedLatestMopsQuarter(now = new Date()): { year: number; quarter: number } {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();

  if ((m === 11 && d >= 15) || m >= 12) return { year: y, quarter: 3 };
  if ((m === 8 && d >= 15) || m >= 9) return { year: y, quarter: 2 };
  if ((m === 5 && d >= 16) || m >= 6) return { year: y, quarter: 1 };
  if (m >= 4) return { year: y - 1, quarter: 4 };
  return { year: y - 1, quarter: 3 };
}

export function hasFreshLatestMopsQuarter(
  reports: MopsReportRow[],
  targetQuarters = 4,
  now = new Date()
): boolean {
  const real = reports.filter((r) => !r.is_estimated);
  const minCount = Math.max(1, Math.min(4, targetQuarters));
  if (real.length < minCount) return false;
  const expected = getExpectedLatestMopsQuarter(now);
  return real.some((r) => r.year === expected.year && r.quarter === expected.quarter);
}

export function getRecentCandidateQuarters(count = 8, now = new Date()): { year: number; quarter: number }[] {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;

  // Allow fetching early-filed quarters from start of filing month (11/8/5/4)
  let curY = y;
  let curQ: number;
  if (m >= 11) curQ = 3;
  else if (m >= 8) curQ = 2;
  else if (m >= 5) curQ = 1;
  else if (m >= 4) {
    curY = y - 1;
    curQ = 4;
  } else {
    curY = y - 1;
    curQ = 3;
  }

  const out: { year: number; quarter: number }[] = [];
  for (let i = 0; i < count; i++) {
    out.push({ year: curY, quarter: curQ });
    curQ -= 1;
    if (curQ < 1) {
      curQ = 4;
      curY -= 1;
    }
  }
  return out;
}

export function upsertMopsReportIntoStore(row: MopsReportRow): void {
  const sid = row.stock_id;
  const existing = [...(store.mopsReports.get(sid) ?? [])];
  const idx = existing.findIndex((r) => r.year === row.year && r.quarter === row.quarter);
  if (idx >= 0) existing[idx] = row;
  else existing.push(row);
  existing.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
  store.mopsReports.set(sid, existing.slice(0, 24));
  store.bumpBenchmarkVersion();
  try {
    store.db.upsertMopsReports([row]);
  } catch (err) {
    console.warn('[DB] Failed to persist MOPS report:', (err as Error).message);
  }

  // Sync into incomeStatements if income numbers exist
  if (row.revenue !== null && row.net_income !== null) {
    const incList = [...(store.incomeStatements.get(sid) ?? [])];
    const iIdx = incList.findIndex((r) => r.year === row.year && r.quarter === row.quarter);
    const compName = store.companies.get(sid)?.short_name || '';
    const incRow: IncomeStatementRow = {
      stock_id: sid,
      year: row.year,
      quarter: row.quarter,
      company_name: compName,
      revenue: Number(row.revenue ?? 0),
      net_income: Number(row.net_income ?? 0),
      eps_basic: Number(row.eps_basic ?? 0),
      operating_profit: Number(row.operating_profit ?? 0),
      updated_at: row.updated_at,
    };
    if (iIdx >= 0) incList[iIdx] = incRow;
    else incList.push(incRow);
    incList.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
    store.incomeStatements.set(sid, incList.slice(0, 20));
    try {
      store.db.upsertIncomeStatements([incRow]);
    } catch {
      // ignore non-fatal SQLite write error
    }
  }

  // Sync into balanceSheets if balance sheet numbers exist
  if (row.total_assets !== null) {
    const bsList = [...(store.balanceSheets.get(sid) ?? [])];
    const bIdx = bsList.findIndex((r) => r.year === row.year && r.quarter === row.quarter);
    const totA = row.total_assets;
    const totL = row.total_liabilities;
    const debtRatio =
      totA && totL !== null && totA > 0 ? Math.round((totL / totA) * 10000) / 100 : null;
    const bsRow: BalanceSheetRow = {
      stock_id: sid,
      year: row.year,
      quarter: row.quarter,
      date_str: `${row.year}Q${row.quarter}`,
      total_assets: row.total_assets,
      current_assets: row.current_assets,
      non_current_assets:
        row.total_assets !== null && row.current_assets !== null
          ? row.total_assets - row.current_assets
          : null,
      total_liab: row.total_liabilities,
      current_liab: row.current_liabilities,
      non_current_liab:
        row.total_liabilities !== null && row.current_liabilities !== null
          ? row.total_liabilities - row.current_liabilities
          : null,
      total_equity: row.total_equity,
      stock_capital: row.share_capital,
      retained_earnings: null,
      nav_per_share: null,
      debt_ratio: debtRatio,
      updated_at: row.updated_at,
    };
    if (bIdx >= 0) bsList[bIdx] = bsRow;
    else bsList.push(bsRow);
    bsList.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.quarter - a.quarter));
    store.balanceSheets.set(sid, bsList.slice(0, 20));
    try {
      store.db.upsertBalanceSheets([bsRow]);
    } catch {
      // ignore non-fatal SQLite write error
    }
  }
}

export function isMopsRowUpgraded(row: MopsReportRow): boolean {
  if (row.is_estimated) return false;
  if (row.data_source === 'finmind_statements') return true;
  return (
    (row.pretax_income !== null && row.pretax_income !== undefined) ||
    (row.selling_expenses !== null && row.selling_expenses !== undefined) ||
    (row.rd_expenses !== null && row.rd_expenses !== undefined)
  );
}

export async function fetchMopsHistoryForStock(
  stockId: string,
  targetQuarters = 14,
  forceRefresh = false,
  quarterConcurrency = 4
): Promise<{ synced: MopsReportRow[]; newlyAdded: number }> {
  const sid = stockId.trim();
  const candidates = getRecentCandidateQuarters(targetQuarters);
  const existing = store.mopsReports.get(sid) ?? [];
  const missing = forceRefresh
    ? candidates
    : candidates.filter((q) => {
        const hit = existing.find((r) => r.year === q.year && r.quarter === q.quarter && !r.is_estimated);
        if (!hit) return true;
        return !isMopsRowUpgraded(hit);
      });

  let newlyAdded = 0;
  const step = Math.max(1, quarterConcurrency);
  for (let i = 0; i < missing.length; i += step) {
    const batch = missing.slice(i, i + step);
    const results = await Promise.all(
      batch.map((q) => fetchMopsReportForQuarter(sid, q.year, q.quarter))
    );
    for (const row of results) {
      if (row) {
        upsertMopsReportIntoStore(row);
        newlyAdded += 1;
      }
    }
  }

  return {
    synced: store.mopsReports.get(sid) ?? [],
    newlyAdded,
  };
}
