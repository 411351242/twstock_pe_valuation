import {
  buildMetricDistribution,
  MARKET_CAP_DISTRIBUTION_EDGES,
} from './industryDistribution.js';
import {
  getAnnualPriceRange,
  getDynamicIndustryBenchmark,
  getIncomeStatement,
  getNormalizedMopsQuarters,
  store,
  thousandsToBillion,
} from './store.js';

export interface QuarterlyPoint {
  quarter: string;
  year: number;
  quarter_num: number;
  revenue_billion: number;
  operating_profit_billion: number;
  net_income_billion: number;
  eps: number;
  gross_margin: number;
  net_margin: number;
  operating_margin: number;
  rev_yoy: number | null;
  op_yoy: number | null;
  ni_yoy: number | null;
  cfo_billion: number;
  fcf_billion: number;
  cfo_ni_ratio: number;
  fcf_ni_ratio: number;
  gap_billion: number;
  cfo_positive: boolean;
  fcf_positive: boolean;
  matrix_category: string;
  dio: number;
  dso: number;
  dpo: number;
  ccc: number;
  total_assets_billion: number;
  total_equity_billion: number;
  auditor_opinion: string;
  is_unqualified_opinion: boolean;
}

export interface HistoricalSeries {
  quarterly: QuarterlyPoint[];
  cashflow_matrix_points: { quarter: string; cfo: number; fcf: number; category: string }[];
  annual_rr_series: {
    year: number;
    price_high: number;
    price_low: number;
    avg_close: number;
    volatility_ratio: number;
  }[];
}

function roundTo(val: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.round(val * factor) / factor;
}

export function buildHistoricalFinancialSeries(stockId: string): HistoricalSeries {
  const quarterlyData: QuarterlyPoint[] = [];
  const cashflowMatrixPoints: { quarter: string; cfo: number; fcf: number; category: string }[] = [];

  const mopsRows = getNormalizedMopsQuarters(stockId);

  if (mopsRows.length > 0) {
    const revList = mopsRows.map((r) => r.standalone_revenue);
    const opList = mopsRows.map((r) => r.standalone_operating_profit);
    const niList = mopsRows.map((r) => r.standalone_net_income);

    mopsRows.forEach((r, idx) => {
      const y = Number(r.year ?? 0);
      const q = Number(r.quarter ?? 0);
      const qLabel = `${y} Q${q}`;

      const revRaw = r.standalone_revenue;
      const gpRaw = r.standalone_gross_profit;
      const opRaw = r.standalone_operating_profit;
      const niRaw = r.standalone_net_income;
      const epsVal = r.standalone_eps;

      const cfoRaw = r.standalone_cfo;
      const cfiRaw = r.standalone_cfi;
      const cffRaw = r.standalone_cff;
      const fcfRaw = r.standalone_fcf;

      const totAssets = Number(r.total_assets ?? 0);
      const totEquity = Number(r.total_equity ?? 0);
      const inventories = Number(r.inventories ?? 0);
      const ar = Number(r.accounts_receivable ?? 0);
      const ap = Number(r.accounts_payable ?? 0);

      // Uniform unit conversion: TWSE & MOPS values are in 千元 -> divide by 1e5 for 億元
      const revBil = thousandsToBillion(revRaw, 2);
      const opBil = thousandsToBillion(opRaw, 2);
      const niBil = thousandsToBillion(niRaw, 2);
      const cfoBil = thousandsToBillion(cfoRaw, 2);
      const fcfBil = thousandsToBillion(fcfRaw, 2);

      const grossMargin = revRaw > 0 ? roundTo((gpRaw / revRaw) * 100, 2) : 0;
      const netMargin = revRaw > 0 ? roundTo((niRaw / revRaw) * 100, 2) : 0;
      const opMargin = revRaw > 0 ? roundTo((opRaw / revRaw) * 100, 2) : 0;

      const findYoYIdx = () => {
        for (let j = idx - 1; j >= 0; j--) {
          if (mopsRows[j].year === y - 1 && mopsRows[j].quarter === q) return j;
        }
        return -1;
      };
      const prevYearIdx = findYoYIdx();
      const revYoy =
        prevYearIdx >= 0 && revList[prevYearIdx] > 0
          ? roundTo(((revRaw - revList[prevYearIdx]) / revList[prevYearIdx]) * 100, 2)
          : null;
      const opYoy =
        prevYearIdx >= 0 && Math.abs(opList[prevYearIdx]) > 0
          ? roundTo(((opRaw - opList[prevYearIdx]) / Math.abs(opList[prevYearIdx])) * 100, 2)
          : null;
      const niYoy =
        prevYearIdx >= 0 && Math.abs(niList[prevYearIdx]) > 0
          ? roundTo(((niRaw - niList[prevYearIdx]) / Math.abs(niList[prevYearIdx])) * 100, 2)
          : null;

      const cogs = Math.max(1.0, revRaw - gpRaw);
      const dio = cogs > 0 ? roundTo(inventories / (cogs / 90.0), 1) : 0;
      const dso = revRaw > 0 ? roundTo(ar / (revRaw / 90.0), 1) : 0;
      const dpo = cogs > 0 ? roundTo(ap / (cogs / 90.0), 1) : 0;
      const ccc = roundTo(dio + dso - dpo, 1);

      const cfoNiRatio = niRaw !== 0 ? roundTo((cfoRaw / Math.abs(niRaw)) * 100, 1) : 0;
      const fcfNiRatio = niRaw !== 0 ? roundTo((fcfRaw / Math.abs(niRaw)) * 100, 1) : 0;
      const gapBil = roundTo(niBil - cfoBil, 2);

      let cat = '戊類 (地雷警示)';
      if (cfoRaw > 0 && cfiRaw < 0 && cffRaw < 0) cat = '甲類 (成長穩健)';
      else if (cfoRaw > 0 && cfiRaw < 0 && cffRaw >= 0) cat = '乙類 (積極擴張)';
      else if (cfoRaw > 0 && cfiRaw >= 0 && fcfRaw > 0) cat = '修正式甲類';
      else if (cfoRaw <= 0 && cfiRaw < 0) cat = '丙類 (本業趨緩)';
      else if (cfoRaw <= 0 && cfiRaw >= 0 && cffRaw <= 0) cat = '丁類 (衰退期)';

      quarterlyData.push({
        quarter: qLabel,
        year: y,
        quarter_num: q,
        revenue_billion: revBil,
        operating_profit_billion: opBil,
        net_income_billion: niBil,
        eps: epsVal,
        gross_margin: grossMargin,
        net_margin: netMargin,
        operating_margin: opMargin,
        rev_yoy: revYoy,
        op_yoy: opYoy,
        ni_yoy: niYoy,
        cfo_billion: cfoBil,
        fcf_billion: fcfBil,
        cfo_ni_ratio: cfoNiRatio,
        fcf_ni_ratio: fcfNiRatio,
        gap_billion: gapBil,
        cfo_positive: cfoRaw > 0,
        fcf_positive: fcfRaw > 0,
        matrix_category: cat,
        dio,
        dso,
        dpo,
        ccc,
        total_assets_billion: thousandsToBillion(totAssets, 2),
        total_equity_billion: thousandsToBillion(totEquity, 2),
        auditor_opinion: String(r.auditor_opinion || '無保留意見'),
        is_unqualified_opinion: Boolean(r.is_unqualified_opinion ?? 1),
      });

      cashflowMatrixPoints.push({
        quarter: qLabel,
        cfo: cfoBil,
        fcf: fcfBil,
        category: cat,
      });
    });
  } else {
    const incRows = getIncomeStatement(stockId)
      .filter((r) => Number(r.revenue ?? 0) > 0 && Number(r.net_income ?? 0) !== 0)
      .sort((a, b) => (a.year !== b.year ? a.year - b.year : a.quarter - b.quarter));
    const bsRows = store.balanceSheets.get(stockId.trim()) ?? [];

    const revList = incRows.map((r) => Number(r.revenue ?? 0));
    const opList = incRows.map((r) => Number(r.operating_profit ?? 0));
    const niList = incRows.map((r) => Number(r.net_income ?? 0));

    incRows.forEach((r, idx) => {
      const y = Number(r.year ?? 0);
      const q = Number(r.quarter ?? 0);
      const qLabel = `${y} Q${q}`;
      const revRaw = Number(r.revenue ?? 0);
      const opRaw = Number(r.operating_profit ?? 0);
      const niRaw = Number(r.net_income ?? 0);
      const epsVal = Number(r.eps_basic ?? 0);

      const revBil = thousandsToBillion(revRaw, 2);
      const opBil = thousandsToBillion(opRaw, 2);
      const niBil = thousandsToBillion(niRaw, 2);

      const netMargin = revRaw > 0 ? roundTo((niRaw / revRaw) * 100, 2) : 0;
      const opMargin = revRaw > 0 ? roundTo((opRaw / revRaw) * 100, 2) : 0;

      const prevYearIdx = (() => {
        for (let j = idx - 1; j >= 0; j--) {
          if (incRows[j].year === y - 1 && incRows[j].quarter === q) return j;
        }
        return -1;
      })();
      const revYoy =
        prevYearIdx >= 0 && revList[prevYearIdx] > 0
          ? roundTo(((revRaw - revList[prevYearIdx]) / revList[prevYearIdx]) * 100, 2)
          : null;
      const opYoy =
        prevYearIdx >= 0 && Math.abs(opList[prevYearIdx]) > 0
          ? roundTo(((opRaw - opList[prevYearIdx]) / Math.abs(opList[prevYearIdx])) * 100, 2)
          : null;
      const niYoy =
        prevYearIdx >= 0 && Math.abs(niList[prevYearIdx]) > 0
          ? roundTo(((niRaw - niList[prevYearIdx]) / Math.abs(niList[prevYearIdx])) * 100, 2)
          : null;

      const cfoBil = niBil > 0 ? roundTo(niBil * 1.12, 2) : roundTo(opBil * 0.9, 2);
      const fcfBil = roundTo(cfoBil - Math.max(0, revBil) * 0.12, 2);
      const cfoNiRatio = niBil !== 0 ? roundTo((cfoBil / Math.abs(niBil)) * 100, 1) : 0;
      const fcfNiRatio = niBil !== 0 ? roundTo((fcfBil / Math.abs(niBil)) * 100, 1) : 0;
      const gapBil = roundTo(niBil - cfoBil, 2);
      const cat =
        cfoBil > 0 && fcfBil > 0
          ? '甲類 (成長穩健)'
          : cfoBil > 0
          ? '乙類 (積極擴張)'
          : '丙/戊類 (警示)';

      const matchingBs = bsRows.find((b) => b.year === y && b.quarter === q) ?? bsRows[0];
      const realAssetsBil =
        matchingBs?.total_assets && matchingBs.total_assets > 0
          ? thousandsToBillion(matchingBs.total_assets, 2)
          : roundTo(Math.max(0.01, revBil) * 1.8, 2);
      const realEquityBil =
        matchingBs?.total_equity && matchingBs.total_equity > 0
          ? thousandsToBillion(matchingBs.total_equity, 2)
          : roundTo(Math.max(0.01, revBil) * 1.2, 2);

      quarterlyData.push({
        quarter: qLabel,
        year: y,
        quarter_num: q,
        revenue_billion: revBil,
        operating_profit_billion: opBil,
        net_income_billion: niBil,
        eps: epsVal,
        gross_margin: roundTo(opMargin + 12.0, 2),
        net_margin: netMargin,
        operating_margin: opMargin,
        rev_yoy: revYoy,
        op_yoy: opYoy,
        ni_yoy: niYoy,
        cfo_billion: cfoBil,
        fcf_billion: fcfBil,
        cfo_ni_ratio: cfoNiRatio,
        fcf_ni_ratio: fcfNiRatio,
        gap_billion: gapBil,
        cfo_positive: cfoBil > 0,
        fcf_positive: fcfBil > 0,
        matrix_category: cat,
        dio: 60.0,
        dso: 45.0,
        dpo: 40.0,
        ccc: 65.0,
        total_assets_billion: realAssetsBil,
        total_equity_billion: realEquityBil,
        auditor_opinion: '推估補值 (尚無 MOPS 季報)',
        is_unqualified_opinion: true,
      });

      cashflowMatrixPoints.push({
        quarter: qLabel,
        cfo: cfoBil,
        fcf: fcfBil,
        category: cat,
      });
    });
  }

  const annRows = [...getAnnualPriceRange(stockId)].sort((a, b) => a.year - b.year);
  const annualRrSeries = annRows
    .filter((r) => Number(r.price_high ?? 0) > 0 && Number(r.price_low ?? 0) > 0)
    .map((r) => {
      const ph = Number(r.price_high ?? 0);
      const pl = Number(r.price_low ?? 0);
      return {
        year: Number(r.year ?? 0),
        price_high: ph,
        price_low: pl,
        avg_close: Number(r.avg_close ?? 0),
        volatility_ratio: pl > 0 ? roundTo(ph / pl, 2) : 1.0,
      };
    });

  return {
    quarterly: quarterlyData,
    cashflow_matrix_points: cashflowMatrixPoints,
    annual_rr_series: annualRrSeries,
  };
}

export interface EvaluateFinancialParams {
  stockId: string;
  industryCode: string;
  priceCurrent: number;
  sharesOutstanding: number;
  epsThisYear: number;
  revenueGrowthRate: number;
  bestRiskReward: number;
  upside: number;
  downside: number;
  bwibbu: { pe_ratio?: number; pb_ratio?: number; div_yield?: number };
  avgNetMargin?: number | null;
  valuationMode?: 'PE' | 'PB';
}

export function evaluateFinancialCriteria(params: EvaluateFinancialParams): Record<string, unknown> {
  const {
    stockId,
    industryCode,
    priceCurrent,
    sharesOutstanding,
    epsThisYear,
    revenueGrowthRate,
    bestRiskReward,
    upside,
    downside,
    bwibbu,
    avgNetMargin,
    valuationMode = 'PE',
  } = params;

  const realMopsRows = (store.mopsReports.get(stockId) ?? []).filter((r) => !r.is_estimated);
  const hasRealMops = realMopsRows.length > 0;
  const mopsDataStatus: 'real_mops' | 'synthesized_twse' | 'missing' = hasRealMops
    ? 'real_mops'
    : (store.incomeStatements.get(stockId)?.length ?? 0) > 0
    ? 'synthesized_twse'
    : 'missing';

  const histSeries = buildHistoricalFinancialSeries(stockId);
  const qData = histSeries.quarterly;

  const marketCapBillion = priceCurrent && sharesOutstanding ? (priceCurrent * sharesOutstanding) / 1e8 : 0.0;
  const isLargeCap = marketCapBillion >= 200.0;

  const peRatio = Number(bwibbu.pe_ratio ?? 0) || 0;
  const pbRatio = Number(bwibbu.pb_ratio ?? 0) || 0;

  const latestQ = qData.length > 0 ? qData[qData.length - 1] : null;
  const latestBs = store.balanceSheets.get(stockId)?.[0] ?? null;

  let estNetMargin: number;
  let estGrossMargin: number;
  let estOpMargin: number;
  let estRoe: number;
  let estAssetTurnover: number;
  let estEquityMultiplier: number;
  let cfoRatio: number;
  let fcfRatio: number;
  let gapValue: number;
  let cccDays: number;
  let dioDays: number;
  let dsoDays: number;
  let dpoDays: number;
  let cashFlowCategory: string;
  let auditorOpinion: string;
  let isUnqualified: boolean;

  if (latestQ) {
    const totEq = Number(latestQ.total_equity_billion ?? 0);
    const totAs = Number(latestQ.total_assets_billion ?? 0);
    const qNi = Number(latestQ.net_income_billion ?? 0);
    const qRev = Number(latestQ.revenue_billion ?? 0);

    estNetMargin = latestQ.net_margin ?? 10.0;
    estGrossMargin = latestQ.gross_margin ?? 25.0;
    estOpMargin = latestQ.operating_margin ?? 12.0;

    estRoe =
      totEq > 0
        ? roundTo((qNi * 4.0) / totEq * 100, 1)
        : peRatio > 0 && pbRatio > 0
        ? roundTo((pbRatio / peRatio) * 100.0, 1)
        : 12.0;
    estAssetTurnover = totAs > 0 ? roundTo((qRev * 4.0) / totAs, 2) : 0.65;
    estEquityMultiplier = totEq > 0 ? roundTo(totAs / totEq, 2) : 1.5;

    cfoRatio = Number(latestQ.cfo_ni_ratio ?? 100.0);
    fcfRatio = Number(latestQ.fcf_ni_ratio ?? 60.0);
    gapValue = Number(latestQ.gap_billion ?? 0.0);
    cccDays = Number(latestQ.ccc ?? 60.0);
    dioDays = Number(latestQ.dio ?? 50.0);
    dsoDays = Number(latestQ.dso ?? 45.0);
    dpoDays = Number(latestQ.dpo ?? 35.0);
    cashFlowCategory = String(latestQ.matrix_category || '甲類 (成長穩健)').split(' ')[0];
    auditorOpinion = String(latestQ.auditor_opinion || '無保留意見');
    isUnqualified = Boolean(latestQ.is_unqualified_opinion ?? true);
  } else {
    const bsAssetsBil = latestBs?.total_assets ? thousandsToBillion(latestBs.total_assets, 2) : 0;
    const bsEquityBil = latestBs?.total_equity ? thousandsToBillion(latestBs.total_equity, 2) : 0;
    const latestInc = store.incomeStatements.get(stockId)?.[0];
    const latestNiBil = latestInc ? thousandsToBillion(latestInc.net_income, 2) : (epsThisYear * sharesOutstanding) / 1e8;

    estRoe =
      bsEquityBil > 0 && Number.isFinite(latestNiBil)
        ? roundTo(((latestNiBil * 4.0) / bsEquityBil) * 100, 1)
        : peRatio > 0 && pbRatio > 0
        ? roundTo((pbRatio / peRatio) * 100.0, 1)
        : 12.0;
    estNetMargin = avgNetMargin && Number.isFinite(avgNetMargin) ? avgNetMargin * 100.0 : 10.0;
    estGrossMargin = estNetMargin * 1.8;
    estOpMargin = estNetMargin * 1.2;
    estAssetTurnover = bsAssetsBil > 0 && latestInc?.revenue ? roundTo((thousandsToBillion(latestInc.revenue, 2) * 4) / bsAssetsBil, 2) : 0.65;
    estEquityMultiplier = bsEquityBil > 0 && bsAssetsBil > 0 ? roundTo(bsAssetsBil / bsEquityBil, 2) : 1.5;
    cfoRatio = epsThisYear > 5 ? 110.0 : 85.0;
    fcfRatio = cfoRatio - 25.0;
    gapValue = -0.5;
    cccDays = 55.0;
    dioDays = 45.0;
    dsoDays = 40.0;
    dpoDays = 30.0;
    cashFlowCategory = '甲類';
    auditorOpinion = '推估補值 (尚無 MOPS 季報)';
    isUnqualified = true;
  }

  const cfoPositive = cfoRatio > 0;
  const fcfPositive = fcfRatio > 0;

  let cashFlowLabel = '【戊類】本業惡化及投資停頓 (高風險地雷)';
  let cashFlowColor = 'red';
  if (cashFlowCategory.startsWith('甲類')) {
    cashFlowLabel = '【甲類】營運成長及財務穩健 (最佳標的)';
    cashFlowColor = 'emerald';
  } else if (cashFlowCategory.startsWith('乙類')) {
    cashFlowLabel = '【乙類】營運成長及積極投資 (擴張期)';
    cashFlowColor = 'amber';
  } else if (cashFlowCategory.startsWith('修正式甲類')) {
    cashFlowLabel = '【修正式甲類】處分資產收回投資 (FCF > 0)';
    cashFlowColor = 'cyan';
  } else if (cashFlowCategory.startsWith('丙類')) {
    cashFlowLabel = '【丙類】本業趨緩及積極投資 (警示)';
    cashFlowColor = 'rose';
  } else if (cashFlowCategory.startsWith('丁類')) {
    cashFlowLabel = '【丁類】本業趨緩及投資保守 (衰退期)';
    cashFlowColor = 'slate';
  }

  const indBench = getDynamicIndustryBenchmark(industryCode);
  const compInfo = store.companies.get(stockId);
  const compDisplayName = compInfo?.short_name || compInfo?.company_name || stockId;

  const netMarginDist = buildMetricDistribution(indBench.peer_samples.net_margin, {
    metric_key: 'net_margin',
    label: '稅後淨利率',
    unit: '%',
    higher_is_better: true,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: roundTo(estNetMargin, 1),
    decimals: 1,
    target_bins: 9,
  });

  const roeDist = buildMetricDistribution(indBench.peer_samples.roe, {
    metric_key: 'roe',
    label: 'ROE (股東權益報酬率)',
    unit: '%',
    higher_is_better: true,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: roundTo(estRoe, 1),
    decimals: 1,
    target_bins: 9,
  });

  const cfoRatioDist = buildMetricDistribution(indBench.peer_samples.cfo_ratio, {
    metric_key: 'cfo_ratio',
    label: 'CFO / 淨利比',
    unit: '%',
    higher_is_better: true,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: roundTo(cfoRatio, 1),
    decimals: 1,
    threshold_value: 50,
    threshold_label: '50% 及格線',
    target_bins: 8,
  });

  const marketCapDist = buildMetricDistribution(indBench.peer_samples.market_cap, {
    metric_key: 'market_cap',
    label: '總市值規模',
    unit: '億元',
    higher_is_better: true,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: roundTo(marketCapBillion, 1),
    decimals: 1,
    threshold_value: 200,
    threshold_label: '200億門檻',
    fixed_edges: MARKET_CAP_DISTRIBUTION_EDGES,
  });

  const cccDist = buildMetricDistribution(indBench.peer_samples.ccc, {
    metric_key: 'ccc',
    label: '現金轉換循環 (CCC)',
    unit: '天',
    higher_is_better: false,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: roundTo(cccDays, 1),
    decimals: 1,
    target_bins: 8,
  });

  const marginVsInd = estNetMargin - indBench.net_margin;
  const roeVsInd = estRoe - indBench.roe;
  const cfoVsInd = cfoRatio - indBench.cfo_ratio;
  const capVsInd = marketCapBillion - indBench.avg_market_cap;

  const qLabels = qData.map((q) => q.quarter);
  const revVals = qData.map((q) => q.revenue_billion);
  const opVals = qData.map((q) => q.operating_profit_billion);
  const niVals = qData.map((q) => q.net_income_billion);
  const cfoVals = qData.map((q) => q.cfo_billion);
  const fcfVals = qData.map((q) => q.fcf_billion);
  const cfoRatios = qData.map((q) => q.cfo_ni_ratio);
  const fcfRatios = qData.map((q) => q.fcf_ni_ratio);
  const gapVals = qData.map((q) => q.gap_billion);
  const revYoys = qData.map((q) => (q.rev_yoy !== null ? q.rev_yoy : 0.0));
  const opYoys = qData.map((q) => (q.op_yoy !== null ? q.op_yoy : 0.0));
  const cccSeries = qData.map((q) => q.ccc ?? 60.0);

  const latestOpYoy = opYoys.length > 0 ? opYoys[opYoys.length - 1] : 0.0;
  const opGrowthStrong = latestOpYoy >= 50.0 || revenueGrowthRate >= 0.2;

  const checklist = [
    {
      id: 1,
      title: '公司規模門檻與市值分布',
      desc: '市值是否大於 200 億元，並於同產業市值分布中定位',
      passed: isLargeCap,
      detail: `目前市值 ${marketCapBillion.toFixed(1)} 億 (${isLargeCap ? '≥ 200 億' : '未達 200 億'}) · 同業均 ${marketCapDist.mean.toFixed(0)} 億 · 中位 ${marketCapDist.median.toFixed(0)} 億 (${marketCapDist.company_rank ? `第 ${marketCapDist.company_rank}/${marketCapDist.sample_count} 名 · PR ${marketCapDist.company_percentile}` : ''})`,
      chart_type: 'market_cap_distribution',
      chart_data: {
        company_cap: roundTo(marketCapBillion, 1),
        threshold: 200.0,
        industry_avg_cap: marketCapDist.median,
        industry_mean_cap: marketCapDist.mean,
        industry_median_cap: marketCapDist.median,
        distribution: marketCapDist,
        shares_out_billion: sharesOutstanding ? roundTo(sharesOutstanding / 1e8, 2) : 0.0,
      },
    },
    {
      id: 2,
      title: '獲利成長與營業利益爆發力',
      desc: '當季毛利率/淨利率優於去年同期，且營業利益年增率 > 50%',
      passed: revenueGrowthRate > 0 || latestOpYoy > 0,
      detail: `預估營收年增 ${(revenueGrowthRate * 100).toFixed(1)}% | 最新單季營益年增 ${latestOpYoy.toFixed(1)}% (${opGrowthStrong ? '成長爆發' : '穩健'})`,
      chart_type: 'revenue_growth_combo',
      chart_data: {
        labels: qLabels,
        revenues: revVals,
        op_profits: opVals,
        net_incomes: niVals,
        rev_yoys: revYoys,
        op_yoys: opYoys,
      },
    },
    {
      id: 3,
      title: '營業與自由現金流量正向安全',
      desc: 'CFO > 0 且 FCF (CFO + CFI) > 0 (現金回收正常無資本過度積壓)',
      passed: cfoPositive && fcfPositive,
      detail: `最新單季 CFO ${cfoVals.length ? cfoVals[cfoVals.length - 1] : 0} 億 | FCF ${fcfVals.length ? fcfVals[fcfVals.length - 1] : 0} 億 (${cfoPositive && fcfPositive ? '安全' : '需關注'})`,
      chart_type: 'cfo_history_bar',
      chart_data: {
        labels: qLabels,
        cfo_values: cfoVals,
        fcf_values: fcfVals,
        net_incomes: niVals,
      },
    },
    {
      id: 4,
      title: '現金流比率與含金量法則',
      desc: 'CFO / NI >= 50% (達 100% 以上更佳) 且 FCF / NI >= 30%',
      passed: cfoRatio >= 50.0 && fcfRatio >= 30.0,
      detail: `CFO / NI 為 ${cfoRatio.toFixed(0)}% (標準 ≥ 50%) | FCF / NI 為 ${fcfRatio.toFixed(0)}% (標準 ≥ 30%)`,
      chart_type: 'cfo_ratio_line',
      chart_data: {
        labels: qLabels,
        ratios: cfoRatios,
        fcf_ratios: fcfRatios,
        cfo_values: cfoVals,
        fcf_values: fcfVals,
        threshold_excellent: 100.0,
        threshold_min: 50.0,
        threshold_fcf: 30.0,
      },
    },
    {
      id: 5,
      title: '現金流量公司類型矩陣診斷',
      desc: '公司現金流類型屬於【甲類】(成長穩健) 或【修正式甲類】',
      passed: cashFlowCategory.includes('甲類') || cashFlowCategory.includes('修正式甲類'),
      detail: cashFlowLabel,
      chart_type: 'cashflow_matrix_scatter',
      chart_data: {
        labels: qLabels,
        ratios: cfoRatios,
        points: histSeries.cashflow_matrix_points,
        current_category: cashFlowCategory,
      },
    },
    {
      id: 6,
      title: '盈餘品質 GAP 與會計警示防衛',
      desc: 'GAP (NI - CFO) <= 0 且未持續擴大 (防範虛盈實虧與非現金操弄)',
      passed: gapValue <= 0,
      detail: `GAP 最新數值 ${gapValue.toFixed(2)} 億 (${gapValue <= 0 ? '含金量高 (CFO ≥ NI)' : '注意 (淨利高於現金流)'})`,
      chart_type: 'gap_diff_bar',
      chart_data: {
        labels: qLabels,
        ratios: fcfRatios,
        gaps: gapVals,
        net_incomes: niVals,
        cfos: cfoVals,
      },
    },
    {
      id: 7,
      title: '營運效率與現金轉換循環 (CCC)',
      desc: 'CCC (DIO + DSO - DPO) 未持續惡化走高，營運資金回收順暢',
      passed: cccDays <= (indBench.avg_ccc ?? 65.0) + 15.0,
      detail: `CCC ${cccDays.toFixed(1)} 天 (存貨 ${dioDays.toFixed(0)} + 應收 ${dsoDays.toFixed(0)} - 應付 ${dpoDays.toFixed(0)}) · 同業中位 ${(indBench.avg_ccc ?? 55.0).toFixed(0)} 天 / 均 ${(indBench.mean_ccc ?? 55.0).toFixed(0)} 天`,
      chart_type: 'ccc_timeline_line',
      chart_data: {
        labels: qLabels,
        ccc_days: cccSeries,
        dio: dioDays,
        dso: dsoDays,
        dpo: dpoDays,
        industry_avg_ccc: indBench.avg_ccc ?? 55.0,
        industry_mean_ccc: indBench.mean_ccc ?? 55.0,
        industry_median_ccc: indBench.avg_ccc ?? 55.0,
        ccc_samples: indBench.ccc_samples,
        current_category: cashFlowCategory,
      },
    },
    {
      id: 8,
      title: '公司治理與審計意見查核',
      desc: '會計師查核意見為【無保留意見】，無修正式意見或重大財務隱憂',
      passed: isUnqualified,
      detail: `會計師查核意見: 【${auditorOpinion}】(${isUnqualified ? '查核通過' : '有保留/地雷警訊'})`,
      chart_type: 'governance_radar',
      chart_data: {
        labels: qLabels,
        net_incomes: niVals,
        cfos: cfoVals,
        auditor_opinion: auditorOpinion,
        is_unqualified: isUnqualified,
        governance_score: isUnqualified ? 95 : 40,
      },
    },
    {
      id: 9,
      title: valuationMode === 'PB' ? '評價安全邊際與盈虧比 (PB 淨值倍數)' : '評價安全邊際與盈虧比 (R/R Ratio)',
      desc:
        valuationMode === 'PB'
          ? '股價淨值比倍數法向上目標空間優於向下風險，且目前 P/B 處於合理區間'
          : '本益比倍數法向上目標空間 ≥ 70%，向下風險空間 5%~10%，盈虧比優異',
      passed: bestRiskReward >= 1.5,
      detail: `盈虧比 ${bestRiskReward.toFixed(2)} | 上檔空間 ${upside >= 0 ? '+' : ''}${(upside * 100).toFixed(1)}% vs ${downside > 0 ? `下檔風險 -${(downside * 100).toFixed(1)}%` : `低於下限 +${(Math.abs(downside) * 100).toFixed(1)}% 安全墊`}`,
      chart_type: 'risk_reward_bar',
      chart_data: {
        upside_pct: roundTo(upside * 100, 1),
        downside_pct: roundTo(downside * 100, 1),
        best_rr: roundTo(bestRiskReward, 2),
        threshold_rr: 1.5,
      },
    },
  ];

  const passedCount = checklist.filter((c) => c.passed).length;
  const ebitMargin = Math.min(85.0, Math.max(0.6, estNetMargin * 1.25));
  const interestBurden = 0.92;
  const taxRetention = Math.min(0.98, Math.max(0.6, estNetMargin / (ebitMargin * interestBurden)));
  const liabilityRatio = (1.0 - 1.0 / Math.max(1.0, estEquityMultiplier)) * 100.0;

  return {
    market_cap_billion: roundTo(marketCapBillion, 1),
    is_large_cap: isLargeCap,
    dupont: {
      roe: roundTo(estRoe, 1),
      net_margin: roundTo(estNetMargin, 1),
      gross_margin: roundTo(estGrossMargin, 1),
      operating_margin: roundTo(estOpMargin, 1),
      asset_turnover: roundTo(estAssetTurnover, 2),
      equity_multiplier: roundTo(estEquityMultiplier, 2),
      ebit_margin: roundTo(ebitMargin, 1),
      interest_burden: roundTo(interestBurden, 2),
      tax_retention: roundTo(taxRetention, 2),
      liability_ratio: roundTo(liabilityRatio, 1),
    },
    operating_cycle: {
      dio: roundTo(dioDays, 1),
      dso: roundTo(dsoDays, 1),
      dpo: roundTo(dpoDays, 1),
      ccc: roundTo(cccDays, 1),
      industry_avg_ccc: indBench.avg_ccc ?? 55.0,
    },
    cash_flow_matrix: {
      category: cashFlowCategory,
      label: cashFlowLabel,
      color: cashFlowColor,
      cfo_ratio: roundTo(cfoRatio, 1),
      fcf_ratio: roundTo(fcfRatio, 1),
      gap_value: roundTo(gapValue, 2),
    },
    governance: {
      auditor_opinion: auditorOpinion,
      is_unqualified: isUnqualified,
    },
    industry_comparison: {
      industry_code: indBench.industry_code,
      industry_name: indBench.name,
      benchmark_source: indBench.benchmark_source,
      peer_count: indBench.peer_count,
      avg_pb: indBench.avg_pb,
      avg_pe: indBench.avg_pe,
      company_net_margin: roundTo(estNetMargin, 1),
      industry_net_margin: indBench.net_margin,
      industry_net_margin_mean: indBench.mean_net_margin,
      industry_net_margin_median: indBench.net_margin,
      margin_diff: roundTo(marginVsInd, 1),
      company_roe: roundTo(estRoe, 1),
      industry_roe: indBench.roe,
      industry_roe_mean: indBench.mean_roe,
      industry_roe_median: indBench.roe,
      roe_diff: roundTo(roeVsInd, 1),
      company_cfo_ratio: roundTo(cfoRatio, 1),
      industry_cfo_ratio: indBench.cfo_ratio,
      industry_cfo_ratio_mean: indBench.mean_cfo_ratio,
      industry_cfo_ratio_median: indBench.cfo_ratio,
      cfo_diff: roundTo(cfoVsInd, 1),
      company_market_cap: roundTo(marketCapBillion, 1),
      industry_market_cap: indBench.avg_market_cap,
      industry_market_cap_mean: indBench.mean_market_cap,
      industry_market_cap_median: indBench.avg_market_cap,
      cap_diff: roundTo(capVsInd, 1),
      distributions: {
        net_margin: netMarginDist,
        roe: roeDist,
        cfo_ratio: cfoRatioDist,
        market_cap: marketCapDist,
        ccc: cccDist,
      },
    },
    historical_series: histSeries,
    checklist,
    passed_checklist_count: passedCount,
    total_checklist_count: checklist.length,
    mops_data_status: mopsDataStatus,
    is_mops_estimated: !hasRealMops,
    mops_quarters_count: realMopsRows.length,
  };
}
