import test from 'node:test';
import assert from 'node:assert/strict';
import { peValuation } from '../src/valuationEngine.js';
import { evaluateFinancialCriteria } from '../src/financialEvaluator.js';
import { parseMopsIxbmlHtml } from '../src/mopsFetcher.js';
import { getNormalizedMopsQuarters, store } from '../src/store.js';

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
