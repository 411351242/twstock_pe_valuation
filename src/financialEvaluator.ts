import {
  buildMetricDistribution,
} from './industryDistribution.js';
import {
  getAnnualPriceRange,
  getDynamicIndustryBenchmark,
  getIncomeStatement,
  getNormalizedMopsQuarters,
  store,
  thousandsToBillion,
} from './store.js';
import { classifyBusinessModel } from './specAnalyzer.js';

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
  has_real_bs?: boolean;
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
  const rounded = Math.round(val * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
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
        has_real_bs: true,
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
      const hasRealBsAssets = Boolean(matchingBs?.total_assets && matchingBs.total_assets > 0);
      const hasRealBsEquity = Boolean(matchingBs?.total_equity && matchingBs.total_equity > 0);
      const realAssetsBil =
        hasRealBsAssets && matchingBs?.total_assets
          ? thousandsToBillion(matchingBs.total_assets, 2)
          : roundTo(Math.max(0.01, revBil) * 1.8, 2);
      const realEquityBil =
        hasRealBsEquity && matchingBs?.total_equity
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
        has_real_bs: hasRealBsAssets && hasRealBsEquity,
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

  const DISPLAY_QUARTER_WINDOW = 14;
  const trimmedQuarterly =
    quarterlyData.length > DISPLAY_QUARTER_WINDOW
      ? quarterlyData.slice(-DISPLAY_QUARTER_WINDOW)
      : quarterlyData;
  const trimmedMatrixPoints =
    cashflowMatrixPoints.length > DISPLAY_QUARTER_WINDOW
      ? cashflowMatrixPoints.slice(-DISPLAY_QUARTER_WINDOW)
      : cashflowMatrixPoints;

  return {
    quarterly: trimmedQuarterly,
    cashflow_matrix_points: trimmedMatrixPoints,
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

    const hasRealBs = latestQ.has_real_bs !== false;
    estRoe =
      hasRealBs && totEq > 0
        ? roundTo((qNi * 4.0) / totEq * 100, 1)
        : peRatio > 0 && pbRatio > 0
        ? roundTo((pbRatio / peRatio) * 100.0, 1)
        : 12.0;
    estAssetTurnover = hasRealBs && totAs > 0 ? roundTo((qRev * 4.0) / totAs, 2) : 0.65;
    estEquityMultiplier = hasRealBs && totEq > 0 ? roundTo(totAs / totEq, 2) : 1.5;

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
    range_scale: 'auto',
    target_bins: 7,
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

  // 取得近 4 季 / 8 季正規化 MOPS 數據以對齊規範四之同業分布指標
  const normDesc = [...getNormalizedMopsQuarters(stockId)].sort((a, b) =>
    b.year !== a.year ? b.year - a.year : b.quarter - a.quarter
  );
  const ttmQ = normDesc.slice(0, Math.min(4, normDesc.length));
  let ttmGrossMarginVal: number | null = Number.isFinite(estGrossMargin) ? roundTo(estGrossMargin, 1) : null;
  let ttmOpExRatioVal: number | null = Number.isFinite(estGrossMargin - estOpMargin)
    ? roundTo(Math.max(0, estGrossMargin - estOpMargin), 1)
    : null;
  let ttmRdRatioVal: number | null = null;
  let ttmRdRatioDeltaVal: number | null = null;
  let ttmNonOpRatioVal: number | null = null;
  let ttmOpConvRateVal: number | null =
    estGrossMargin > 0 ? roundTo((estOpMargin / estGrossMargin) * 100, 1) : null;
  let ttmDsoVal: number | null = Number.isFinite(dsoDays) ? roundTo(dsoDays, 1) : null;
  let ttmDolVal: number | null = null;
  let ttmDflVal: number | null = null;
  let ttmDtlVal: number | null = null;
  let ttmInvRevRatioVal: number | null = null;
  let ttmApTurnoverVal: number | null = null;
  let ttmInvTurnoverVal: number | null = null;
  let ttmArTurnoverVal: number | null = null;

  if (ttmQ.length > 0) {
    const scale = ttmQ.length < 4 ? 4 / ttmQ.length : 1;
    const revTtm = ttmQ.reduce((s, q) => s + q.standalone_revenue, 0) * scale;
    const gpTtm = ttmQ.reduce((s, q) => s + q.standalone_gross_profit, 0) * scale;
    const opTtm = ttmQ.reduce((s, q) => s + q.standalone_operating_profit, 0) * scale;
    const opexTtm = ttmQ.reduce((s, q) => s + q.standalone_operating_expenses, 0) * scale;
    if (revTtm > 0) {
      ttmGrossMarginVal = roundTo((gpTtm / revTtm) * 100, 1);
      ttmOpExRatioVal = roundTo((opexTtm / revTtm) * 100, 1);
      const nonOpTtm = ttmQ.reduce((s, q) => s + q.standalone_non_op, 0) * scale;
      ttmNonOpRatioVal = roundTo((nonOpTtm / revTtm) * 100, 2);
      if (ttmQ.every((q) => q.standalone_rd_expenses !== null)) {
        const rdTtm = ttmQ.reduce((s, q) => s + (q.standalone_rd_expenses ?? 0), 0) * scale;
        ttmRdRatioVal = roundTo((rdTtm / revTtm) * 100, 2);
      }
      if (gpTtm > 0) {
        ttmOpConvRateVal = roundTo((opTtm / gpTtm) * 100, 1);
      }
      const latestQ = normDesc[0];
      const invEnd = Number(latestQ.inventories ?? 0);
      const arEnd = Number(latestQ.accounts_receivable ?? 0);
      const apEnd = Number(latestQ.accounts_payable ?? 0);
      const cogsTtm = revTtm - gpTtm;
      ttmDsoVal = roundTo((arEnd / revTtm) * 365, 1);
      if (invEnd >= 0 && (invEnd > 0 || arEnd > 0 || apEnd > 0)) {
        ttmInvRevRatioVal = roundTo((invEnd / revTtm) * 100, 1);
      }
      if (apEnd > 0 && cogsTtm > 0) {
        ttmApTurnoverVal = roundTo(cogsTtm / apEnd, 2);
      }
      if (invEnd > 0 && cogsTtm > 0) {
        ttmInvTurnoverVal = roundTo(cogsTtm / invEnd, 2);
      }
      if (arEnd > 0) {
        ttmArTurnoverVal = roundTo(revTtm / arEnd, 2);
      }
    }
    if (normDesc.length >= 12) {
      const b0 = normDesc.slice(0, 4);
      const b1 = normDesc.slice(4, 8);
      const b2 = normDesc.slice(8, 12);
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
          if (Number.isFinite(deltaPct) && deltaPct >= -95 && deltaPct <= 250) {
            ttmRdRatioDeltaVal = roundTo(deltaPct, 1);
          }
        }
      }
    }
    if (normDesc.length >= 8) {
      const b0 = normDesc.slice(0, 4);
      const b1 = normDesc.slice(4, 8);
      const rev0 = b0.reduce((s, q) => s + q.standalone_revenue, 0);
      const rev1 = b1.reduce((s, q) => s + q.standalone_revenue, 0);
      const ebit0 = b0.reduce((s, q) => s + q.standalone_operating_profit, 0);
      const ebit1 = b1.reduce((s, q) => s + q.standalone_operating_profit, 0);
      const ebt0 = b0.reduce((s, q) => s + (q.standalone_pretax_income ?? q.standalone_operating_profit + q.standalone_non_op), 0);
      const ebt1 = b1.reduce((s, q) => s + (q.standalone_pretax_income ?? q.standalone_operating_profit + q.standalone_non_op), 0);
      const dRev = rev0 - rev1;
      const dEbit = ebit0 - ebit1;
      const dEbt = ebt0 - ebt1;
      if (rev1 > 0 && ebit1 > 0 && dRev !== 0) {
        const dolCalc = (dEbit * rev1) / (dRev * ebit1);
        if (Number.isFinite(dolCalc) && Math.abs(dolCalc) <= 50) {
          ttmDolVal = roundTo(dolCalc, 2);
        }
      }
      if (ebit1 > 0 && ebt1 > 0 && dEbit !== 0) {
        const dflCalc = (dEbt * ebit1) / (dEbit * ebt1);
        if (Number.isFinite(dflCalc) && Math.abs(dflCalc) <= 50) {
          ttmDflVal = roundTo(dflCalc, 2);
        }
      }
      if (ttmDolVal !== null && ttmDflVal !== null) {
        const dtlCalc = ttmDolVal * ttmDflVal;
        if (Number.isFinite(dtlCalc) && Math.abs(dtlCalc) <= 80) {
          ttmDtlVal = roundTo(dtlCalc, 2);
        }
      }
    }
  }

  const grossMarginDist = buildMetricDistribution(indBench.peer_samples.gross_margin ?? [], {
    metric_key: 'gross_margin',
    label: '毛利率',
    unit: '%',
    higher_is_better: true,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: ttmGrossMarginVal,
    decimals: 1,
    threshold_value: 10,
    threshold_label: '10% 及格線',
    target_bins: 9,
  });

  const opExpenseRatioDist = buildMetricDistribution(indBench.peer_samples.op_expense_ratio ?? [], {
    metric_key: 'op_expense_ratio',
    label: '營業費用率',
    unit: '%',
    higher_is_better: false,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: ttmOpExRatioVal,
    decimals: 1,
    threshold_value: 20,
    threshold_label: '20% 上限',
    target_bins: 9,
  });

  const rdRatioDist = buildMetricDistribution(indBench.peer_samples.rd_ratio ?? [], {
    metric_key: 'rd_ratio',
    label: '研發費用率',
    unit: '%',
    higher_is_better: true,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: ttmRdRatioVal,
    decimals: 2,
    target_bins: 8,
  });

  const opConvRateDist = buildMetricDistribution(indBench.peer_samples.op_conversion_rate ?? [], {
    metric_key: 'op_conversion_rate',
    label: '營業淨利轉化率',
    unit: '%',
    higher_is_better: true,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: ttmOpConvRateVal,
    decimals: 1,
    threshold_value: 60,
    threshold_label: '60% 及格線',
    target_bins: 9,
  });

  const bm = classifyBusinessModel(compInfo);
  const dsoThresholdDays = bm.model === 'B2C' ? 14 : 90;
  const dsoDist = buildMetricDistribution(indBench.peer_samples.dso ?? [], {
    metric_key: 'dso',
    label: '應收帳款天數 (DSO)',
    unit: '天',
    higher_is_better: false,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: ttmDsoVal,
    decimals: 1,
    threshold_value: dsoThresholdDays,
    threshold_label: bm.model === 'B2C' ? '14天上限' : '90天上限',
    target_bins: 8,
  });

  const dolDist = buildMetricDistribution(indBench.peer_samples.dol ?? [], {
    metric_key: 'dol',
    label: '營運槓桿 (DOL)',
    unit: 'x',
    higher_is_better: true,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: ttmDolVal,
    decimals: 2,
    target_bins: 8,
  });

  const dflDist = buildMetricDistribution(indBench.peer_samples.dfl ?? [], {
    metric_key: 'dfl',
    label: '財務槓桿 (DFL)',
    unit: 'x',
    higher_is_better: false,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: ttmDflVal,
    decimals: 2,
    target_bins: 8,
  });

  const dtlDist = buildMetricDistribution(indBench.peer_samples.dtl ?? [], {
    metric_key: 'dtl',
    label: '總槓桿 (DTL)',
    unit: 'x',
    higher_is_better: false,
    total_peers: indBench.peer_count,
    company_stock_id: stockId,
    company_name: compDisplayName,
    company_value: ttmDtlVal,
    decimals: 2,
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
  const revYoys = qData.map((q) => (q.rev_yoy !== null && Number.isFinite(q.rev_yoy) ? q.rev_yoy : null));
  const opYoys = qData.map((q) => (q.op_yoy !== null && Number.isFinite(q.op_yoy) ? q.op_yoy : null));
  const cccSeries = qData.map((q) => q.ccc ?? 60.0);

  const latestOpYoyRaw = opYoys.length > 0 ? opYoys[opYoys.length - 1] : null;
  const latestOpYoy = latestOpYoyRaw !== null ? latestOpYoyRaw : 0.0;
  const opGrowthStrong = latestOpYoy >= 50.0 || revenueGrowthRate >= 0.2;

  const checklist = [
    {
      id: 1,
      title: '公司規模、生命週期與估值基準',
      desc: '市值是否 ≥ 200 億元，並依上市資歷對照 P/E 與 P/S 估值基準',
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
      title: '獲利成長、增量品質與費用控管',
      desc: '營收與營業利益成長動能，搭配 3 年滾動 5 項營運增量與毛利/費用控管',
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
      title: '現金流含金量與財務結構',
      desc: 'CFO / NI 含金量分級、現金部位佔比 (10%~25%) 與負債比率 (< 60%)',
      passed: cfoRatio >= 50.0 && fcfRatio >= 30.0,
      detail: `CFO / NI 為 ${cfoRatio.toFixed(0)}% (≥ 50% 合格 / > 100% 優秀) | FCF / NI 為 ${fcfRatio.toFixed(0)}%`,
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
      title: '盈餘品質 GAP 與槓桿程度',
      desc: 'GAP (NI - CFO) ≤ 0 控管，搭配營運 / 財務 / 總槓桿 (DOL / DFL / DTL) 與同業對照',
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
      title: '商業模式 DSO 與營運週轉 (CCC)',
      desc: '依 B2B (≤ 60~90天) / B2C (< 14天) 檢視應收天數，並追蹤 CCC 與週轉率',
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
      title: '公司治理、審計意見',
      desc: '會計師查核【無保留意見】',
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
      title: valuationMode === 'PB' ? '評價安全邊際與出場風控 (P/B)' : '評價安全邊際與出場風控 (R/R)',
      desc:
        valuationMode === 'PB'
          ? 'P/B 淨值倍數上下檔比例，整合高點回撤 20% 停損、大股東出貨與向上空間 ≤ 5% 風控'
          : 'P/E 倍數上下檔空間與盈虧比，整合高點回撤 20% 停損、大股東出貨與向上空間 ≤ 5% 風控',
      passed: bestRiskReward >= 1.5,
      detail: (() => {
        const upPct = upside * 100;
        const downPct = downside * 100;
        const fmtPct = (v: number) => (Math.abs(v) > 0 && Math.abs(v) < 0.1 ? v.toFixed(2) : v.toFixed(1));
        const downText =
          downside > 0
            ? `下檔風險 -${fmtPct(downPct)}%`
            : downside < 0
              ? `低於下限 +${fmtPct(Math.abs(downPct))}% 安全墊`
              : '下檔風險 0.0%';
        return `盈虧比 ${bestRiskReward.toFixed(2)} | 上檔空間 ${upPct >= 0 ? '+' : ''}${fmtPct(upPct)}% vs ${downText}`;
      })(),
      chart_type: 'risk_reward_bar',
      chart_data: {
        upside_pct: roundTo(upside * 100, 2),
        downside_pct: roundTo(downside * 100, 2),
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
      company_gross_margin: ttmGrossMarginVal,
      industry_gross_margin_mean: indBench.spec_metrics.gross_margin.mean,
      industry_gross_margin_median: indBench.spec_metrics.gross_margin.median,
      company_op_expense_ratio: ttmOpExRatioVal,
      industry_op_expense_ratio_mean: indBench.spec_metrics.op_expense_ratio.mean,
      industry_op_expense_ratio_median: indBench.spec_metrics.op_expense_ratio.median,
      company_rd_ratio: ttmRdRatioVal,
      industry_rd_ratio_mean: indBench.spec_metrics.rd_ratio.mean,
      industry_rd_ratio_median: indBench.spec_metrics.rd_ratio.median,
      company_rd_ratio_delta: ttmRdRatioDeltaVal,
      industry_rd_ratio_delta_mean: indBench.spec_metrics.rd_ratio_delta.mean,
      industry_rd_ratio_delta_median: indBench.spec_metrics.rd_ratio_delta.median,
      company_non_op_ratio: ttmNonOpRatioVal,
      industry_non_op_ratio_mean: indBench.spec_metrics.non_op_ratio.mean,
      industry_non_op_ratio_median: indBench.spec_metrics.non_op_ratio.median,
      company_op_conversion_rate: ttmOpConvRateVal,
      industry_op_conversion_rate_mean: indBench.spec_metrics.op_conversion_rate.mean,
      industry_op_conversion_rate_median: indBench.spec_metrics.op_conversion_rate.median,
      company_dso: ttmDsoVal,
      industry_dso_mean: indBench.spec_metrics.dso.mean,
      industry_dso_median: indBench.spec_metrics.dso.median,
      company_dol: ttmDolVal,
      industry_dol_mean: indBench.spec_metrics.dol.mean,
      industry_dol_median: indBench.spec_metrics.dol.median,
      company_dfl: ttmDflVal,
      industry_dfl_mean: indBench.spec_metrics.dfl.mean,
      industry_dfl_median: indBench.spec_metrics.dfl.median,
      company_dtl: ttmDtlVal,
      industry_dtl_mean: indBench.spec_metrics.dtl.mean,
      industry_dtl_median: indBench.spec_metrics.dtl.median,
      company_inventory_revenue_ratio: ttmInvRevRatioVal,
      industry_inventory_revenue_ratio_mean: indBench.spec_metrics.inventory_revenue_ratio.mean,
      industry_inventory_revenue_ratio_median: indBench.spec_metrics.inventory_revenue_ratio.median,
      company_ap_turnover: ttmApTurnoverVal,
      industry_ap_turnover_mean: indBench.spec_metrics.ap_turnover.mean,
      industry_ap_turnover_median: indBench.spec_metrics.ap_turnover.median,
      company_inv_turnover: ttmInvTurnoverVal,
      industry_inv_turnover_mean: indBench.spec_metrics.inv_turnover.mean,
      industry_inv_turnover_median: indBench.spec_metrics.inv_turnover.median,
      company_ar_turnover: ttmArTurnoverVal,
      industry_ar_turnover_mean: indBench.spec_metrics.ar_turnover.mean,
      industry_ar_turnover_median: indBench.spec_metrics.ar_turnover.median,
      distributions: {
        net_margin: netMarginDist,
        gross_margin: grossMarginDist,
        op_expense_ratio: opExpenseRatioDist,
        rd_ratio: rdRatioDist,
        op_conversion_rate: opConvRateDist,
        roe: roeDist,
        cfo_ratio: cfoRatioDist,
        market_cap: marketCapDist,
        ccc: cccDist,
        dso: dsoDist,
        dol: dolDist,
        dfl: dflDist,
        dtl: dtlDist,
        inventory_revenue_ratio: buildMetricDistribution(indBench.peer_samples.inventory_revenue_ratio ?? [], {
          metric_key: 'inventory_revenue_ratio',
          label: '存貨營收比',
          unit: '%',
          higher_is_better: false,
          total_peers: indBench.peer_count,
          company_stock_id: stockId,
          company_name: compDisplayName,
          company_value: ttmInvRevRatioVal,
          decimals: 1,
          target_bins: 8,
        }),
        ap_turnover: buildMetricDistribution(indBench.peer_samples.ap_turnover ?? [], {
          metric_key: 'ap_turnover',
          label: '應付帳款週轉率',
          unit: 'x',
          higher_is_better: false,
          total_peers: indBench.peer_count,
          company_stock_id: stockId,
          company_name: compDisplayName,
          company_value: ttmApTurnoverVal,
          decimals: 2,
          target_bins: 8,
        }),
        inv_turnover: buildMetricDistribution(indBench.peer_samples.inv_turnover ?? [], {
          metric_key: 'inv_turnover',
          label: '存貨銷售週轉率',
          unit: 'x',
          higher_is_better: true,
          total_peers: indBench.peer_count,
          company_stock_id: stockId,
          company_name: compDisplayName,
          company_value: ttmInvTurnoverVal,
          decimals: 2,
          target_bins: 8,
        }),
        ar_turnover: buildMetricDistribution(indBench.peer_samples.ar_turnover ?? [], {
          metric_key: 'ar_turnover',
          label: '應收帳款週轉率',
          unit: 'x',
          higher_is_better: true,
          total_peers: indBench.peer_count,
          company_stock_id: stockId,
          company_name: compDisplayName,
          company_value: ttmArTurnoverVal,
          decimals: 2,
          target_bins: 8,
        }),
        rd_ratio_delta: buildMetricDistribution(indBench.peer_samples.rd_ratio_delta ?? [], {
          metric_key: 'rd_ratio_delta',
          label: '研發費用率增量',
          unit: '%',
          higher_is_better: true,
          total_peers: indBench.peer_count,
          company_stock_id: stockId,
          company_name: compDisplayName,
          company_value: ttmRdRatioDeltaVal,
          decimals: 1,
          target_bins: 8,
        }),
        non_op_ratio: buildMetricDistribution(indBench.peer_samples.non_op_ratio ?? [], {
          metric_key: 'non_op_ratio',
          label: '業外佔比',
          unit: '%',
          higher_is_better: false,
          total_peers: indBench.peer_count,
          company_stock_id: stockId,
          company_name: compDisplayName,
          company_value: ttmNonOpRatioVal,
          decimals: 2,
          target_bins: 8,
        }),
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
