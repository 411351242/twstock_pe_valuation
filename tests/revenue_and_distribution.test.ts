import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasConsecutiveRecentMonths,
  normalizeFinMindMonthlyRevenues,
} from '../src/revenueFetcher.js';
import {
  buildMetricDistribution,
  MARKET_CAP_DISTRIBUTION_EDGES,
  resolveMarkerBinIndex,
} from '../src/industryDistribution.js';
import { evaluateFinancialCriteria } from '../src/financialEvaluator.js';

test('hasConsecutiveRecentMonths detects consecutive 12-month continuity and gaps', () => {
  const mkRow = (year: number, month: number) => ({
    stock_id: '2330',
    year,
    month,
    data_ym: `${year - 1911}${String(month).padStart(2, '0')}`,
    rev_month: 250000000,
    rev_ytd: 0,
    rev_last_year: 200000000,
    rev_month_ly: 200000000,
    rev_yoy_pct: 25,
    rev_mom_pct: 2,
    company_name: '台積電',
  });

  // 2025/12 -> 2026/11 (12 consecutive months across year boundary)
  const continuous = [
    mkRow(2025, 12),
    ...Array.from({ length: 11 }, (_, i) => mkRow(2026, i + 1)),
  ];
  assert.equal(hasConsecutiveRecentMonths(continuous, 12), true);

  // Missing 2026/08 creates a gap
  const withGap = continuous.filter((r) => !(r.year === 2026 && r.month === 8));
  assert.equal(hasConsecutiveRecentMonths(withGap, 12), false);

  // Sparse 3-month snapshot (e.g. 06, 07, 11)
  const sparse3 = [mkRow(2026, 6), mkRow(2026, 7), mkRow(2026, 11)];
  assert.equal(hasConsecutiveRecentMonths(sparse3, 12), false);
});

test('normalizeFinMindMonthlyRevenues converts NTD to thousands, computes YoY/MoM/YTD, and preserves existing TWSE rows', () => {
  const existingTwse = [
    {
      stock_id: '2330',
      year: 2026,
      month: 11,
      data_ym: '11511',
      rev_month: 343613697,
      rev_ytd: 3485732000,
      rev_last_year: 276058000,
      rev_month_ly: 276058000,
      rev_yoy_pct: 24.47,
      rev_mom_pct: -6.49,
      company_name: '台積電',
    },
  ];

  const finmindRows = [
    // Prior year months (2025/10, 2025/11)
    { revenue_year: 2025, revenue_month: 10, revenue: 314240000000 },
    { revenue_year: 2025, revenue_month: 11, revenue: 276058000000 },
    // Current year months (2026/01 .. 2026/11)
    { revenue_year: 2026, revenue_month: 1, revenue: 293288000000 },
    { revenue_year: 2026, revenue_month: 2, revenue: 260000000000 },
    { revenue_year: 2026, revenue_month: 3, revenue: 285000000000 },
    { revenue_year: 2026, revenue_month: 4, revenue: 300000000000 },
    { revenue_year: 2026, revenue_month: 5, revenue: 310000000000 },
    { revenue_year: 2026, revenue_month: 6, revenue: 315000000000 },
    { revenue_year: 2026, revenue_month: 7, revenue: 320000000000 },
    { revenue_year: 2026, revenue_month: 8, revenue: 325000000000 },
    { revenue_year: 2026, revenue_month: 9, revenue: 330000000000 },
    { revenue_year: 2026, revenue_month: 10, revenue: 367473000000 },
    // Duplicate 2026/11 in FinMind — existing TWSE row must take precedence
    { revenue_year: 2026, revenue_month: 11, revenue: 343000000000 },
  ];

  const merged = normalizeFinMindMonthlyRevenues('2330', '台積電', finmindRows, existingTwse);
  assert.equal(merged.length, 13);
  assert.equal(merged[0].year, 2026);
  assert.equal(merged[0].month, 11);
  // Preserved TWSE exact rev_month & rev_yoy_pct
  assert.equal(merged[0].rev_month, 343613697);
  assert.equal(merged[0].rev_yoy_pct, 24.47);

  // 2026/10 should be converted from NTD to 千元 and have computed YoY vs 2025/10 & MoM vs 2026/09
  const oct2026 = merged.find((r) => r.year === 2026 && r.month === 10)!;
  assert.ok(oct2026);
  assert.equal(oct2026.rev_month, 367473000);
  assert.equal(oct2026.rev_last_year, 314240000);
  assert.ok(Math.abs(oct2026.rev_yoy_pct - ((367473000 - 314240000) / 314240000) * 100) < 0.01);
  assert.ok(Math.abs(oct2026.rev_mom_pct - ((367473000 - 330000000) / 330000000) * 100) < 0.01);
  assert.ok(oct2026.rev_ytd > 3000000000);
});

test('buildMetricDistribution computes mean, median, rank, PR, and tail bins accurately', () => {
  const skewedPeers = [
    { stock_id: 'A', name: '甲公司', value: 5 },
    { stock_id: 'B', name: '乙公司', value: 8 },
    { stock_id: 'C', name: '丙公司', value: 10 },
    { stock_id: 'D', name: '丁公司', value: 12 },
    { stock_id: 'E', name: '戊公司', value: 15 },
    { stock_id: 'F', name: '己公司', value: 20 },
    { stock_id: 'G', name: '庚公司', value: 80 },
  ];

  const dist = buildMetricDistribution(skewedPeers, {
    metric_key: 'net_margin',
    label: '稅後淨利率',
    unit: '%',
    higher_is_better: true,
    total_peers: 7,
    company_stock_id: 'F',
    company_name: '己公司',
    company_value: 20,
  });

  assert.equal(dist.sample_count, 7);
  assert.equal(dist.is_sparse, false);
  // Mean = (5+8+10+12+15+20+80)/7 = 21.4, Median = 12.0
  assert.equal(dist.median, 12);
  assert.equal(dist.mean, 21.4);
  assert.notEqual(dist.mean, dist.median);
  // Rank of 20 among [80, 20, 15, 12, 10, 8, 5] is 2/7, PR = 5/6 * 100 = 83
  assert.equal(dist.company_rank, 2);
  assert.equal(dist.company_percentile, 83);
  assert.ok(dist.company_bin_index !== null && dist.bins[dist.company_bin_index].has_company);
  assert.equal(dist.bins.reduce((s, b) => s + b.count, 0), 7);
});

test('buildMetricDistribution respects lower_is_better for CCC and fixed brackets for market_cap', () => {
  const cccDist = buildMetricDistribution(
    [
      { stock_id: '1', name: '快', value: 25 },
      { stock_id: '2', name: '中', value: 55 },
      { stock_id: '3', name: '慢', value: 95 },
    ],
    {
      metric_key: 'ccc',
      label: 'CCC',
      unit: '天',
      higher_is_better: false,
      total_peers: 3,
      company_stock_id: '1',
      company_name: '快',
      company_value: 25,
    }
  );
  // Lowest CCC should be Rank 1 and PR 100
  assert.equal(cccDist.company_rank, 1);
  assert.equal(cccDist.company_percentile, 100);

  // Sparse flag when < 3 samples
  const sparseDist = buildMetricDistribution([{ stock_id: '1', name: '獨', value: 100 }], {
    metric_key: 'cfo_ratio',
    label: 'CFO比',
    unit: '%',
    higher_is_better: true,
    total_peers: 20,
    company_stock_id: '1',
    company_value: 100,
  });
  assert.equal(sparseDist.is_sparse, true);

  // Market cap fixed brackets handle mega-cap outlier + 200B threshold marker
  const capDist = buildMetricDistribution(
    [
      { stock_id: 'S1', name: '小', value: 35 },
      { stock_id: 'S2', name: '門檻旁', value: 195 },
      { stock_id: 'S3', name: '中', value: 600 },
      { stock_id: '2330', name: '台積電', value: 270000 },
    ],
    {
      metric_key: 'market_cap',
      label: '總市值規模',
      unit: '億元',
      higher_is_better: true,
      total_peers: 4,
      company_stock_id: '2330',
      company_name: '台積電',
      company_value: 270000,
      threshold_value: 200,
      threshold_label: '200億門檻',
      fixed_edges: MARKET_CAP_DISTRIBUTION_EDGES,
    }
  );
  assert.equal(capDist.bins.length, MARKET_CAP_DISTRIBUTION_EDGES.length);
  assert.equal(capDist.company_bin_index, MARKET_CAP_DISTRIBUTION_EDGES.length - 1);
  assert.equal(capDist.company_rank, 1);
  assert.ok(capDist.threshold_bin_index !== null);
  const resolved = resolveMarkerBinIndex(capDist.bins, 200);
  assert.ok(resolved !== null && resolved >= 1.4 && resolved <= 1.6);
});

test('evaluateFinancialCriteria exposes full industry distributions and Checklist #1 market_cap_distribution', () => {
  const fe = evaluateFinancialCriteria({
    stockId: '2330',
    industryCode: '24',
    priceCurrent: 1050,
    sharesOutstanding: 25_932_000_000,
    epsThisYear: 46,
    revenueGrowthRate: 0.25,
    bestRiskReward: 2.2,
    upside: 0.35,
    downside: 0.16,
    bwibbu: { pe_ratio: 22.8, pb_ratio: 6.4, div_yield: 1.7 },
    avgNetMargin: 0.4,
    valuationMode: 'PE',
  });

  const indComp = fe.industry_comparison as {
    distributions: Record<string, { sample_count: number; bins: unknown[]; mean: number; median: number }>;
  };
  assert.ok(indComp.distributions);
  for (const key of ['net_margin', 'roe', 'cfo_ratio', 'market_cap', 'ccc']) {
    const dist = indComp.distributions[key];
    assert.ok(dist, `Distribution ${key} should exist`);
    assert.ok(dist.bins.length >= 4, `Distribution ${key} should have multiple histogram bins`);
    assert.ok(Number.isFinite(dist.mean));
    assert.ok(Number.isFinite(dist.median));
  }

  const checklist = fe.checklist as Array<{
    id: number;
    chart_type: string;
    chart_data: { distribution?: { sample_count: number } };
  }>;
  assert.equal(checklist[0].chart_type, 'market_cap_distribution');
  assert.ok((checklist[0].chart_data.distribution?.sample_count ?? 0) >= 1);
});
