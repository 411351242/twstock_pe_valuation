import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_DOWNSIDE_DENOM,
  RR_THRESHOLD,
  evaluateUnifiedTierClassification,
  peValuation,
} from '../src/valuationEngine.js';
import { evaluateFinancialCriteria } from '../src/financialEvaluator.js';
import { parseMopsIxbmlHtml } from '../src/mopsFetcher.js';
import {
  AnnualPriceRow,
  CompanyRow,
  DailyBwibbuRow,
  DividendRow,
  IncomeStatementRow,
  MonthlyRevenueRow,
  MopsReportRow,
  getEpsData,
  getLatestCashDividendInfo,
  getNormalizedMopsQuarters,
  store,
} from '../src/store.js';

test('peValuation supports PE and PB scenario overrides consistently', () => {
  const basePe = peValuation({ stock_id: '2330' });
  assert.equal(basePe.status, '完成');
  assert.equal(basePe.valuation_mode, 'PE');

  const baseGrowth = Number(basePe.revenue_growth_rate ?? 0.1);
  const baseMargin = Number(basePe.avg_net_margin ?? 0.35);
  const highGrowthPe = peValuation({
    stock_id: '2330',
    growth_rate_override: Math.min(1.4, baseGrowth + 0.15),
    avg_net_margin_override: Math.min(0.8, baseMargin + 0.05),
    multiplier_scale_override: 1.2,
  });
  assert.equal(highGrowthPe.status, '完成');
  const baseUpper = (basePe.price_range_conservative as { price_upper: number }).price_upper;
  const scenUpper = (highGrowthPe.price_range_conservative as { price_upper: number }).price_upper;
  assert.ok(scenUpper > baseUpper, 'Higher growth/margin/multiplier should raise target upper bound');

  const basePb = peValuation({ stock_id: '2881' });
  assert.equal(basePb.status, '完成');
  assert.equal(basePb.valuation_mode, 'PB');

  const highRoePb = peValuation({
    stock_id: '2881',
    roe_override: 0.22,
    payout_override: 0.3,
    multiplier_scale_override: 1.15,
  });
  assert.equal(highRoePb.status, '完成');
  assert.equal(highRoePb.valuation_mode, 'PB');
  const pbBaseUpper = (basePb.price_range_conservative as { price_upper: number }).price_upper;
  const pbScenUpper = (highRoePb.price_range_conservative as { price_upper: number }).price_upper;
  assert.ok(pbScenUpper > pbBaseUpper, 'Higher ROE & PB multiple should raise PB upper bound');

  // When allow_pb_mode is false, financial industry is skipped
  const skippedPb = peValuation({ stock_id: '2881', allow_pb_mode: false });
  assert.equal(skippedPb.status, '跳過');
});

test('evaluateFinancialCriteria builds 9 criteria, DuPont identity, and dynamic benchmarks', () => {
  const fe = evaluateFinancialCriteria({
    stockId: '2330',
    industryCode: '24',
    priceCurrent: 1000,
    sharesOutstanding: 25_932_000_000,
    epsThisYear: 45,
    revenueGrowthRate: 0.25,
    bestRiskReward: 2.5,
    upside: 0.4,
    downside: 0.16,
    bwibbu: { pe_ratio: 22.2, pb_ratio: 6.5, div_yield: 1.8 },
    avgNetMargin: 0.38,
    valuationMode: 'PE',
  });

  const checklist = fe.checklist as { id: number; passed: boolean }[];
  assert.equal(checklist.length, 9);
  assert.deepEqual(
    checklist.map((c) => c.id),
    [1, 2, 3, 4, 5, 6, 7, 8, 9]
  );
  assert.equal(checklist[0].passed, true, 'Market cap > 200B threshold should pass');
  assert.equal(checklist[8].passed, true, 'RR >= 1.5 should pass criterion 9');

  const dupont = fe.dupont as {
    roe: number;
    net_margin: number;
    asset_turnover: number;
    equity_multiplier: number;
  };
  assert.ok(dupont.roe > 0);
  assert.ok(dupont.asset_turnover > 0);
  assert.ok(dupont.equity_multiplier >= 1);

  const indComp = fe.industry_comparison as {
    industry_code: string;
    peer_count: number;
    distributions: Record<string, unknown>;
  };
  assert.equal(indComp.industry_code, '24');
  assert.ok(indComp.peer_count > 0);
  for (const key of [
    'net_margin',
    'gross_margin',
    'op_expense_ratio',
    'rd_ratio',
    'op_conversion_rate',
    'roe',
    'cfo_ratio',
    'market_cap',
    'ccc',
    'dso',
    'dol',
  ]) {
    assert.ok(indComp.distributions[key], `distribution ${key} should exist`);
  }
});

test('parseMopsIxbmlHtml parses Q2 single-quarter IS and YTD cash flows accurately', () => {
  const sampleHtml = `
    <html><body>
      會計師查核報告：無保留意見
      <ix:nonFraction name="ifrs-full:Revenue" contextRef="From20260401To20260630" sign="" scale="3">500,000</ix:nonFraction>
      <ix:nonFraction name="tifrs-bsci-ci:GrossProfitLossFromOperations" contextRef="From20260401To20260630" sign="" scale="3">250,000</ix:nonFraction>
      <ix:nonFraction name="ifrs-full:ProfitLossFromOperatingActivities" contextRef="From20260401To20260630" sign="" scale="3">180,000</ix:nonFraction>
      <ix:nonFraction name="ifrs-full:ProfitLossAttributableToOwnersOfParent" contextRef="From20260401To20260630" sign="" scale="3">150,000</ix:nonFraction>
      <ix:nonFraction name="ifrs-full:BasicEarningsLossPerShare" contextRef="From20260401To20260630" sign="" scale="0">3.25</ix:nonFraction>
      <ix:nonFraction name="ifrs-full:Assets" contextRef="AsOf20260630" sign="" scale="3">2,000,000</ix:nonFraction>
      <ix:nonFraction name="ifrs-full:Liabilities" contextRef="AsOf20260630" sign="" scale="3">600,000</ix:nonFraction>
      <ix:nonFraction name="ifrs-full:EquityAttributableToOwnersOfParent" contextRef="AsOf20260630" sign="" scale="3">1,400,000</ix:nonFraction>
      <ix:nonFraction name="ifrs-full:CashFlowsFromUsedInOperatingActivities" contextRef="From20260101To20260630" sign="" scale="3">320,000</ix:nonFraction>
      <ix:nonFraction name="tifrs-SCF:NetCashFlowsFromUsedInInvestingActivities" contextRef="From20260101To20260630" sign="-" scale="3">110,000</ix:nonFraction>
      <ix:nonFraction name="tifrs-SCF:CashFlowsFromUsedInFinancingActivities" contextRef="From20260101To20260630" sign="" scale="3">(40,000)</ix:nonFraction>
      <ix:nonFraction name="ifrs-full:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities" contextRef="From20260101To20260630" sign="-" scale="3">90,000</ix:nonFraction>
    </body></html>
  `;

  const parsed = parseMopsIxbmlHtml(sampleHtml, '9992', 2026, 2);
  assert.ok(parsed);
  assert.equal(parsed.revenue, 500000);
  assert.equal(parsed.net_income, 150000);
  assert.equal(parsed.eps_basic, 3.25);
  assert.equal(parsed.cfo, 320000);
  assert.equal(parsed.cfi, -110000);
  assert.equal(parsed.cff, -40000);
  assert.equal(parsed.capex, 90000);
  assert.equal(parsed.fcf, 230000);
  assert.equal(parsed.auditor_opinion, '無保留意見');
  assert.equal(parsed.is_unqualified_opinion, 1);
});

test('getNormalizedMopsQuarters de-cumulates Q4 income statement and Q2-Q4 cash flows', () => {
  const testId = 'TESTDECUM';
  const prev = store.mopsReports.get(testId);
  try {
    store.mopsReports.set(testId, [
      {
        stock_id: testId,
        year: 2025,
        quarter: 1,
        revenue: 100,
        gross_profit: 50,
        operating_profit: 30,
        net_income: 20,
        eps_basic: 1.0,
        operating_expenses: null,
        non_op_income_expenses: null,
        total_assets: 500,
        total_liabilities: 100,
        total_equity: 400,
        current_assets: 200,
        current_liabilities: 80,
        cash_and_equivalents: null,
        inventories: 20,
        accounts_receivable: 30,
        accounts_payable: 15,
        fixed_assets: null,
        share_capital: null,
        cfo: 25,
        cfi: -10,
        cff: -5,
        capex: 8,
        fcf: 17,
        auditor_opinion: '無保留意見',
        is_unqualified_opinion: 1,
        is_estimated: false,
      },
      {
        stock_id: testId,
        year: 2025,
        quarter: 2,
        revenue: 110,
        gross_profit: 55,
        operating_profit: 35,
        net_income: 22,
        eps_basic: 1.1,
        operating_expenses: null,
        non_op_income_expenses: null,
        total_assets: 520,
        total_liabilities: 110,
        total_equity: 410,
        current_assets: 210,
        current_liabilities: 85,
        cash_and_equivalents: null,
        inventories: 22,
        accounts_receivable: 32,
        accounts_payable: 16,
        fixed_assets: null,
        share_capital: null,
        cfo: 60, // YTD Q1+Q2 -> standalone Q2 should be 35
        cfi: -25,
        cff: -10,
        capex: 20, // YTD -> standalone 12
        fcf: 40,
        auditor_opinion: '無保留意見',
        is_unqualified_opinion: 1,
        is_estimated: false,
      },
      {
        stock_id: testId,
        year: 2025,
        quarter: 3,
        revenue: 120,
        gross_profit: 60,
        operating_profit: 40,
        net_income: 25,
        eps_basic: 1.25,
        operating_expenses: null,
        non_op_income_expenses: null,
        total_assets: 540,
        total_liabilities: 115,
        total_equity: 425,
        current_assets: 220,
        current_liabilities: 90,
        cash_and_equivalents: null,
        inventories: 24,
        accounts_receivable: 34,
        accounts_payable: 17,
        fixed_assets: null,
        share_capital: null,
        cfo: 100,
        cfi: -40,
        cff: -15,
        capex: 30,
        fcf: 70,
        auditor_opinion: '無保留意見',
        is_unqualified_opinion: 1,
        is_estimated: false,
      },
      {
        stock_id: testId,
        year: 2025,
        quarter: 4,
        revenue: 470, // Full-year YTD -> standalone Q4 should be 470 - (100+110+120) = 140
        gross_profit: 235,
        operating_profit: 155,
        net_income: 97,
        eps_basic: 4.85,
        operating_expenses: null,
        non_op_income_expenses: null,
        total_assets: 580,
        total_liabilities: 120,
        total_equity: 460,
        current_assets: 240,
        current_liabilities: 95,
        cash_and_equivalents: null,
        inventories: 26,
        accounts_receivable: 36,
        accounts_payable: 18,
        fixed_assets: null,
        share_capital: null,
        cfo: 150,
        cfi: -55,
        cff: -20,
        capex: 45,
        fcf: 105,
        auditor_opinion: '無保留意見',
        is_unqualified_opinion: 1,
        is_estimated: false,
      },
    ]);

    const norm = getNormalizedMopsQuarters(testId);
    assert.equal(norm.length, 4);
    assert.equal(norm[1].standalone_cfo, 35);
    assert.equal(norm[1].standalone_capex, 12);
    assert.equal(norm[1].standalone_fcf, 23);
    assert.equal(norm[3].is_q4_decumulated, true);
    assert.equal(norm[3].standalone_revenue, 140);
    assert.equal(norm[3].standalone_net_income, 30);
    assert.equal(norm[3].standalone_eps, 1.5);
    assert.equal(norm[3].standalone_cfo, 50);
  } finally {
    if (prev) store.mopsReports.set(testId, prev);
    else store.mopsReports.delete(testId);
  }
});

interface SyntheticBackup {
  company?: CompanyRow;
  bwibbu?: DailyBwibbuRow;
  monthly?: MonthlyRevenueRow[];
  income?: IncomeStatementRow[];
  prices?: AnnualPriceRow[];
  divs?: DividendRow[];
  mops?: MopsReportRow[];
  lastQuoteDate: string;
}

function withSyntheticStock(
  stockId: string,
  fn: () => void,
  setup: {
    company?: Partial<CompanyRow>;
    bwibbu?: Partial<DailyBwibbuRow> | null;
    monthly?: MonthlyRevenueRow[];
    income?: IncomeStatementRow[];
    prices?: AnnualPriceRow[];
    divs?: DividendRow[];
    mops?: MopsReportRow[];
    lastQuoteDate?: string;
  }
) {
  const backup: SyntheticBackup = {
    company: store.companies.get(stockId),
    bwibbu: store.dailyBwibbu.get(stockId),
    monthly: store.monthlyRevenues.get(stockId),
    income: store.incomeStatements.get(stockId),
    prices: store.annualPrices.get(stockId),
    divs: store.dividends.get(stockId),
    mops: store.mopsReports.get(stockId),
    lastQuoteDate: store.lastQuoteDate,
  };

  try {
    store.companies.set(stockId, {
      stock_id: stockId,
      company_name: '測試半導體',
      short_name: '測試',
      industry_code: '24',
      industry_name: '半導體業',
      ind_code: '24',
      ind_name: '半導體業',
      industry: '半導體業',
      paid_capital: 1_000_000_000,
      shares_outstanding: 100_000_000,
      preferred_shares: 0,
      private_placement_shares: 0,
      par_value: '新台幣 10.0000元',
      setup_date: '2010/01/01',
      listed_date: '2015/01/01',
      cpa_firm: '勤業眾信',
      website: 'https://example.com',
      ...setup.company,
    });

    if (setup.bwibbu !== null) {
      store.dailyBwibbu.set(stockId, {
        stock_id: stockId,
        company_name: '測試半導體',
        date: '20260415',
        close_price: 100,
        pe_ratio: 12,
        dividend_yield: 3,
        div_yield: 3,
        pb_ratio: 2.0,
        dividend_year: '114',
        fiscal_year_quarter: '114Q4',
        implied_ttm_eps: 8.33,
        ...setup.bwibbu,
      });
    } else {
      store.dailyBwibbu.delete(stockId);
    }

    if (setup.monthly) store.monthlyRevenues.set(stockId, setup.monthly);
    else store.monthlyRevenues.delete(stockId);

    if (setup.income) store.incomeStatements.set(stockId, setup.income);
    else store.incomeStatements.delete(stockId);

    if (setup.prices) store.annualPrices.set(stockId, setup.prices);
    else store.annualPrices.delete(stockId);

    if (setup.divs) store.dividends.set(stockId, setup.divs);
    else store.dividends.delete(stockId);

    if (setup.mops) store.mopsReports.set(stockId, setup.mops);
    else store.mopsReports.delete(stockId);

    if (setup.lastQuoteDate !== undefined) store.lastQuoteDate = setup.lastQuoteDate;

    fn();
  } finally {
    if (backup.company) store.companies.set(stockId, backup.company);
    else store.companies.delete(stockId);
    if (backup.bwibbu) store.dailyBwibbu.set(stockId, backup.bwibbu);
    else store.dailyBwibbu.delete(stockId);
    if (backup.monthly) store.monthlyRevenues.set(stockId, backup.monthly);
    else store.monthlyRevenues.delete(stockId);
    if (backup.income) store.incomeStatements.set(stockId, backup.income);
    else store.incomeStatements.delete(stockId);
    if (backup.prices) store.annualPrices.set(stockId, backup.prices);
    else store.annualPrices.delete(stockId);
    if (backup.divs) store.dividends.set(stockId, backup.divs);
    else store.dividends.delete(stockId);
    if (backup.mops) store.mopsReports.set(stockId, backup.mops);
    else store.mopsReports.delete(stockId);
    store.lastQuoteDate = backup.lastQuoteDate;
  }
}

function makeMonthlySequence(
  stockId: string,
  endYear: number,
  endMonth: number,
  count: number,
  yoyResolver: (y: number, m: number) => number,
  revPerMonth = 500_000
): MonthlyRevenueRow[] {
  const rows: MonthlyRevenueRow[] = [];
  const endIdx = endYear * 12 + (endMonth - 1);
  let runningYtdByYear = new Map<number, number>();
  const chronological: Array<{ y: number; m: number }> = [];
  for (let i = count - 1; i >= 0; i--) {
    const idx = endIdx - i;
    const y = Math.floor(idx / 12);
    const m = (idx % 12) + 1;
    chronological.push({ y, m });
  }
  for (const { y, m } of chronological) {
    const prevYtd = runningYtdByYear.get(y) ?? 0;
    const nextYtd = prevYtd + revPerMonth;
    runningYtdByYear.set(y, nextYtd);
    rows.unshift({
      stock_id: stockId,
      year: y,
      month: m,
      data_ym: `${y}${String(m).padStart(2, '0')}`,
      rev_month: revPerMonth,
      rev_ytd: nextYtd,
      rev_last_year: Math.round(revPerMonth / (1 + yoyResolver(y, m) / 100)),
      rev_month_ly: Math.round(revPerMonth / (1 + yoyResolver(y, m) / 100)),
      rev_yoy_pct: yoyResolver(y, m),
      rev_mom_pct: 0,
      company_name: '測試半導體',
    });
  }
  return rows;
}

test('strict loss guard skips loss companies even with valid bwibbu, while empty IS keeps bwibbu fallback', () => {
  const lossId = 'T9001';
  withSyntheticStock(
    lossId,
    () => {
      const res = peValuation({ stock_id: lossId });
      assert.equal(res.status, '跳過');
      assert.match(String(res.reason), /虧損|稅後淨利不可為負/);
    },
    {
      monthly: makeMonthlySequence(lossId, 2026, 6, 18, () => 12),
      income: [
        { stock_id: lossId, year: 2026, quarter: 1, company_name: '測試半導體', revenue: 1_500_000, net_income: -120_000, eps_basic: -1.2, operating_profit: -90_000 },
        { stock_id: lossId, year: 2025, quarter: 4, company_name: '測試半導體', revenue: 1_500_000, net_income: 150_000, eps_basic: 1.5, operating_profit: 180_000 },
      ],
      prices: [
        { stock_id: lossId, year: 2024, year_tw: '113', price_high: 110, price_low: 70, avg_close: 90, trade_volume: 1000 },
        { stock_id: lossId, year: 2025, year_tw: '114', price_high: 120, price_low: 80, avg_close: 100, trade_volume: 1000 },
      ],
    }
  );

  const emptyIsId = 'T9002';
  withSyntheticStock(
    emptyIsId,
    () => {
      const res = peValuation({ stock_id: emptyIsId });
      assert.equal(res.status, '完成');
      assert.equal(res.margin_source, 'bwibbu_fallback');
    },
    {
      monthly: makeMonthlySequence(emptyIsId, 2026, 6, 18, () => 10),
      income: [],
      prices: [
        { stock_id: emptyIsId, year: 2024, year_tw: '113', price_high: 110, price_low: 70, avg_close: 90, trade_volume: 1000 },
        { stock_id: emptyIsId, year: 2025, year_tw: '114', price_high: 120, price_low: 80, avg_close: 100, trade_volume: 1000 },
      ],
    }
  );
});

test('Step 3 auto-extracts targetYear quarters, feeds adjusted NI into Step 5, and Step 4 uses prior-year corresponding 6M window', () => {
  const sid = 'T9003';
  // End month = 2026/03 -> prior-year 6M window is 2024/10 .. 2025/03
  // Set prior-year 6M YoY = 20%, recent 6M (2025/10..2026/02) = 50%, latest month 2026/03 YoY = 30%
  // Prior-year geo mean (20%) < latest (30%), so growth_rate must be 0.20 (NOT 0.30 from recent 50%/30%)
  const monthly = makeMonthlySequence(sid, 2026, 3, 24, (y, m) => {
    if (y === 2026 && m === 3) return 30;
    const idx = y * 12 + (m - 1);
    const priorStart = 2024 * 12 + 9; // 2024-10
    const priorEnd = 2025 * 12 + 2; // 2025-03
    if (idx >= priorStart && idx <= priorEnd) return 20;
    return 50;
  });

  // Step 2 avg margin = 200k / 1,500k = 13.333% on estRev = 6,000,000 => estAnnualNi = 800,000 (quarterly 200,000 => 2.0 EPS/q)
  // Step 3 targetYear 2026 has Q1 actual EPS = 5.0 (much higher than 2.0/q):
  //   eps_this_year = 5.0 + 2.0 * 3 = 11.0
  //   est_annual_net_income_adjusted = 11.0 * 100_000_000 / 1000 = 1,100,000 (instead of unadjusted 800,000!)
  //   Step 5 est_next_eps = (1,100,000 * 1.20 * 1000) / 100_000_000 = 13.20
  const mops: MopsReportRow[] = [
    {
      stock_id: sid, year: 2026, quarter: 1,
      revenue: 1_500_000, gross_profit: 600_000, operating_profit: 300_000, net_income: 500_000, eps_basic: 5.0,
      operating_expenses: 300_000, non_op_income_expenses: 0,
      total_assets: 5_000_000, total_liabilities: 1_500_000, total_equity: 3_500_000,
      current_assets: 2_500_000, current_liabilities: 1_000_000, cash_and_equivalents: 900_000,
      inventories: 300_000, accounts_receivable: 300_000, accounts_payable: 200_000,
      fixed_assets: 1_000_000, share_capital: 1_000_000,
      cfo: -100_000, cfi: -20_000, cff: 0, capex: 20_000, fcf: -120_000, // negative CFO triggers quality warning
      auditor_opinion: '保留意見', is_unqualified_opinion: 0, is_estimated: false,
    },
    // Complete 2025 Q1..Q4 and 2024 Q1..Q4, plus incomplete 2023 Q4 only (should be excluded from pe_table)
    ...[2025, 2024].flatMap((yr) =>
      [4, 3, 2, 1].map((q) => ({
        stock_id: sid, year: yr, quarter: q,
        revenue: 1_500_000, gross_profit: 500_000, operating_profit: 250_000, net_income: 200_000, eps_basic: 2.0,
        operating_expenses: 250_000, non_op_income_expenses: 0,
        total_assets: 5_000_000, total_liabilities: 1_500_000, total_equity: 3_500_000,
        current_assets: 2_500_000, current_liabilities: 1_000_000, cash_and_equivalents: 900_000,
        inventories: 300_000, accounts_receivable: 300_000, accounts_payable: 200_000,
        fixed_assets: 1_000_000, share_capital: 1_000_000,
        cfo: q === 4 ? 900_000 : q * 220_000, cfi: -50_000, cff: 0, capex: 20_000, fcf: 200_000,
        auditor_opinion: '無保留意見', is_unqualified_opinion: 1, is_estimated: false,
      }))
    ),
    {
      stock_id: sid, year: 2023, quarter: 3, // incomplete 2023 (only 1 quarter)
      revenue: 1_400_000, gross_profit: 450_000, operating_profit: 200_000, net_income: 160_000, eps_basic: 1.6,
      operating_expenses: 250_000, non_op_income_expenses: 0,
      total_assets: 4_800_000, total_liabilities: 1_500_000, total_equity: 3_300_000,
      current_assets: 2_400_000, current_liabilities: 1_000_000, cash_and_equivalents: 800_000,
      inventories: 300_000, accounts_receivable: 300_000, accounts_payable: 200_000,
      fixed_assets: 1_000_000, share_capital: 1_000_000,
      cfo: 500_000, cfi: -30_000, cff: 0, capex: 10_000, fcf: 490_000,
      auditor_opinion: '無保留意見', is_unqualified_opinion: 1, is_estimated: false,
    },
  ];

  // Put positive net_income quarters in last 4Q for Step 2: 2026Q1=500k? Wait: 2026Q1 net_income 500k makes avgMargin = (500+200+200+200)/6000k = 18.333%.
  // Keeping all 2026Q1 net_income = 200k ensures avgMargin = 13.33% while eps_basic = 5.0 lets us assert Step 3 -> Step 5 cleanly!
  mops[0].net_income = 200_000;

  withSyntheticStock(
    sid,
    () => {
      assert.ok(getEpsData(sid).length >= 9);
      const res = peValuation({ stock_id: sid });
      assert.equal(res.status, '完成');
      assert.equal(res.revenue_latest_year, 2026);
      assert.equal(res.known_quarters, 1);
      assert.equal(res.known_quarters_source, 'auto_income');
      assert.equal(res.eps_this_year, 11.0);
      assert.equal(res.growth_window_type, 'prior_year_6m');
      assert.ok(Math.abs(Number(res.geo_mean_growth) - 0.2) < 0.002);
      assert.ok(Math.abs(Number(res.latest_month_yoy) - 0.3) < 0.002);
      assert.ok(Math.abs(Number(res.revenue_growth_rate) - 0.2) < 0.002);
      assert.ok(Math.abs(Number(res.eps_next_year) - 13.2) < 0.05);

      const peYears = (res.pe_table as Array<{ year: number }>).map((r) => r.year);
      assert.ok(!peYears.includes(2023), 'Incomplete past year 2023 (<4Q) must be excluded from pe_table');
      assert.ok(peYears.includes(2024) && peYears.includes(2025) && peYears.includes(2026));

      const warnCodes = (res.quality_warnings as Array<{ code: string }>).map((w) => w.code);
      assert.ok(warnCodes.includes('PREFERRED_SHARES'));
      assert.ok(warnCodes.includes('NEGATIVE_CFO'));
      assert.ok(warnCodes.includes('QUALIFIED_AUDIT_OPINION'));

      // Check ROC year normalization in manual eps_by_year
      const rocRes = peValuation({ stock_id: sid, eps_by_year: { '113': 7.5, '114': 8.5 } as Record<string, number> });
      const rocYears = (rocRes.pe_table as Array<{ year: number }>).map((r) => r.year);
      assert.ok(rocYears.includes(2024) && rocYears.includes(2025));
    },
    {
      company: { preferred_shares: 5_000_000 },
      monthly,
      mops,
      prices: [
        { stock_id: sid, year: 2023, year_tw: '112', price_high: 90, price_low: 60, avg_close: 75, trade_volume: 1000 },
        { stock_id: sid, year: 2024, year_tw: '113', price_high: 120, price_low: 80, avg_close: 100, trade_volume: 1000 },
        { stock_id: sid, year: 2025, year_tw: '114', price_high: 140, price_low: 96, avg_close: 118, trade_volume: 1000 },
        { stock_id: sid, year: 2026, year_tw: '115', price_high: 165, price_low: 110, avg_close: 135, trade_volume: 1000 },
      ],
    }
  );
});

test('getLatestCashDividendInfo aggregates multi-period quarterly cash dividends, skips zero provisional year, and guards ex-dividend', () => {
  const sid = 'T9004';
  withSyntheticStock(
    sid,
    () => {
      const info = getLatestCashDividendInfo(sid);
      assert.equal(info.dividend_year, '114');
      assert.equal(info.period_count, 4);
      assert.equal(info.cash_div, 4.6);
      assert.equal(info.is_already_ex_div, false);

      // Update target year 114 period with actual_ex_div_date <= quoteDate => cash_div becomes 0
      const list = store.dividends.get(sid) ?? [];
      store.dividends.set(
        sid,
        list.map((d) =>
          d.dividend_year === '114' && d.period === '第4季' ? { ...d, actual_ex_div_date: '20260410' } : d
        )
      );
      const exInfo = getLatestCashDividendInfo(sid);
      assert.equal(exInfo.is_already_ex_div, true);
      assert.equal(exInfo.cash_div, 0);
      assert.equal(exInfo.raw_cash_div, 4.6);
    },
    {
      bwibbu: { date: '20260415', dividend_year: '114', close_price: 200, div_yield: 2.3 },
      divs: [
        // Provisional zero row for year 115 (like TWSE 1102 snapshot before payout resolution)
        {
          stock_id: sid, company_name: '測試', dividend_year: '115', period: '第1季',
          cash_div_earnings: 0, cash_div_reserve: 0, cash_div_capital: 0, cash_div_total: 0,
          stock_div_earnings: 0, net_income: 0, ex_div_date: '',
        },
        ...[
          { period: '第4季', val: 1.3 },
          { period: '第3季', val: 1.2 },
          { period: '第2季', val: 1.1 },
          { period: '第1季', val: 1.0 },
        ].map((p) => ({
          stock_id: sid, company_name: '測試', dividend_year: '114', period: p.period,
          cash_div_earnings: p.val, cash_div_reserve: 0, cash_div_capital: 0, cash_div_total: p.val,
          stock_div_earnings: 0, net_income: 100_000, ex_div_date: '',
        })),
      ],
    }
  );
});

test('Step 8 handles price above upper bound (0), price below lower bound (min denom), winning scenario sync, and 1.5x Tier threshold', () => {
  const sid = 'T9005';
  const monthly = makeMonthlySequence(sid, 2026, 6, 18, () => 10);
  const income: IncomeStatementRow[] = [
    { stock_id: sid, year: 2026, quarter: 2, company_name: '測試', revenue: 1_500_000, net_income: 250_000, eps_basic: 2.5, operating_profit: 350_000 },
    { stock_id: sid, year: 2026, quarter: 1, company_name: '測試', revenue: 1_500_000, net_income: 250_000, eps_basic: 2.5, operating_profit: 350_000 },
    { stock_id: sid, year: 2025, quarter: 4, company_name: '測試', revenue: 1_500_000, net_income: 250_000, eps_basic: 2.5, operating_profit: 350_000 },
    { stock_id: sid, year: 2025, quarter: 3, company_name: '測試', revenue: 1_500_000, net_income: 250_000, eps_basic: 2.5, operating_profit: 350_000 },
  ];
  // EPS_cy = 10, g = 10%, EPS_ny = 11.
  // Conservative average P/E ~ [10, 15] -> price range [110, 165]
  // Static P/E (2026): high=220, low=110 => PE [11, 22] -> price range [121, 242]
  // With price_current = 175, cash_div = 0:
  //   conservative upside <= 0 => rr_conservative.risk_reward === 0
  //   static_pe upside = (242/175 - 1) = +38.3%, downside = (1 - 121/175) = 30.86% => rr_static_pe = 1.24 (< 1.5 -> Tier 0)
  // With price_current = 165, cash_div = 0:
  //   static_pe upside = (242/165 - 1) = +46.67%, downside = (1 - 121/165) = 26.67% => rr_static_pe = 1.75 (>= 1.5 -> Tier >= 1, winning_scenario = static_pe)
  // With price_current = 80, cash_div = 0:
  //   price < price_lower (110) => downside = -0.375 <= 0 => bounded by MIN_DOWNSIDE_DENOM (0.02), abs(upside / max(0.02, 0.375))
  const prices: AnnualPriceRow[] = [
    { stock_id: sid, year: 2024, year_tw: '113', price_high: 100, price_low: 80, avg_close: 90, trade_volume: 1000 },
    { stock_id: sid, year: 2025, year_tw: '114', price_high: 130, price_low: 100, avg_close: 115, trade_volume: 1000 },
    { stock_id: sid, year: 2026, year_tw: '115', price_high: 220, price_low: 110, avg_close: 160, trade_volume: 1000 },
  ];

  // Case A: price = 165 -> winning_scenario = static_pe, RR ~ 1.75 >= RR_THRESHOLD (1.5) -> Tier >= 1 & fe/spec align with winRr
  withSyntheticStock(
    sid,
    () => {
      const res = peValuation({
        stock_id: sid,
        cash_div: 0,
        eps_by_year: { 2024: 10, 2025: 10 },
      });
      assert.equal(res.status, '完成');
      assert.equal((res.rr_conservative as { risk_reward: number }).risk_reward, 0);
      assert.equal(res.winning_scenario, 'static_pe');
      const bestRr = Number(res.best_risk_reward);
      assert.ok(bestRr >= RR_THRESHOLD && bestRr < 2.0, `Expected RR ${bestRr} in [1.5, 2.0)`);
      const cls = res.classification as { tier: number };
      assert.ok(cls.tier >= 1, 'Unified RR_THRESHOLD=1.5 should classify RR >= 1.5 as Tier >= 1');
      const fe = res.financial_evaluation as { checklist: Array<{ id: number; passed: boolean }> };
      assert.equal(fe.checklist[8].passed, true);
      const specExit = (res.spec_evaluation as { section5_exit_rules: { rules: Array<{ id: string; triggered: boolean }> } })
        .section5_exit_rules.rules;
      const upsideRule = specExit.find((r) => r.id === 'upside_under_5');
      assert.equal(upsideRule?.triggered, false, 'Winning static_pe upside > 5% should NOT falsely trigger conservative upside <= 5% sell rule');
    },
    { monthly, income, prices, bwibbu: { close_price: 165, pe_ratio: 16.5 } }
  );

  // Case B: price = 250 (> both uppers) -> best_risk_reward === 0
  withSyntheticStock(
    sid,
    () => {
      const res = peValuation({
        stock_id: sid,
        cash_div: 0,
        eps_by_year: { 2024: 10, 2025: 10 },
      });
      assert.equal(res.best_risk_reward, 0);
    },
    { monthly, income, prices, bwibbu: { close_price: 250, pe_ratio: 25 } }
  );

  // Case C: price = 106 (slightly below con price_lower ~106.33 -> tiny negative downside clamped to MIN_DOWNSIDE_DENOM = 0.02)
  withSyntheticStock(
    sid,
    () => {
      const res = peValuation({
        stock_id: sid,
        cash_div: 0,
        eps_by_year: { 2024: 10, 2025: 10 },
      });
      const conRange = res.price_range_conservative as { price_lower: number; price_upper: number };
      const rrCon = res.rr_conservative as { upside: number; downside: number; risk_reward: number };
      assert.ok(conRange.price_lower > 106, `Expected price_lower (${conRange.price_lower}) > 106`);
      assert.ok(rrCon.downside <= 0 && Math.abs(rrCon.downside) < MIN_DOWNSIDE_DENOM);
      const expectedRr = Math.round(Math.abs(rrCon.upside / MIN_DOWNSIDE_DENOM) * 100) / 100;
      assert.equal(rrCon.risk_reward, expectedRr);
    },
    { monthly, income, prices, bwibbu: { close_price: 106, pe_ratio: 10.6 } }
  );

  // Case D: tiny positive downside (0 < downside < 0.02) must still use MIN_DOWNSIDE_DENOM (0.02) while preserving raw downside
  withSyntheticStock(
    sid,
    () => {
      const base = peValuation({
        stock_id: sid,
        cash_div: 0,
        eps_by_year: { 2024: 10, 2025: 10 },
      });
      const conRange = base.price_range_conservative as { price_lower: number; price_upper: number };
      const tinyDownPrice = Math.round((conRange.price_lower / (1 - 0.004)) * 100) / 100;
      store.dailyBwibbu.set(sid, {
        ...(store.dailyBwibbu.get(sid) as DailyBwibbuRow),
        close_price: tinyDownPrice,
        pe_ratio: Math.round((tinyDownPrice / 10) * 100) / 100,
      });
      const res = peValuation({
        stock_id: sid,
        cash_div: 0,
        eps_by_year: { 2024: 10, 2025: 10 },
      });
      const rrCon = res.rr_conservative as { upside: number; downside: number; risk_reward: number };
      assert.ok(rrCon.downside > 0 && rrCon.downside < MIN_DOWNSIDE_DENOM, `Expected tiny positive downside, got ${rrCon.downside}`);
      const expectedRr = Math.round((rrCon.upside / MIN_DOWNSIDE_DENOM) * 100) / 100;
      assert.equal(rrCon.risk_reward, expectedRr);
    },
    { monthly, income, prices, bwibbu: { close_price: 108, pe_ratio: 10.8 } }
  );
});

test('peValuation keeps PE and PB valuation channels strictly unadjusted while exposing adj_avg_close and adj_close_end on tables', () => {
  const peSid = 'T9006';
  const monthly = makeMonthlySequence(peSid, 2026, 6, 18, () => 12);
  const income: IncomeStatementRow[] = [
    { stock_id: peSid, year: 2026, quarter: 2, company_name: '測試', revenue: 1_500_000, net_income: 250_000, eps_basic: 2.5, operating_profit: 350_000 },
    { stock_id: peSid, year: 2026, quarter: 1, company_name: '測試', revenue: 1_500_000, net_income: 250_000, eps_basic: 2.5, operating_profit: 350_000 },
    { stock_id: peSid, year: 2025, quarter: 4, company_name: '測試', revenue: 1_500_000, net_income: 250_000, eps_basic: 2.5, operating_profit: 350_000 },
    { stock_id: peSid, year: 2025, quarter: 3, company_name: '測試', revenue: 1_500_000, net_income: 250_000, eps_basic: 2.5, operating_profit: 350_000 },
  ];
  const unadjPrices: AnnualPriceRow[] = [
    { stock_id: peSid, year: 2024, year_tw: '113', price_high: 120, price_low: 80, avg_close: 100, trade_volume: 1000 },
    { stock_id: peSid, year: 2025, year_tw: '114', price_high: 140, price_low: 95, avg_close: 120, trade_volume: 1000 },
  ];
  const withAdjPrices: AnnualPriceRow[] = [
    { stock_id: peSid, year: 2024, year_tw: '113', price_high: 120, price_low: 80, avg_close: 100, adj_avg_close: 84.567, adj_close_end: 91.234, trade_volume: 1000 },
    { stock_id: peSid, year: 2025, year_tw: '114', price_high: 140, price_low: 95, avg_close: 120, adj_avg_close: 108.42, adj_close_end: 116.8, trade_volume: 1000 },
  ];

  let baselineBestRr = 0;
  let baselineConUpper = 0;
  withSyntheticStock(
    peSid,
    () => {
      const res = peValuation({ stock_id: peSid, cash_div: 2, eps_by_year: { 2024: 10, 2025: 10 } });
      assert.equal(res.status, '完成');
      baselineBestRr = Number(res.best_risk_reward);
      baselineConUpper = (res.price_range_conservative as { price_upper: number }).price_upper;
    },
    { monthly, income, prices: unadjPrices, bwibbu: { close_price: 115, pe_ratio: 11.5 } }
  );

  withSyntheticStock(
    peSid,
    () => {
      const res = peValuation({ stock_id: peSid, cash_div: 2, eps_by_year: { 2024: 10, 2025: 10 } });
      assert.equal(res.status, '完成');
      assert.equal(res.best_risk_reward, baselineBestRr);
      assert.equal((res.price_range_conservative as { price_upper: number }).price_upper, baselineConUpper);
      const peTable = res.pe_table as Array<{ year: number; avg_close: number; adj_avg_close?: number; adj_close_end?: number }>;
      const row2024 = peTable.find((r) => r.year === 2024);
      assert.ok(row2024);
      assert.equal(row2024.avg_close, 100);
      assert.equal(row2024.adj_avg_close, 84.57);
      assert.equal(row2024.adj_close_end, 91.23);
    },
    { monthly, income, prices: withAdjPrices, bwibbu: { close_price: 115, pe_ratio: 11.5 } }
  );

  // Also verify PB mode exposes adj_avg_close & adj_close_end on pb_table without altering PB range
  const pbSid = 'T9007';
  const pbMops: MopsReportRow[] = [2024, 2025].flatMap((yr) =>
    [1, 2, 3, 4].map((q) => ({
      stock_id: pbSid,
      year: yr,
      quarter: q,
      revenue: 500_000,
      gross_profit: 300_000,
      operating_profit: 200_000,
      net_income: 150_000,
      eps_basic: 1.5,
      operating_expenses: 100_000,
      non_op_income_expenses: 0,
      total_assets: 10_000_000,
      total_liabilities: 6_000_000,
      total_equity: 4_000_000, // BVPS = 40 (100M shares, 1000 unit)
      current_assets: 0,
      current_liabilities: 0,
      cash_and_equivalents: 0,
      inventories: 0,
      accounts_receivable: 0,
      accounts_payable: 0,
      fixed_assets: 0,
      share_capital: 1_000_000,
      cfo: 100_000,
      cfi: -10_000,
      cff: 0,
      capex: 10_000,
      fcf: 90_000,
      auditor_opinion: '無保留意見',
      is_unqualified_opinion: 1,
      is_estimated: false,
    }))
  );
  withSyntheticStock(
    pbSid,
    () => {
      const pbRes = peValuation({ stock_id: pbSid, cash_div: 2 });
      assert.equal(pbRes.status, '完成');
      assert.equal(pbRes.valuation_mode, 'PB');
      const pbTable = pbRes.pb_table as Array<{ year: number; avg_close: number; adj_avg_close?: number; adj_close_end?: number }>;
      const pb2025 = pbTable.find((r) => r.year === 2025);
      assert.ok(pb2025);
      assert.equal(pb2025.avg_close, 65);
      assert.equal(pb2025.adj_avg_close, 58.12);
      assert.equal(pb2025.adj_close_end, 61.34);
    },
    {
      company: { industry_code: '17', industry_name: '金融保險業', ind_code: '17', ind_name: '金融保險業', industry: '金融保險業' },
      monthly: makeMonthlySequence(pbSid, 2026, 6, 18, () => 8),
      mops: pbMops,
      prices: [
        { stock_id: pbSid, year: 2024, year_tw: '113', price_high: 70, price_low: 48, avg_close: 58, adj_avg_close: 49.5, adj_close_end: 53.2, trade_volume: 1000 },
        { stock_id: pbSid, year: 2025, year_tw: '114', price_high: 78, price_low: 54, avg_close: 65, adj_avg_close: 58.123, adj_close_end: 61.344, trade_volume: 1000 },
      ],
      bwibbu: { close_price: 60, pb_ratio: 1.5, pe_ratio: 10 },
    }
  );
});

test('peValuation exposes full historical_price_range across all collected annual_prices and drawdown_20 low/position metrics', () => {
  const res = peValuation({ stock_id: '2330' });
  assert.equal(res.status, '完成');
  const hr = res.historical_price_range as {
    years_count: number;
    start_year: number;
    end_year: number;
    hist_high: number;
    hist_high_year: number;
    hist_low: number;
    hist_low_year: number;
    overall_high: number;
    overall_low: number;
    position_pct: number;
    annual_series: Array<{ year: number; price_high: number; price_low: number }>;
  };
  assert.ok(hr, 'historical_price_range should be present');
  assert.ok(hr.years_count >= 5);
  assert.ok(hr.overall_high >= hr.hist_high);
  assert.ok(hr.overall_low <= hr.hist_low);
  assert.ok(hr.overall_high > hr.overall_low);
  assert.ok(hr.position_pct >= 0 && hr.position_pct <= 100);
  assert.equal(hr.annual_series.length, hr.years_count);
  assert.equal(hr.annual_series[0].year, hr.start_year);
  assert.equal(hr.annual_series[hr.annual_series.length - 1].year, hr.end_year);

  const spec = res.spec_evaluation as {
    section5_exit_rules: {
      rules: Array<{ id: string; metrics: Record<string, number | null> }>;
    };
  };
  const ddRule = spec.section5_exit_rules.rules.find((r) => r.id === 'drawdown_20');
  assert.ok(ddRule);
  assert.equal(ddRule.metrics.all_time_high, hr.overall_high);
  assert.equal(ddRule.metrics.all_time_low, hr.overall_low);
  assert.equal(ddRule.metrics.hist_high_year, hr.hist_high_year);
  assert.equal(ddRule.metrics.hist_low_year, hr.hist_low_year);
  assert.equal(ddRule.metrics.range_position_pct, hr.position_pct);
});

test('evaluateUnifiedTierClassification covers Tier 0-4, minor flaws, hard fails, DSO exclusion, CCC retention, and N/A annotation', () => {
  const makeBaseFixtures = () => ({
    financialEvaluation: {
      checklist: [
        { id: 1, passed: true, detail: '市值 500 億' },
        { id: 2, passed: true, detail: '成長 +15%' },
        { id: 3, passed: true, detail: 'CFO/FCF 正向' },
        { id: 4, passed: true, detail: '含金量合格' },
        { id: 5, passed: true, detail: '甲類' },
        { id: 6, passed: true, detail: 'GAP <= 0' },
        { id: 7, passed: true, detail: 'CCC 正常' },
        { id: 8, passed: true, detail: '無保留意見' },
        { id: 9, passed: true, detail: 'R/R 達標' },
      ],
      industry_comparison: {
        company_gross_margin: 35,
        company_op_expense_ratio: 12,
        company_op_conversion_rate: 80,
        company_dso: 999, // DSO 必須被完全排除，極端值亦不應影響評級
      },
      cash_flow_matrix: {
        cfo_ratio: 120,
        fcf_ratio: 60,
      },
    },
    specEvaluation: {
      section2_thresholds: {
        operational_checks: [
          { id: 'rev_vs_inv', title: '營收 vs. 存貨', status: 'pass', passed: true, detail: 'OK' },
          { id: 'rev_vs_ar', title: '營收 vs. 應收帳款', status: 'pass', passed: true, detail: 'OK' },
          { id: 'gp_vs_rev', title: '毛利 vs. 營收', status: 'pass', passed: true, detail: 'OK' },
          { id: 'rev_vs_sell', title: '營收 vs. 銷貨費用', status: 'pass', passed: true, detail: 'OK' },
          { id: 'rev_vs_bad_debt', title: '營收 vs. 備抵呆帳', status: 'pass', passed: true, detail: 'OK' },
        ],
        structure_checks: [
          { id: 'cash_ratio', title: '現金部位佔比', status: 'pass', passed: true, detail: '18%' },
          { id: 'debt_ratio', title: '負債比率', status: 'pass', passed: true, detail: '35%' },
          { id: 'cfo_to_ni', title: '獲利含金量', status: 'pass', grade: 'excellent', passed: true, detail: '120%' },
        ],
      },
      section3_characteristics: {
        dso_status: 'warn', // 即使 section3 DSO 警告亦不計入評級
      },
    },
  });

  // 1. 全數通過（忽略極端 DSO） -> Tier 4
  const perfect = evaluateUnifiedTierClassification({ riskReward: 2.2, ...makeBaseFixtures() });
  assert.equal(perfect.tier, 4);
  assert.equal(perfect.core_failed_count, 0);
  assert.equal(perfect.minor_failed_count, 0);
  assert.equal(perfect.na_count, 0);

  // 2. R/R < 1.5 -> Tier 0
  const lowRr = evaluateUnifiedTierClassification({ riskReward: 1.2, ...makeBaseFixtures() });
  assert.equal(lowRr.tier, 0);

  // 3. 滾動增量單項未過 -> 小瑕疵 -> Tier 3
  const minorInc = makeBaseFixtures();
  minorInc.specEvaluation.section2_thresholds.operational_checks[2].passed = false;
  minorInc.specEvaluation.section2_thresholds.operational_checks[2].status = 'fail';
  const resInc = evaluateUnifiedTierClassification({ riskReward: 2.0, ...minorInc });
  assert.equal(resInc.tier, 3);
  assert.equal(resInc.core_failed_count, 0);
  assert.equal(resInc.minor_failed_count, 1);

  // 4. 現金部位佔比偏離 10%~25% -> 小瑕疵 -> Tier 3
  const minorCash = makeBaseFixtures();
  minorCash.specEvaluation.section2_thresholds.structure_checks[0].passed = false;
  minorCash.specEvaluation.section2_thresholds.structure_checks[0].status = 'fail';
  const resCash = evaluateUnifiedTierClassification({ riskReward: 2.0, ...minorCash });
  assert.equal(resCash.tier, 3);
  assert.equal(resCash.minor_failed_count, 1);

  // 5. CFO/NI 介於 50%~100% (qualified) -> 小瑕疵 -> Tier 3
  const minorCfo = makeBaseFixtures();
  minorCfo.specEvaluation.section2_thresholds.structure_checks[2].grade = 'qualified';
  const resCfo = evaluateUnifiedTierClassification({ riskReward: 2.0, ...minorCfo });
  assert.equal(resCfo.tier, 3);
  assert.equal(resCfo.minor_failed_count, 1);

  // 6. 毛利率 <= 10%、費用率 >= 20%、營業淨利轉化率 <= 60% -> 硬傷 -> 降至 Tier 2（不可列為 Tier 3/4）
  const hardGm = makeBaseFixtures();
  hardGm.financialEvaluation.industry_comparison.company_gross_margin = 9.5;
  assert.equal(evaluateUnifiedTierClassification({ riskReward: 2.0, ...hardGm }).tier, 2);

  const hardOpex = makeBaseFixtures();
  hardOpex.financialEvaluation.industry_comparison.company_op_expense_ratio = 22.0;
  assert.equal(evaluateUnifiedTierClassification({ riskReward: 2.0, ...hardOpex }).tier, 2);

  const hardConv = makeBaseFixtures();
  hardConv.financialEvaluation.industry_comparison.company_op_conversion_rate = 55.0;
  assert.equal(evaluateUnifiedTierClassification({ riskReward: 2.0, ...hardConv }).tier, 2);

  // 7. CCC 未通過保留為硬傷 -> 降至 Tier 2
  const hardCcc = makeBaseFixtures();
  hardCcc.financialEvaluation.checklist[6].passed = false;
  const resCcc = evaluateUnifiedTierClassification({ riskReward: 2.0, ...hardCcc });
  assert.equal(resCcc.tier, 2);
  assert.ok(resCcc.failed_core_items.some((i) => i.id === 'ccc_cycle'));

  // 8. N/A 不扣分、不影響滿分 Tier 4，但必須列於 na_items / na_count
  const withNa = makeBaseFixtures();
  withNa.specEvaluation.section2_thresholds.operational_checks[4].passed = null as unknown as boolean;
  withNa.specEvaluation.section2_thresholds.operational_checks[4].status = 'na';
  const resNa = evaluateUnifiedTierClassification({ riskReward: 2.0, ...withNa });
  assert.equal(resNa.tier, 4);
  assert.equal(resNa.na_count, 1);
  assert.equal(resNa.na_items[0].id, 'op_rev_vs_bad_debt');

  // 9. 多項硬傷使通過率 < 55% -> Tier 1
  const lowTier1 = makeBaseFixtures();
  for (const id of [1, 2, 3, 5, 6, 7, 8]) {
    const item = lowTier1.financialEvaluation.checklist.find((c) => c.id === id);
    if (item) item.passed = false;
  }
  lowTier1.financialEvaluation.industry_comparison.company_gross_margin = 5;
  lowTier1.financialEvaluation.industry_comparison.company_op_expense_ratio = 30;
  lowTier1.financialEvaluation.industry_comparison.company_op_conversion_rate = 40;
  lowTier1.financialEvaluation.cash_flow_matrix.fcf_ratio = 10;
  lowTier1.specEvaluation.section2_thresholds.structure_checks[2].grade = 'fail';
  lowTier1.specEvaluation.section2_thresholds.structure_checks[2].passed = false;
  const resTier1 = evaluateUnifiedTierClassification({ riskReward: 2.0, ...lowTier1 });
  assert.equal(resTier1.tier, 1);
  assert.ok(resTier1.financial_ratio < 0.55);
});

