import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SPEC_NA_LABEL,
  classifyBusinessModel,
  computeSafeIncremental,
  evaluateNormativeSpec,
  parseListedYearsExact,
} from '../src/specAnalyzer.js';
import { resolveDesiredHistoryDepth } from '../src/financialHistoryFetcher.js';
import { DynamicBenchmarkResult, NormalizedMopsQuarter, SpecBenchmarkMetricKey, store } from '../src/store.js';
import { peValuation } from '../src/valuationEngine.js';

function makeBench(overrides?: Partial<Record<SpecBenchmarkMetricKey, number>>): DynamicBenchmarkResult {
  const defaults: Record<SpecBenchmarkMetricKey, { median: number; mean: number }> = {
    gross_margin: { median: 28, mean: 30 },
    op_expense_ratio: { median: 15, mean: 16 },
    rd_ratio: { median: 5, mean: 6 },
    rd_ratio_delta: { median: 4, mean: 5 },
    op_conversion_rate: { median: 62, mean: 64 },
    non_op_ratio: { median: 1.5, mean: 2.0 },
    inventory_revenue_ratio: { median: 14, mean: 15 },
    dpo: { median: 55, mean: 58 },
    dio: { median: 60, mean: 62 },
    dso: { median: 52, mean: 55 },
    operating_cycle: { median: 112, mean: 117 },
    ccc: { median: 57, mean: 59 },
    ap_turnover: { median: 6.6, mean: 6.8 },
    inv_turnover: { median: 6.1, mean: 6.3 },
    ar_turnover: { median: 7.0, mean: 7.2 },
    dol: { median: 1.5, mean: 1.6 },
    dfl: { median: 1.05, mean: 1.08 },
    dtl: { median: 1.58, mean: 1.72 },
    roe: { median: 16, mean: 17 },
    net_margin: { median: 12, mean: 13 },
    asset_turnover: { median: 0.85, mean: 0.9 },
    equity_multiplier: { median: 1.6, mean: 1.7 },
  };
  const spec_metrics = {} as DynamicBenchmarkResult['spec_metrics'];
  (Object.keys(defaults) as SpecBenchmarkMetricKey[]).forEach((k) => {
    const val = overrides?.[k] ?? defaults[k].median;
    spec_metrics[k] = {
      median: val,
      mean: overrides?.[k] ?? defaults[k].mean,
      samples: 12,
      source: 'market',
    };
  });
  return {
    code: '24',
    name: '半導體業',
    pe_median: 20,
    pe_low: 14,
    pe_high: 28,
    pb_median: 2.5,
    pb_low: 1.6,
    pb_high: 3.8,
    margin_median: 22,
    growth_median: 12,
    roe_median: 18,
    net_margin_median: 18,
    asset_turnover_median: 0.75,
    equity_multiplier_median: 1.4,
    peer_count: 15,
    source: 'market',
    spec_metrics,
  };
}

function build12QuartersDesc(opts?: {
  revScaleY0?: number;
  gpScaleY0?: number;
  invY0?: number;
  arY0?: number;
  sellScaleY0?: number;
  badDebtBase?: number;
  badDebtY0?: number;
  rdY0?: number;
  cfoQuarter?: number;
  niQuarter?: number;
  ebitY0?: number;
  ebitY1?: number;
  ebtY0?: number;
  ebtY1?: number;
  cashRatio?: number;
  debtRatio?: number;
}): NormalizedMopsQuarter[] {
  const quarters: NormalizedMopsQuarter[] = [];
  // Generate 12 quarters descending: 2026Q2 .. 2023Q3 (4Q per rolling block)
  const seq: Array<{ y: number; q: number }> = [
    { y: 2026, q: 2 },
    { y: 2026, q: 1 },
    { y: 2025, q: 4 },
    { y: 2025, q: 3 },
    { y: 2025, q: 2 },
    { y: 2025, q: 1 },
    { y: 2024, q: 4 },
    { y: 2024, q: 3 },
    { y: 2024, q: 2 },
    { y: 2024, q: 1 },
    { y: 2023, q: 4 },
    { y: 2023, q: 3 },
  ];

  seq.forEach(({ y, q }, idx) => {
    const blockIdx = Math.floor(idx / 4); // 0=Y0, 1=Y-1, 2=Y-2
    const rev = blockIdx === 0 ? 1000 * (opts?.revScaleY0 ?? 1.2) : 1000;
    const gp = blockIdx === 0 ? 400 * (opts?.gpScaleY0 ?? 1.3) : 400;
    const sell = blockIdx === 0 ? 50 * (opts?.sellScaleY0 ?? 1.05) : 50;
    const rd = blockIdx === 0 ? (opts?.rdY0 ?? 80) : 60;
    const opex = sell + rd + 30;
    const opProfit = blockIdx === 0 ? (opts?.ebitY0 ?? 220) : blockIdx === 1 ? (opts?.ebitY1 ?? 160) : 150;
    const nonOp = 20;
    const pretax = blockIdx === 0 ? (opts?.ebtY0 ?? opProfit + nonOp) : blockIdx === 1 ? (opts?.ebtY1 ?? opProfit + nonOp) : opProfit + nonOp;
    const ni = opts?.niQuarter ?? Math.round(pretax * 0.8);
    const cfo = opts?.cfoQuarter ?? Math.round(ni * 1.25);

    const ta = 10000;
    const cash = Math.round(ta * (opts?.cashRatio ?? 0.18));
    const tl = Math.round(ta * (opts?.debtRatio ?? 0.35));
    const te = ta - tl;
    const inv = blockIdx === 0 ? (opts?.invY0 ?? 520) : 500;
    const ar = blockIdx === 0 ? (opts?.arY0 ?? 410) : 400;
    const ap = 350;
    const badDebt = blockIdx === 0 ? (opts?.badDebtY0 ?? 10) : (opts?.badDebtBase ?? 10);

    quarters.push({
      stock_id: '9999',
      year: y,
      quarter: q,
      standalone_revenue: rev,
      standalone_gross_profit: gp,
      standalone_operating_expenses: opex,
      standalone_selling_expenses: sell,
      standalone_rd_expenses: rd,
      standalone_operating_profit: opProfit,
      standalone_non_op: nonOp,
      standalone_pretax_income: pretax,
      standalone_net_income: ni,
      standalone_eps: 2.5,
      standalone_cfo: cfo,
      standalone_cfi: -40,
      standalone_cff: -20,
      standalone_capex: 40,
      standalone_fcf: cfo - 40,
      total_assets: ta,
      total_liabilities: tl,
      total_equity: te,
      current_assets: 5000,
      current_liabilities: 2000,
      cash_and_equivalents: cash,
      accounts_receivable: ar,
      inventories: inv,
      accounts_payable: ap,
      bad_debt_allowance: badDebt,
      bad_debt_is_flow: 0,
      standalone_bad_debt: null,
      is_unqualified_opinion: 1,
      auditor_opinion: '無保留意見',
    });
  });

  return quarters;
}

test('computeSafeIncremental handles 3Y rolling formula, 2Y fallback, and Section I.2 zero/negative base guard', () => {
  // (130 - (100 + 100)/2) / 100 = +30%
  const ok = computeSafeIncremental({
    key: 'revenue',
    label: '銷貨收入',
    unit: '千元',
    basis: 'flow_4q',
    curr: 130,
    prev1: 100,
    prev2: 100,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.pct, 30);
  assert.equal(ok.abs_diff, 30);
  assert.equal(ok.na_label, null);

  // 2Y fallback when prev2 is null
  const twoYr = computeSafeIncremental({
    key: 'revenue',
    label: '銷貨收入',
    unit: '千元',
    basis: 'flow_4q',
    curr: 120,
    prev1: 100,
    prev2: null,
  });
  assert.equal(twoYr.valid, true);
  assert.equal(twoYr.pct, 20);

  // Zero denominator guard
  const zeroBase = computeSafeIncremental({
    key: 'bad_debt',
    label: '備抵呆帳',
    unit: '千元',
    basis: 'point_bs',
    curr: 50,
    prev1: 0,
    prev2: 0,
  });
  assert.equal(zeroBase.valid, false);
  assert.equal(zeroBase.pct, null);
  assert.equal(zeroBase.abs_diff, 50);
  assert.equal(zeroBase.na_label, SPEC_NA_LABEL);

  // Negative denominator guard
  const negBase = computeSafeIncremental({
    key: 'non_op',
    label: '業外',
    unit: '千元',
    basis: 'flow_4q',
    curr: 20,
    prev1: -40,
    prev2: -20,
  });
  assert.equal(negBase.valid, false);
  assert.equal(negBase.pct, null);
  assert.equal(negBase.abs_diff, 50);
  assert.equal(negBase.na_label, SPEC_NA_LABEL);
});

test('resolveDesiredHistoryDepth caps young companies and expands mature companies', () => {
  const youngDate = `${new Date().getFullYear() - 2}0515`;
  store.companies.set('__TEST_YOUNG__', { stock_id: '__TEST_YOUNG__', listed_date: youngDate });
  try {
    const youngDepth = resolveDesiredHistoryDepth('__TEST_YOUNG__');
    assert.ok(youngDepth.desiredQuarters < 14);
    assert.ok(youngDepth.desiredPriceYears <= 4);

    const matureDepth = resolveDesiredHistoryDepth('2330');
    assert.equal(matureDepth.desiredQuarters, 14);
    assert.ok(matureDepth.fetchQuarters >= 18 && matureDepth.fetchQuarters <= 24);
    assert.equal(matureDepth.desiredPriceYears, 6);
  } finally {
    store.companies.delete('__TEST_YOUNG__');
  }
});

test('evaluateNormativeSpec Sections I-V compute checks, DuPont, B2B/B2C, and exit rules accurately', () => {
  const quarters = build12QuartersDesc({
    revScaleY0: 1.25, // +25%
    gpScaleY0: 1.35, // +35% (> rev +25%)
    invY0: 520, // +4% (< rev +25%)
    arY0: 410, // +2.5% (< rev +25%)
    sellScaleY0: 1.05, // +5% (< rev +25%)
    badDebtBase: 0, // zero base triggers Section I.2 N/A guard
    badDebtY0: 5,
    cashRatio: 0.18, // 18% within [10%, 25%]
    debtRatio: 0.35, // 35% < 60%
    ebitY0: 250, // Y0 4Q = 1000, Y1 4Q = 640 => dEBIT/EBIT = +56.25%, dRev/Rev = +25% => DOL = 2.25
    ebitY1: 160,
    ebtY0: 280, // Y0 4Q = 1120, Y1 4Q = 720 => dEBT/EBT = +55.56% => DFL = 0.99
    ebtY1: 180,
  });

  const res = evaluateNormativeSpec({
    stockId: '9999',
    company: {
      stock_id: '9999',
      short_name: '測試電子',
      industry_code: '24',
      industry_name: '半導體業',
      listed_date: '2005/06/01',
    },
    mopsQuartersDesc: quarters,
    priceCurrent: 120,
    sharesOutstanding: 100_000_000,
    annualPrices: [
      { stock_id: '9999', year: 2026, price_high: 130, price_low: 95 },
      { stock_id: '9999', year: 2025, price_high: 125, price_low: 80 },
    ],
    bwibbu: { pe_ratio: 18.5, pb_ratio: 2.8 },
    estAnnualRevenueK: 5000,
    upsideDecimal: 0.25,
    shareholding: {
      prior_period_comparison: { total_weeks_available: 12, vs_1w: { major_400_diff: 0.2 } },
      longterm_analytics: { current_major_400: 62.5, delta_12w: 0.8, delta_4w: 0.3, delta_retail_12w: -0.6 },
    },
    indBench: makeBench(),
    valuationMode: 'PE',
  });

  assert.equal(res.has_3y_baseline, true);
  assert.equal(res.section2_thresholds.operational_checks.length, 5);
  // First 4 pass, bad debt is N/A due to base = 0
  assert.equal(res.section2_thresholds.operational_checks[0].passed, true);
  assert.equal(res.section2_thresholds.operational_checks[1].passed, true);
  assert.equal(res.section2_thresholds.operational_checks[2].passed, true);
  assert.equal(res.section2_thresholds.operational_checks[3].passed, true);
  assert.equal(res.section2_thresholds.operational_checks[4].status, 'na');
  assert.equal(res.section2_thresholds.operational_checks[4].na_label, SPEC_NA_LABEL);

  // Structure checks: cash ratio pass, debt ratio pass, CFO/NI > 100% excellent
  assert.equal(res.section2_thresholds.structure_checks[0].passed, true);
  assert.equal(res.section2_thresholds.structure_checks[1].passed, true);
  assert.equal(res.section2_thresholds.structure_checks[2].grade, 'excellent');

  // Section III: B2B, > 5y mature -> PE
  assert.equal(res.section3_characteristics.business_model, 'B2B');
  assert.equal(res.section3_characteristics.lifecycle_stage, 'mature');
  assert.equal(res.section3_characteristics.primary_multiple, 'PE');
  assert.ok((res.section3_characteristics.ps_ratio ?? 0) > 0);

  // Section IV: DOL/DFL/DTL valid and DuPont identity populated
  assert.ok((res.section4_industry_comparison.leverage.dol ?? 0) > 2);
  assert.ok((res.section4_industry_comparison.leverage.dfl ?? 0) > 0.9);
  assert.ok((res.section4_industry_comparison.leverage.dtl ?? 0) > 2);
  assert.ok((res.section4_industry_comparison.dupont_3factor.company.roe ?? 0) > 0);

  // Section V: safe -> 續抱觀察
  assert.equal(res.section5_exit_rules.overall_action, '續抱觀察');
  assert.equal(res.section5_exit_rules.triggered_count, 0);
});

test('evaluateNormativeSpec triggers B2C, young-company P/S, DOL N/A guard, CFO < 50%, and Section V stop-loss/sell rules', () => {
  const recentYear = new Date().getFullYear() - 2;
  const quarters = build12QuartersDesc({
    cfoQuarter: 40,
    niQuarter: 200, // CFO/NI = 20% < 50% -> fail
    ebitY0: 100,
    ebitY1: -50, // Negative base EBIT -> DOL & DFL N/A guard
    ebtY0: 100,
    ebtY1: -50,
  });

  const bm = classifyBusinessModel({ stock_id: '2707', industry_code: '16', industry_name: '觀光餐旅' });
  assert.equal(bm.model, 'B2C');

  const res = evaluateNormativeSpec({
    stockId: '2707',
    company: {
      stock_id: '2707',
      short_name: '測試餐旅',
      industry_code: '16',
      industry_name: '觀光餐旅',
      listed_date: `${recentYear}/07/01`,
    },
    mopsQuartersDesc: quarters,
    priceCurrent: 75, // <= 100 * 0.8 = 80 -> stop-loss!
    sharesOutstanding: 50_000_000,
    annualPrices: [{ stock_id: '2707', year: 2025, price_high: 100, price_low: 60 }],
    bwibbu: { pe_ratio: 15, pb_ratio: 2.0 },
    upsideDecimal: 0.03, // <= 5% -> sell!
    shareholding: {
      prior_period_comparison: { total_weeks_available: 12, vs_1w: { major_400_diff: -0.5 } },
      longterm_analytics: { current_major_400: 45, delta_12w: -2.1, delta_4w: -1.1, delta_retail_12w: 1.8 },
    },
    indBench: makeBench(),
    valuationMode: 'PE',
  });

  // CFO/NI fail
  assert.equal(res.section2_thresholds.structure_checks[2].grade, 'fail');
  assert.equal(res.section2_thresholds.structure_checks[2].passed, false);

  // Section III: B2C + young (<5y) -> PS primary
  assert.equal(res.section3_characteristics.business_model, 'B2C');
  assert.equal(res.section3_characteristics.dso_threshold_days, 14);
  assert.equal(res.section3_characteristics.lifecycle_stage, 'young');
  assert.equal(res.section3_characteristics.primary_multiple, 'PS');

  // Section IV leverage guard
  assert.equal(res.section4_industry_comparison.leverage.dol, null);
  assert.equal(res.section4_industry_comparison.leverage.dol_na_label, SPEC_NA_LABEL);
  assert.equal(res.section4_industry_comparison.leverage.dfl, null);
  assert.equal(res.section4_industry_comparison.leverage.dtl, null);

  // Section V: all 3 triggered -> highest priority 停損
  assert.equal(res.section5_exit_rules.triggered_count, 3);
  assert.equal(res.section5_exit_rules.overall_action, '停損');
  assert.equal(res.section5_exit_rules.rules[0].triggered, true);
  assert.equal(res.section5_exit_rules.rules[1].triggered, true);
  assert.equal(res.section5_exit_rules.rules[2].triggered, true);
});

test('parseListedYearsExact parses both ROC 7-digit and ISO 8-digit dates cleanly', () => {
  const ref = new Date('2026-06-15T00:00:00Z');
  const iso = parseListedYearsExact('1994/09/05', ref);
  assert.ok(iso !== null && iso > 31 && iso < 33);

  const roc = parseListedYearsExact('0830905', ref);
  assert.ok(roc !== null && Math.abs((iso ?? 0) - roc) < 0.05);
});

test('peValuation preserves original rating/score and attaches independent spec_evaluation for PE and PB stocks', () => {
  for (const sid of ['2330', '2881']) {
    const res = peValuation({ stock_id: sid });
    assert.equal(res.status, '完成');
    assert.ok(typeof res.financial_score === 'number');
    const cls = res.classification as { tier: number; label: string };
    assert.ok(typeof cls?.tier === 'number');
    assert.ok(typeof cls?.label === 'string' && cls.label.length > 0);
    assert.ok(typeof res.best_risk_reward === 'number');

    const fe = res.financial_evaluation as Record<string, unknown>;
    assert.ok(typeof fe.passed_checklist_count === 'number');
    assert.equal(fe.total_checklist_count, 9);
    assert.ok(Array.isArray(fe.checklist));
    assert.equal((fe.checklist as unknown[]).length, 9);

    const spec = res.spec_evaluation as Record<string, any>;
    assert.ok(spec, `spec_evaluation should exist for ${sid}`);
    assert.ok(spec.section1_methodology);
    assert.equal(spec.section2_thresholds.operational_checks.length, 5);
    assert.equal(spec.section2_thresholds.structure_checks.length, 3);
    assert.ok(['B2C', 'B2B'].includes(spec.section3_characteristics.business_model));
    assert.equal(spec.section4_industry_comparison.profitability_and_expense.length, 6);
    assert.equal(spec.section4_industry_comparison.efficiency_and_turnover.length, 9);
    assert.equal(spec.section5_exit_rules.rules.length, 3);
  }
});
