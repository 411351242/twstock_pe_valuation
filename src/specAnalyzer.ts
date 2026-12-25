import {
  AnnualPriceRow,
  CompanyRow,
  DynamicBenchmarkResult,
  NormalizedMopsQuarter,
  SpecBenchmarkMetricKey,
  SpecBenchmarkStat,
} from './store.js';

export const SPEC_NA_LABEL = 'N/A（基期為零、虧損或無變動）';

export interface IncrementalMetricResult {
  key: string;
  label: string;
  unit: '千元' | '比率';
  basis: 'flow_4q' | 'point_bs';
  curr_val: number | null;
  prev1_val: number | null;
  prev2_val: number | null;
  base_avg: number | null;
  abs_diff: number | null;
  pct: number | null;
  valid: boolean;
  na_label: string | null;
  unavailable_reason?: string | null;
}

export interface SpecCheckRuleResult {
  id: string;
  title: string;
  condition_text: string;
  passed: boolean | null;
  status: 'pass' | 'fail' | 'na';
  grade?: 'excellent' | 'qualified' | 'fail' | 'na';
  status_label: string;
  detail: string;
  primary_metric?: IncrementalMetricResult;
  secondary_metric?: IncrementalMetricResult;
  value?: number | null;
  na_label?: string | null;
}

export interface PeerComparisonRow {
  key: SpecBenchmarkMetricKey;
  label: string;
  unit: '%' | '天' | 'x' | '倍';
  company_value: number | null;
  company_display: string;
  peer_median: number;
  peer_mean: number;
  peer_samples: number;
  peer_source: 'market' | 'fallback';
  threshold_label?: string;
  passed?: boolean | null;
  status: 'pass' | 'fail' | 'info' | 'na';
  na_label?: string | null;
  note?: string;
}

export interface SpecEvaluationResult {
  spec_version: string;
  independent_notice: string;
  quarters_available: number;
  has_3y_baseline: boolean;
  baseline_note: string;
  period_labels: string[];
  section1_methodology: {
    formula_text: string;
    exception_rule_text: string;
    periods_summary: {
      current_label: string;
      prev1_label: string;
      prev2_label: string | null;
    } | null;
    exception_items: Array<{ label: string; na_label: string; abs_diff_text: string }>;
  };
  section2_thresholds: {
    operational_checks: SpecCheckRuleResult[];
    operational_passed_count: number;
    operational_evaluable_count: number;
    structure_checks: SpecCheckRuleResult[];
    structure_passed_count: number;
    structure_evaluable_count: number;
  };
  section3_characteristics: {
    business_model: 'B2C' | 'B2B';
    business_model_reason: string;
    industry_name: string;
    company_dso: number | null;
    dso_benchmark_label: string;
    dso_threshold_days: number;
    dso_status: 'pass' | 'warn' | 'na';
    listed_date: string;
    listed_years: number | null;
    lifecycle_stage: 'mature' | 'young' | 'unknown';
    lifecycle_label: string;
    primary_multiple: 'PE' | 'PS';
    pe_ratio: number | null;
    ps_ratio: number | null;
    market_cap_billion: number | null;
    annual_revenue_billion: number | null;
    per_share_revenue: number | null;
  };
  section4_industry_comparison: {
    industry_name: string;
    peer_count: number;
    profitability_and_expense: PeerComparisonRow[];
    rd_delta_comparison: {
      company_rd_ratio_curr: number | null;
      company_rd_ratio_prev1: number | null;
      company_rd_ratio_prev2: number | null;
      company_rd_ratio_delta_pct: number | null;
      company_rd_ratio_abs_diff: number | null;
      company_na_label: string | null;
      peer_rd_ratio_median: number;
      peer_rd_ratio_mean: number;
      peer_rd_delta_median: number;
      peer_rd_delta_mean: number;
      assessment: string;
    };
    efficiency_and_turnover: PeerComparisonRow[];
    leverage: {
      dol: number | null;
      dol_na_label: string | null;
      dol_peer_median: number;
      dol_peer_mean: number;
      dfl: number | null;
      dfl_na_label: string | null;
      dfl_peer_median: number;
      dfl_peer_mean: number;
      dtl: number | null;
      dtl_na_label: string | null;
      dtl_peer_median: number;
      dtl_peer_mean: number;
      context_changes: {
        rev_curr: number | null;
        rev_prev: number | null;
        rev_diff: number | null;
        ebit_curr: number | null;
        ebit_prev: number | null;
        ebit_diff: number | null;
        ebt_curr: number | null;
        ebt_prev: number | null;
        ebt_diff: number | null;
      };
    };
    dupont_3factor: {
      company: {
        roe: number | null;
        net_margin: number | null;
        asset_turnover: number | null;
        equity_multiplier: number | null;
        driver_type: string;
      };
      industry: {
        roe_median: number;
        roe_mean: number;
        net_margin_median: number;
        asset_turnover_median: number;
        equity_multiplier_median: number;
        driver_type: string;
      };
      comparison_summary: string;
    };
  };
  section5_exit_rules: {
    overall_action: '停損' | '賣出' | '續抱觀察';
    triggered_count: number;
    rules: Array<{
      id: 'drawdown_20' | 'major_selling' | 'upside_under_5';
      title: string;
      threshold_label: string;
      recommended_action: '停損' | '賣出';
      triggered: boolean;
      status: 'triggered_stoploss' | 'triggered_sell' | 'safe' | 'info';
      current_value_label: string;
      detail: string;
      metrics: Record<string, number | string | boolean | null>;
    }>;
  };
}

export interface EvaluateSpecParams {
  stockId: string;
  company?: CompanyRow | null;
  mopsQuartersDesc: NormalizedMopsQuarter[];
  priceCurrent: number;
  sharesOutstanding: number;
  annualPrices: AnnualPriceRow[];
  bwibbu?: {
    pe_ratio?: number | null;
    pb_ratio?: number | null;
    implied_ttm_eps?: number | null;
  } | null;
  estAnnualRevenueK?: number | null;
  upsideDecimal: number;
  shareholding?: Record<string, any> | null;
  indBench: DynamicBenchmarkResult;
  valuationMode: 'PE' | 'PB';
}

function roundTo(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

function fmtBillion(kVal: number | null): string {
  if (kVal === null || !Number.isFinite(kVal)) return '—';
  const b = kVal / 1e5;
  const sign = b > 0 ? '+' : '';
  return `${sign}${b.toFixed(2)} 億`;
}

export function parseListedYearsExact(rawDate?: string | null, now = new Date()): number | null {
  if (!rawDate) return null;
  const digits = String(rawDate).replace(/\D/g, '');
  let yr: number;
  let mo = 1;
  let dy = 1;
  if (digits.length >= 8 && (digits.startsWith('19') || digits.startsWith('20'))) {
    yr = parseInt(digits.slice(0, 4), 10);
    mo = Math.min(12, Math.max(1, parseInt(digits.slice(4, 6), 10) || 1));
    dy = Math.min(28, Math.max(1, parseInt(digits.slice(6, 8), 10) || 1));
  } else if (digits.length === 7) {
    const roc = parseInt(digits.slice(0, 3), 10);
    if (!Number.isFinite(roc) || roc <= 0 || roc > 300) return null;
    yr = roc + 1911;
    mo = Math.min(12, Math.max(1, parseInt(digits.slice(3, 5), 10) || 1));
    dy = Math.min(28, Math.max(1, parseInt(digits.slice(5, 7), 10) || 1));
  } else if (digits.length >= 4) {
    yr = parseInt(digits.slice(0, 4), 10);
    if (!Number.isFinite(yr) || yr < 1950 || yr > 2100) return null;
  } else {
    return null;
  }
  const ms = Date.UTC(yr, mo - 1, dy);
  if (!Number.isFinite(ms)) return null;
  return roundTo(Math.max(0, (now.getTime() - ms) / (365.25 * 24 * 60 * 60 * 1000)), 2);
}

export function formatListedDateStr(rawDate?: string | null): string {
  if (!rawDate) return '—';
  const digits = String(rawDate).replace(/\D/g, '');
  if (digits.length >= 8 && (digits.startsWith('19') || digits.startsWith('20'))) {
    return `${digits.slice(0, 4)}/${digits.slice(4, 6)}/${digits.slice(6, 8)}`;
  }
  if (digits.length === 7) {
    const roc = parseInt(digits.slice(0, 3), 10);
    if (Number.isFinite(roc) && roc > 0 && roc < 300) {
      return `${roc + 1911}/${digits.slice(3, 5)}/${digits.slice(5, 7)}`;
    }
  }
  return String(rawDate);
}

export function computeSafeIncremental(params: {
  key: string;
  label: string;
  unit: '千元' | '比率';
  basis: 'flow_4q' | 'point_bs';
  curr: number | null;
  prev1: number | null;
  prev2: number | null;
  unavailableReason?: string | null;
}): IncrementalMetricResult {
  const { key, label, unit, basis, curr, prev1, prev2, unavailableReason } = params;

  if (curr === null || prev1 === null || !Number.isFinite(curr) || !Number.isFinite(prev1)) {
    return {
      key,
      label,
      unit,
      basis,
      curr_val: curr,
      prev1_val: prev1,
      prev2_val: prev2,
      base_avg: null,
      abs_diff: null,
      pct: null,
      valid: false,
      na_label: null,
      unavailable_reason: unavailableReason || '歷史季度資料不足',
    };
  }

  const baseAvg =
    prev2 !== null && Number.isFinite(prev2) ? (prev1 + prev2) / 2 : prev1;
  const absDiff = curr - baseAvg;

  if (!Number.isFinite(baseAvg) || baseAvg <= 0) {
    return {
      key,
      label,
      unit,
      basis,
      curr_val: roundTo(curr, 2),
      prev1_val: roundTo(prev1, 2),
      prev2_val: prev2 !== null ? roundTo(prev2, 2) : null,
      base_avg: roundTo(baseAvg, 2),
      abs_diff: roundTo(absDiff, 2),
      pct: null,
      valid: false,
      na_label: SPEC_NA_LABEL,
      unavailable_reason: null,
    };
  }

  const pct = ((curr - baseAvg) / baseAvg) * 100;
  return {
    key,
    label,
    unit,
    basis,
    curr_val: roundTo(curr, 2),
    prev1_val: roundTo(prev1, 2),
    prev2_val: prev2 !== null ? roundTo(prev2, 2) : null,
    base_avg: roundTo(baseAvg, 2),
    abs_diff: roundTo(absDiff, 2),
    pct: roundTo(pct, 2),
    valid: true,
    na_label: null,
    unavailable_reason: null,
  };
}

function sumBlockField(
  block: NormalizedMopsQuarter[] | null,
  getter: (q: NormalizedMopsQuarter) => number | null | undefined
): number | null {
  if (!block || !block.length) return null;
  let sum = 0;
  for (const q of block) {
    const v = getter(q);
    if (v === null || v === undefined || !Number.isFinite(v)) return null;
    sum += Number(v);
  }
  return sum;
}

function pointBlockField(
  block: NormalizedMopsQuarter[] | null,
  getter: (q: NormalizedMopsQuarter) => number | null | undefined
): number | null {
  if (!block || !block.length) return null;
  const v = getter(block[0]);
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  return Number(v);
}

function formatBlockLabel(block: NormalizedMopsQuarter[]): string {
  if (!block.length) return '—';
  const newest = block[0];
  const oldest = block[block.length - 1];
  return `${oldest.year}Q${oldest.quarter}~${newest.year}Q${newest.quarter}`;
}

export function classifyBusinessModel(company?: CompanyRow | null): {
  model: 'B2C' | 'B2B';
  reason: string;
} {
  const code = String(company?.industry_code || company?.ind_code || '').trim().padStart(2, '0');
  const name = `${company?.industry_name || ''} ${company?.short_name || ''} ${company?.company_name || ''}`;
  const b2cCodes = new Set(['16', '18', '37', '38']);
  const b2cPattern = /(觀光|餐旅|百貨|零售|超商|量販|電商|飯店|餐飲|旅行|連鎖|門市|生活百貨)/;
  if (b2cCodes.has(code) || b2cPattern.test(name)) {
    return {
      model: 'B2C',
      reason: `產業屬性（${company?.industry_name || code}）屬直接面對終端消費者型態`,
    };
  }
  return {
    model: 'B2B',
    reason: `產業屬性（${company?.industry_name || code || '一般企業'}）屬企業間供應鏈 / 製造銷售型態`,
  };
}

function classifyDupontDriver(
  netMarginPct: number | null,
  assetTurnover: number | null,
  equityMultiplier: number | null,
  benchMarginPct: number,
  benchTurnover: number,
  benchMult: number
): string {
  if (netMarginPct === null || assetTurnover === null || equityMultiplier === null) {
    return '資料不足';
  }
  const scores: Array<{ label: string; ratio: number }> = [
    { label: '高獲利型', ratio: benchMarginPct > 0 ? netMarginPct / benchMarginPct : 1 },
    { label: '高週轉型', ratio: benchTurnover > 0 ? assetTurnover / benchTurnover : 1 },
    { label: '高槓桿型', ratio: benchMult > 0 ? equityMultiplier / benchMult : 1 },
  ];
  scores.sort((a, b) => b.ratio - a.ratio);
  if (scores[0].ratio < 1.1 && scores[0].ratio - scores[2].ratio < 0.2) {
    return '均衡型';
  }
  return scores[0].label;
}

export function evaluateNormativeSpec(params: EvaluateSpecParams): SpecEvaluationResult {
  const {
    company,
    mopsQuartersDesc,
    priceCurrent,
    sharesOutstanding,
    annualPrices,
    bwibbu,
    estAnnualRevenueK,
    upsideDecimal,
    shareholding,
    indBench,
  } = params;

  const qCount = mopsQuartersDesc.length;
  const blockCurr = qCount >= 4 ? mopsQuartersDesc.slice(0, 4) : qCount > 0 ? mopsQuartersDesc : null;
  const blockPrev1 = qCount >= 8 ? mopsQuartersDesc.slice(4, 8) : null;
  const blockPrev2 = qCount >= 12 ? mopsQuartersDesc.slice(8, 12) : null;

  const has3yBaseline = qCount >= 12;
  const baselineNote = has3yBaseline
    ? `已取得近 ${qCount} 季完整財報（採 Y0 vs 前 2 年 [Y-1, Y-2] 滾動 4 季平均）`
    : qCount >= 8
    ? `資料共 ${qCount} 季（少於 12 季，自動降級採 Y0 vs Y-1 滾動 4 季比較）`
    : qCount >= 4
    ? `上市或財報資料共 ${qCount} 季，跨年度增量暫不適用，僅呈現當年度比率與同業分析`
    : `財報資料僅 ${qCount} 季，部分跨期指標顯示為無資料`;

  // Section I & II.1: Incremental Metrics
  const incRevenue = computeSafeIncremental({
    key: 'revenue',
    label: '銷貨收入',
    unit: '千元',
    basis: 'flow_4q',
    curr: sumBlockField(blockCurr, (q) => q.standalone_revenue),
    prev1: sumBlockField(blockPrev1, (q) => q.standalone_revenue),
    prev2: sumBlockField(blockPrev2, (q) => q.standalone_revenue),
  });

  const incInventory = computeSafeIncremental({
    key: 'inventories',
    label: '存貨',
    unit: '千元',
    basis: 'point_bs',
    curr: pointBlockField(blockCurr, (q) => q.inventories),
    prev1: pointBlockField(blockPrev1, (q) => q.inventories),
    prev2: pointBlockField(blockPrev2, (q) => q.inventories),
  });

  const incAr = computeSafeIncremental({
    key: 'accounts_receivable',
    label: '應收帳款',
    unit: '千元',
    basis: 'point_bs',
    curr: pointBlockField(blockCurr, (q) => q.accounts_receivable),
    prev1: pointBlockField(blockPrev1, (q) => q.accounts_receivable),
    prev2: pointBlockField(blockPrev2, (q) => q.accounts_receivable),
  });

  const incGrossProfit = computeSafeIncremental({
    key: 'gross_profit',
    label: '銷貨毛利',
    unit: '千元',
    basis: 'flow_4q',
    curr: sumBlockField(blockCurr, (q) => q.standalone_gross_profit),
    prev1: sumBlockField(blockPrev1, (q) => q.standalone_gross_profit),
    prev2: sumBlockField(blockPrev2, (q) => q.standalone_gross_profit),
  });

  const incSellingExp = computeSafeIncremental({
    key: 'selling_expenses',
    label: '銷貨費用',
    unit: '千元',
    basis: 'flow_4q',
    curr: sumBlockField(blockCurr, (q) => q.standalone_selling_expenses),
    prev1: sumBlockField(blockPrev1, (q) => q.standalone_selling_expenses),
    prev2: sumBlockField(blockPrev2, (q) => q.standalone_selling_expenses),
    unavailableReason: '財報未單獨揭露推銷費用',
  });

  // Determine bad debt basis (BS snapshot vs Flow) consistently across blocks
  const badDebtIsFlowMode =
    blockCurr &&
    blockCurr.some((q) => Number(q.bad_debt_is_flow ?? 0) > 0);
  const badDebtGetter = (block: NormalizedMopsQuarter[] | null) =>
    badDebtIsFlowMode
      ? sumBlockField(block, (q) => q.standalone_bad_debt)
      : pointBlockField(block, (q) => q.bad_debt_allowance);

  const incBadDebt = computeSafeIncremental({
    key: 'bad_debt',
    label: '備抵呆帳',
    unit: '千元',
    basis: badDebtIsFlowMode ? 'flow_4q' : 'point_bs',
    curr: badDebtGetter(blockCurr),
    prev1: badDebtGetter(blockPrev1),
    prev2: badDebtGetter(blockPrev2),
    unavailableReason: '財報未揭露備抵呆帳/信用減損欄位',
  });

  const comparePair = (opts: {
    id: string;
    title: string;
    conditionText: string;
    primary: IncrementalMetricResult;
    secondary: IncrementalMetricResult;
    expectPrimaryGreater: boolean;
  }): SpecCheckRuleResult => {
    const { id, title, conditionText, primary, secondary, expectPrimaryGreater } = opts;

    if (primary.pct === null || secondary.pct === null) {
      const reason =
        primary.na_label ||
        secondary.na_label ||
        primary.unavailable_reason ||
        secondary.unavailable_reason ||
        '歷史季報不足 2 年';
      const diffParts: string[] = [];
      if (primary.abs_diff !== null) diffParts.push(`${primary.label}變動 ${fmtBillion(primary.abs_diff)}`);
      if (secondary.abs_diff !== null) diffParts.push(`${secondary.label}變動 ${fmtBillion(secondary.abs_diff)}`);
      return {
        id,
        title,
        condition_text: conditionText,
        passed: null,
        status: 'na',
        status_label: 'N/A',
        detail: `${reason}${diffParts.length ? ` · ${diffParts.join(' / ')}` : ''}`,
        primary_metric: primary,
        secondary_metric: secondary,
        na_label: primary.na_label || secondary.na_label || reason,
      };
    }

    const passed = expectPrimaryGreater
      ? primary.pct > secondary.pct
      : secondary.pct < primary.pct;
    return {
      id,
      title,
      condition_text: conditionText,
      passed,
      status: passed ? 'pass' : 'fail',
      status_label: passed ? '通過' : '未通過',
      detail: `${primary.label}增量 ${primary.pct >= 0 ? '+' : ''}${primary.pct.toFixed(1)}% vs ${secondary.label}增量 ${secondary.pct >= 0 ? '+' : ''}${secondary.pct.toFixed(1)}%`,
      primary_metric: primary,
      secondary_metric: secondary,
      na_label: null,
    };
  };

  const opChecks: SpecCheckRuleResult[] = [
    comparePair({
      id: 'rev_vs_inv',
      title: '營收 vs. 存貨',
      conditionText: '銷貨收入增量 > 存貨增量',
      primary: incRevenue,
      secondary: incInventory,
      expectPrimaryGreater: true,
    }),
    comparePair({
      id: 'rev_vs_ar',
      title: '營收 vs. 應收帳款',
      conditionText: '應收帳款增量 < 銷貨收入增量',
      primary: incRevenue,
      secondary: incAr,
      expectPrimaryGreater: true,
    }),
    comparePair({
      id: 'gp_vs_rev',
      title: '毛利 vs. 營收',
      conditionText: '銷貨毛利增量 > 銷貨收入增量',
      primary: incGrossProfit,
      secondary: incRevenue,
      expectPrimaryGreater: true,
    }),
    comparePair({
      id: 'rev_vs_sell',
      title: '營收 vs. 銷貨費用',
      conditionText: '銷貨收入增量 > 銷貨費用增量',
      primary: incRevenue,
      secondary: incSellingExp,
      expectPrimaryGreater: true,
    }),
    comparePair({
      id: 'rev_vs_bad_debt',
      title: '營收 vs. 備抵呆帳',
      conditionText: '銷貨收入增量 > 備抵呆帳增量',
      primary: incRevenue,
      secondary: incBadDebt,
      expectPrimaryGreater: true,
    }),
  ];

  // Section II.2: Financial Structure & Cash Flow
  const latestQ = mopsQuartersDesc[0] ?? null;
  const taLatest = latestQ?.total_assets ?? null;
  const tlLatest = latestQ?.total_liabilities ?? null;
  const cashLatest = latestQ?.cash_and_equivalents ?? null;

  const cashRatioCheck: SpecCheckRuleResult = (() => {
    if (cashLatest === null || taLatest === null || taLatest <= 0) {
      return {
        id: 'cash_ratio',
        title: '現金部位佔比',
        condition_text: '10% <= 現金 / 總資產 <= 25%',
        passed: null,
        status: 'na',
        status_label: 'N/A',
        detail: SPEC_NA_LABEL,
        value: null,
        na_label: SPEC_NA_LABEL,
      };
    }
    const pct = roundTo((cashLatest / taLatest) * 100, 1);
    const passed = pct >= 10 && pct <= 25;
    const hint = pct < 10 ? '低於 10%（留意短期流動性）' : pct > 25 ? '高於 25%（留意資金閒置）' : '落於 10%~25% 最佳效率區間';
    return {
      id: 'cash_ratio',
      title: '現金部位佔比',
      condition_text: '10% <= 現金 / 總資產 <= 25%',
      passed,
      status: passed ? 'pass' : 'fail',
      status_label: passed ? '通過' : '留意',
      detail: `${pct.toFixed(1)}% · ${hint}`,
      value: pct,
      na_label: null,
    };
  })();

  const debtRatioCheck: SpecCheckRuleResult = (() => {
    if (tlLatest === null || taLatest === null || taLatest <= 0) {
      return {
        id: 'debt_ratio',
        title: '負債比率',
        condition_text: '總負債 / 總資產 < 60%',
        passed: null,
        status: 'na',
        status_label: 'N/A',
        detail: SPEC_NA_LABEL,
        value: null,
        na_label: SPEC_NA_LABEL,
      };
    }
    const pct = roundTo((tlLatest / taLatest) * 100, 1);
    const passed = pct < 60;
    return {
      id: 'debt_ratio',
      title: '負債比率',
      condition_text: '總負債 / 總資產 < 60%',
      passed,
      status: passed ? 'pass' : 'fail',
      status_label: passed ? '通過' : '偏高',
      detail: `${pct.toFixed(1)}%（門檻 < 60%）`,
      value: pct,
      na_label: null,
    };
  })();

  // TTM CFO & Net Income for cash quality
  const ttmBlock = blockCurr ?? mopsQuartersDesc;
  const ttmCfo = ttmBlock.length ? ttmBlock.reduce((s, q) => s + q.standalone_cfo, 0) : null;
  const ttmNi = ttmBlock.length ? ttmBlock.reduce((s, q) => s + q.standalone_net_income, 0) : null;

  const cfoQualityCheck: SpecCheckRuleResult = (() => {
    if (ttmCfo === null || ttmNi === null || ttmNi <= 0) {
      return {
        id: 'cfo_to_ni',
        title: '獲利含金量',
        condition_text: '營業活動現金流 / 淨利（>100% 優秀 · 50~100% 合格 · <50% 未通過）',
        passed: null,
        status: 'na',
        grade: 'na',
        status_label: 'N/A',
        detail: `${SPEC_NA_LABEL}（近 ${ttmBlock.length} 季 CFO ${fmtBillion(ttmCfo)} / 淨利 ${fmtBillion(ttmNi)}）`,
        value: null,
        na_label: SPEC_NA_LABEL,
      };
    }
    const pct = roundTo((ttmCfo / ttmNi) * 100, 1);
    if (pct > 100) {
      return {
        id: 'cfo_to_ni',
        title: '獲利含金量',
        condition_text: '營業活動現金流 / 淨利（>100% 優秀 · 50~100% 合格 · <50% 未通過）',
        passed: true,
        status: 'pass',
        grade: 'excellent',
        status_label: '優秀',
        detail: `${pct.toFixed(1)}%（>100%，獲利完全轉化為現金流）`,
        value: pct,
        na_label: null,
      };
    }
    if (pct >= 50) {
      return {
        id: 'cfo_to_ni',
        title: '獲利含金量',
        condition_text: '營業活動現金流 / 淨利（>100% 優秀 · 50~100% 合格 · <50% 未通過）',
        passed: true,
        status: 'pass',
        grade: 'qualified',
        status_label: '合格',
        detail: `${pct.toFixed(1)}%（50%~100%，需持續觀察應收/存貨佔用）`,
        value: pct,
        na_label: null,
      };
    }
    return {
      id: 'cfo_to_ni',
      title: '獲利含金量',
      condition_text: '營業活動現金流 / 淨利（>100% 優秀 · 50~100% 合格 · <50% 未通過）',
      passed: false,
      status: 'fail',
      grade: 'fail',
      status_label: '未通過',
      detail: `${pct.toFixed(1)}%（<50%，獲利品質警示，留意帳面盈餘虛胖）`,
      value: pct,
      na_label: null,
    };
  })();

  const structureChecks = [cashRatioCheck, debtRatioCheck, cfoQualityCheck];

  // TTM annualization factor when < 4 quarters exist (e.g. recently listed)
  const ttmScale = ttmBlock.length > 0 && ttmBlock.length < 4 ? 4 / ttmBlock.length : 1;
  const ttmRev = ttmBlock.length ? ttmBlock.reduce((s, q) => s + q.standalone_revenue, 0) * ttmScale : null;
  const ttmGp = ttmBlock.length ? ttmBlock.reduce((s, q) => s + q.standalone_gross_profit, 0) * ttmScale : null;
  const ttmOp = ttmBlock.length ? ttmBlock.reduce((s, q) => s + q.standalone_operating_profit, 0) * ttmScale : null;
  const ttmOpex = ttmBlock.length ? ttmBlock.reduce((s, q) => s + q.standalone_operating_expenses, 0) * ttmScale : null;
  const ttmNonOp = ttmBlock.length ? ttmBlock.reduce((s, q) => s + q.standalone_non_op, 0) * ttmScale : null;
  const ttmNiAnn = ttmNi !== null ? ttmNi * ttmScale : null;

  const invEnd = latestQ?.inventories ?? null;
  const arEnd = latestQ?.accounts_receivable ?? null;
  const apEnd = latestQ?.accounts_payable ?? null;
  const cogsTtm = ttmRev !== null && ttmGp !== null ? ttmRev - ttmGp : null;

  const companyDso =
    arEnd !== null && ttmRev !== null && ttmRev > 0 ? roundTo((arEnd / ttmRev) * 365, 1) : null;

  // Section III: Characteristics & Lifecycle
  const bm = classifyBusinessModel(company);
  const dsoThresholdDays = bm.model === 'B2C' ? 14 : 90;
  const dsoBenchmarkLabel = bm.model === 'B2C' ? '應收天數 < 14 天' : '應收天數 <= 60~90 天';
  const dsoStatus: 'pass' | 'warn' | 'na' =
    companyDso === null
      ? 'na'
      : bm.model === 'B2C'
      ? companyDso < 14
        ? 'pass'
        : 'warn'
      : companyDso <= 90
      ? 'pass'
      : 'warn';

  const listedYears = parseListedYearsExact(company?.listed_date);
  const lifecycleStage: 'mature' | 'young' | 'unknown' =
    listedYears === null ? 'unknown' : listedYears > 5 ? 'mature' : 'young';
  const primaryMultiple: 'PE' | 'PS' = lifecycleStage === 'young' ? 'PS' : 'PE';
  const lifecycleLabel =
    lifecycleStage === 'mature'
      ? `大型/成熟企業（上市 ${listedYears?.toFixed(1)} 年 > 5 年）`
      : lifecycleStage === 'young'
      ? `小型/成長期企業（上市 ${listedYears?.toFixed(1)} 年 < 5 年）`
      : '未提供上市日期（預設成熟估值基準）';

  const marketCapNtd =
    priceCurrent > 0 && sharesOutstanding > 0 ? priceCurrent * sharesOutstanding : null;
  const annualRevK =
    ttmRev !== null && ttmRev > 0
      ? ttmRev
      : estAnnualRevenueK !== null && estAnnualRevenueK !== undefined && estAnnualRevenueK > 0
      ? estAnnualRevenueK
      : null;
  const psRatio =
    marketCapNtd !== null && annualRevK !== null && annualRevK > 0
      ? roundTo(marketCapNtd / (annualRevK * 1000), 2)
      : null;
  const perShareRev =
    annualRevK !== null && sharesOutstanding > 0
      ? roundTo((annualRevK * 1000) / sharesOutstanding, 2)
      : null;

  const ttmEps =
    ttmBlock.length >= 4
      ? ttmBlock.reduce((s, q) => s + q.standalone_eps, 0)
      : bwibbu?.implied_ttm_eps ?? null;
  const peRatio =
    bwibbu?.pe_ratio && bwibbu.pe_ratio > 0
      ? roundTo(bwibbu.pe_ratio, 2)
      : ttmEps && ttmEps > 0 && priceCurrent > 0
      ? roundTo(priceCurrent / ttmEps, 2)
      : null;

  // Section IV: Industry Comparison
  const sm = indBench.spec_metrics;
  const makePeerRow = (opts: {
    key: SpecBenchmarkMetricKey;
    label: string;
    unit: '%' | '天' | 'x' | '倍';
    companyValue: number | null;
    dp?: number;
    thresholdLabel?: string;
    checkFn?: (v: number) => boolean;
    note?: string;
  }): PeerComparisonRow => {
    const stat: SpecBenchmarkStat = sm[opts.key];
    const val = opts.companyValue !== null && Number.isFinite(opts.companyValue) ? roundTo(opts.companyValue, opts.dp ?? 1) : null;
    const passed = val !== null && opts.checkFn ? opts.checkFn(val) : null;
    const status: PeerComparisonRow['status'] =
      val === null ? 'na' : passed === true ? 'pass' : passed === false ? 'fail' : 'info';
    return {
      key: opts.key,
      label: opts.label,
      unit: opts.unit,
      company_value: val,
      company_display: val !== null ? `${val.toFixed(opts.dp ?? 1)}${opts.unit}` : 'N/A',
      peer_median: stat.median,
      peer_mean: stat.mean,
      peer_samples: stat.samples,
      peer_source: stat.source,
      threshold_label: opts.thresholdLabel,
      passed,
      status,
      na_label: val === null ? SPEC_NA_LABEL : null,
      note: opts.note,
    };
  };

  const companyGrossMargin =
    ttmGp !== null && ttmRev !== null && ttmRev > 0 ? (ttmGp / ttmRev) * 100 : null;
  const companyOpExRatio =
    ttmOpex !== null && ttmRev !== null && ttmRev > 0 ? (ttmOpex / ttmRev) * 100 : null;

  const rdSumCurr = sumBlockField(blockCurr, (q) => q.standalone_rd_expenses);
  const revSumCurr = sumBlockField(blockCurr, (q) => q.standalone_revenue);
  const rdRatioCurr =
    rdSumCurr !== null && revSumCurr !== null && revSumCurr > 0
      ? roundTo((rdSumCurr / revSumCurr) * 100, 2)
      : null;
  const rdSumPrev1 = sumBlockField(blockPrev1, (q) => q.standalone_rd_expenses);
  const revSumPrev1 = sumBlockField(blockPrev1, (q) => q.standalone_revenue);
  const rdRatioPrev1 =
    rdSumPrev1 !== null && revSumPrev1 !== null && revSumPrev1 > 0
      ? roundTo((rdSumPrev1 / revSumPrev1) * 100, 2)
      : null;
  const rdSumPrev2 = sumBlockField(blockPrev2, (q) => q.standalone_rd_expenses);
  const revSumPrev2 = sumBlockField(blockPrev2, (q) => q.standalone_revenue);
  const rdRatioPrev2 =
    rdSumPrev2 !== null && revSumPrev2 !== null && revSumPrev2 > 0
      ? roundTo((rdSumPrev2 / revSumPrev2) * 100, 2)
      : null;

  const rdRatioInc = computeSafeIncremental({
    key: 'rd_ratio',
    label: '研發費用率',
    unit: '比率',
    basis: 'flow_4q',
    curr: rdRatioCurr,
    prev1: rdRatioPrev1,
    prev2: rdRatioPrev2,
    unavailableReason: '財報未單獨揭露研發費用',
  });

  const rdDeltaAssessment = (() => {
    if (rdRatioCurr === null) return '財報未單獨揭露研發費用';
    if (rdRatioInc.pct === null) {
      return rdRatioInc.na_label || '研發費用基期為零或年度不足，無法比較增量';
    }
    const diff = rdRatioInc.pct - sm.rd_ratio_delta.median;
    if (diff >= 5) {
      return `研發投入動能優於同業（本公司增量 ${rdRatioInc.pct.toFixed(1)}% vs 同業中位數 ${sm.rd_ratio_delta.median.toFixed(1)}%）`;
    }
    if (diff <= -5) {
      return `研發費用率增量低於同業（本公司 ${rdRatioInc.pct.toFixed(1)}% vs 同業中位數 ${sm.rd_ratio_delta.median.toFixed(1)}%），呈現費用收斂`;
    }
    return `研發費用率變化幅度與同業相當（本公司 ${rdRatioInc.pct.toFixed(1)}% vs 同業 ${sm.rd_ratio_delta.median.toFixed(1)}%）`;
  })();

  const opConvRate =
    ttmOp !== null && ttmGp !== null && ttmGp > 0 ? (ttmOp / ttmGp) * 100 : null;
  const nonOpRatio =
    ttmNonOp !== null && ttmRev !== null && ttmRev > 0 ? (ttmNonOp / ttmRev) * 100 : null;

  const profitabilityAndExpense: PeerComparisonRow[] = [
    makePeerRow({
      key: 'gross_margin',
      label: '毛利率',
      unit: '%',
      companyValue: companyGrossMargin,
      dp: 1,
      thresholdLabel: '> 10%',
      checkFn: (v) => v > 10,
    }),
    makePeerRow({
      key: 'op_expense_ratio',
      label: '營業費用率',
      unit: '%',
      companyValue: companyOpExRatio,
      dp: 1,
      thresholdLabel: '< 20%',
      checkFn: (v) => v < 20,
    }),
    makePeerRow({
      key: 'rd_ratio',
      label: '研發費用率',
      unit: '%',
      companyValue: rdRatioCurr,
      dp: 2,
      note: '當年度研發費用 / 營收',
    }),
    makePeerRow({
      key: 'rd_ratio_delta',
      label: '研發費用率增量',
      unit: '%',
      companyValue: rdRatioInc.pct,
      dp: 1,
      note: rdDeltaAssessment,
    }),
    makePeerRow({
      key: 'op_conversion_rate',
      label: '營業淨利轉化率',
      unit: '%',
      companyValue: opConvRate,
      dp: 1,
      thresholdLabel: '> 60%',
      checkFn: (v) => v > 60,
    }),
    makePeerRow({
      key: 'non_op_ratio',
      label: '業外收入佔比',
      unit: '%',
      companyValue: nonOpRatio,
      dp: 2,
    }),
  ];

  // Section IV.2 Efficiency & Turnover
  const invRevRatio =
    invEnd !== null && ttmRev !== null && ttmRev > 0 ? (invEnd / ttmRev) * 100 : null;
  const dpoVal =
    apEnd !== null && cogsTtm !== null && cogsTtm > 0 ? (apEnd / cogsTtm) * 365 : null;
  const dioVal =
    invEnd !== null && cogsTtm !== null && cogsTtm > 0 ? (invEnd / cogsTtm) * 365 : null;
  const opCycleVal = dioVal !== null && companyDso !== null ? dioVal + companyDso : null;
  const cccVal =
    dioVal !== null && companyDso !== null && dpoVal !== null
      ? dioVal + companyDso - dpoVal
      : null;

  const apTurnover =
    apEnd !== null && apEnd > 0 && cogsTtm !== null && cogsTtm > 0 ? cogsTtm / apEnd : null;
  const invTurnover =
    invEnd !== null && invEnd > 0 && cogsTtm !== null && cogsTtm > 0 ? cogsTtm / invEnd : null;
  const arTurnover =
    arEnd !== null && arEnd > 0 && ttmRev !== null && ttmRev > 0 ? ttmRev / arEnd : null;

  const efficiencyAndTurnover: PeerComparisonRow[] = [
    makePeerRow({ key: 'inventory_revenue_ratio', label: '存貨營收比', unit: '%', companyValue: invRevRatio, dp: 1 }),
    makePeerRow({ key: 'dpo', label: '應付帳款天數 (DPO)', unit: '天', companyValue: dpoVal, dp: 1 }),
    makePeerRow({ key: 'dio', label: '存貨銷售天數 (DIO)', unit: '天', companyValue: dioVal, dp: 1 }),
    makePeerRow({ key: 'dso', label: '應收帳款天數 (DSO)', unit: '天', companyValue: companyDso, dp: 1 }),
    makePeerRow({ key: 'operating_cycle', label: '營業循環 (DIO+DSO)', unit: '天', companyValue: opCycleVal, dp: 1 }),
    makePeerRow({ key: 'ccc', label: '現金循環 (CCC)', unit: '天', companyValue: cccVal, dp: 1 }),
    makePeerRow({ key: 'ap_turnover', label: '應付帳款週轉率', unit: 'x', companyValue: apTurnover, dp: 2 }),
    makePeerRow({ key: 'inv_turnover', label: '存貨銷售週轉率', unit: 'x', companyValue: invTurnover, dp: 2 }),
    makePeerRow({ key: 'ar_turnover', label: '應收帳款週轉率', unit: 'x', companyValue: arTurnover, dp: 2 }),
  ];

  // Section IV.3 Leverage (DOL, DFL, DTL) with Section I.2 exception guard
  const revCurr4 = sumBlockField(blockCurr, (q) => q.standalone_revenue);
  const revPrev4 = sumBlockField(blockPrev1, (q) => q.standalone_revenue);
  const ebitCurr4 = sumBlockField(blockCurr, (q) => q.standalone_operating_profit);
  const ebitPrev4 = sumBlockField(blockPrev1, (q) => q.standalone_operating_profit);
  const ebtCurr4 = sumBlockField(
    blockCurr,
    (q) => q.standalone_pretax_income ?? q.standalone_operating_profit + q.standalone_non_op
  );
  const ebtPrev4 = sumBlockField(
    blockPrev1,
    (q) => q.standalone_pretax_income ?? q.standalone_operating_profit + q.standalone_non_op
  );

  const dRevLev = revCurr4 !== null && revPrev4 !== null ? revCurr4 - revPrev4 : null;
  const dEbitLev = ebitCurr4 !== null && ebitPrev4 !== null ? ebitCurr4 - ebitPrev4 : null;
  const dEbtLev = ebtCurr4 !== null && ebtPrev4 !== null ? ebtCurr4 - ebtPrev4 : null;

  let dol: number | null = null;
  let dolNa: string | null = null;
  if (
    revPrev4 === null ||
    ebitPrev4 === null ||
    dRevLev === null ||
    dEbitLev === null ||
    revPrev4 <= 0 ||
    ebitPrev4 <= 0 ||
    dRevLev === 0
  ) {
    dolNa = blockPrev1 ? SPEC_NA_LABEL : '財報不足 8 季，無法計算跨期營運槓桿';
  } else {
    dol = roundTo((dEbitLev * revPrev4) / (dRevLev * ebitPrev4), 2);
  }

  let dfl: number | null = null;
  let dflNa: string | null = null;
  if (
    ebitPrev4 === null ||
    ebtPrev4 === null ||
    dEbitLev === null ||
    dEbtLev === null ||
    ebitPrev4 <= 0 ||
    ebtPrev4 <= 0 ||
    dEbitLev === 0
  ) {
    dflNa = blockPrev1 ? SPEC_NA_LABEL : '財報不足 8 季，無法計算跨期財務槓桿';
  } else {
    dfl = roundTo((dEbtLev * ebitPrev4) / (dEbitLev * ebtPrev4), 2);
  }

  let dtl: number | null = null;
  let dtlNa: string | null = null;
  if (dol !== null && dfl !== null) {
    dtl = roundTo(dol * dfl, 2);
  } else {
    dtlNa = dolNa || dflNa || SPEC_NA_LABEL;
  }

  // Section IV.4 Three-Factor DuPont Comparison
  const teLatest = latestQ?.total_equity ?? null;
  const coNetMargin =
    ttmNiAnn !== null && ttmRev !== null && ttmRev > 0 ? roundTo((ttmNiAnn / ttmRev) * 100, 1) : null;
  const coAssetTurnover =
    ttmRev !== null && taLatest !== null && taLatest > 0 ? roundTo(ttmRev / taLatest, 2) : null;
  const coEquityMultiplier =
    taLatest !== null && teLatest !== null && teLatest > 0 ? roundTo(taLatest / teLatest, 2) : null;
  const coRoe =
    ttmNiAnn !== null && teLatest !== null && teLatest > 0 ? roundTo((ttmNiAnn / teLatest) * 100, 1) : null;

  const coDriver = classifyDupontDriver(
    coNetMargin,
    coAssetTurnover,
    coEquityMultiplier,
    sm.net_margin.median,
    sm.asset_turnover.median,
    sm.equity_multiplier.median
  );
  const indDriver = classifyDupontDriver(
    sm.net_margin.median,
    sm.asset_turnover.median,
    sm.equity_multiplier.median,
    10.0,
    0.72,
    1.65
  );

  // Section V: Operational & Exit Decision Rules
  let histPriceHigh = 0;
  let histHighYear: number | null = null;
  let histPriceLow = Infinity;
  let histLowYear: number | null = null;
  let startYear: number | null = null;
  let endYear: number | null = null;
  let validPriceYears = 0;

  for (const r of annualPrices) {
    const yr = Number(r.year);
    const ph = Number(r.price_high ?? 0);
    const pl = Number(r.price_low ?? 0);
    if (ph > 0 || pl > 0) {
      validPriceYears += 1;
      if (Number.isInteger(yr)) {
        startYear = startYear === null ? yr : Math.min(startYear, yr);
        endYear = endYear === null ? yr : Math.max(endYear, yr);
      }
    }
    if (ph > histPriceHigh) {
      histPriceHigh = ph;
      histHighYear = Number.isInteger(yr) ? yr : histHighYear;
    }
    if (pl > 0 && pl < histPriceLow) {
      histPriceLow = pl;
      histLowYear = Number.isInteger(yr) ? yr : histLowYear;
    }
  }
  const hasHistLow = Number.isFinite(histPriceLow) && histPriceLow > 0;
  const allTimeHigh = Math.max(histPriceHigh, priceCurrent);
  if (priceCurrent > histPriceHigh && priceCurrent > 0) {
    histHighYear = new Date().getFullYear();
  }
  const allTimeLow = hasHistLow
    ? priceCurrent > 0
      ? Math.min(histPriceLow, priceCurrent)
      : histPriceLow
    : priceCurrent > 0
    ? priceCurrent
    : 0;
  if (hasHistLow && priceCurrent > 0 && priceCurrent < histPriceLow) {
    histLowYear = new Date().getFullYear();
  }
  const rangePositionPct =
    allTimeHigh > allTimeLow && priceCurrent > 0
      ? roundTo(Math.max(0, Math.min(100, ((priceCurrent - allTimeLow) / (allTimeHigh - allTimeLow)) * 100)), 1)
      : null;
  const fromLowPct =
    allTimeLow > 0 && priceCurrent > 0
      ? roundTo(((priceCurrent - allTimeLow) / allTimeLow) * 100, 1)
      : null;

  const stopLossThreshold = allTimeHigh > 0 ? roundTo(allTimeHigh * 0.8, 2) : 0;
  const drawdownPct =
    allTimeHigh > 0 ? roundTo(((priceCurrent - allTimeHigh) / allTimeHigh) * 100, 1) : 0;
  const isDrawdownTriggered = allTimeHigh > 0 && priceCurrent <= stopLossThreshold;

  const shLt = (shareholding?.longterm_analytics ?? {}) as Record<string, any>;
  const shPrior = (shareholding?.prior_period_comparison ?? {}) as Record<string, any>;
  const shTotalWeeks = Number(shPrior.total_weeks_available ?? (Array.isArray(shareholding?.weekly_series) ? shareholding.weekly_series.length : 0));
  const curM400 = Number(shLt.current_major_400 ?? NaN);
  const delta12w = Number(shLt.delta_12w ?? NaN);
  const delta4w = Number(shLt.delta_4w ?? NaN);
  const deltaRetail12w = Number(shLt.delta_retail_12w ?? NaN);
  const vs1wDiff = Number(shPrior?.vs_1w?.major_400_diff ?? NaN);
  const isMajorSellingTriggered =
    shTotalWeeks >= 2 &&
    ((Number.isFinite(delta12w) && delta12w <= -1.5) ||
      (Number.isFinite(deltaRetail12w) && deltaRetail12w >= 1.5) ||
      (Number.isFinite(vs1wDiff) && vs1wDiff <= -1.0 && Number.isFinite(delta4w) && delta4w <= -1.0));

  const majorSellingDetail = (() => {
    if (!shareholding || shTotalWeeks === 0) {
      return '尚未取得 TDCC 集保股權分散資料（點擊同步或切換至籌碼頁可更新）';
    }
    if (shTotalWeeks < 2) {
      return `目前僅 1 週官方集保快照（大股東 ${Number.isFinite(curM400) ? curM400.toFixed(1) + '%' : '—'}），累計多週後將自動追蹤減持趨勢`;
    }
    if (isMajorSellingTriggered) {
      return `近12週 >400張大股東減持 ${delta12w.toFixed(2)}% / 散戶增減 ${deltaRetail12w >= 0 ? '+' : ''}${deltaRetail12w.toFixed(2)}%，出現籌碼鬆動出貨訊號`;
    }
    return `近12週 >400張大股東持股變動 ${Number.isFinite(delta12w) ? (delta12w >= 0 ? '+' : '') + delta12w.toFixed(2) + '%' : '—'}（目前持股 ${Number.isFinite(curM400) ? curM400.toFixed(1) + '%' : '—'}），未達顯著出貨標準`;
  })();

  const upsidePct = roundTo((Number.isFinite(upsideDecimal) ? upsideDecimal : 0) * 100, 1);
  const isUpsideSellTriggered = Number.isFinite(upsidePct) && upsidePct <= 5.0;

  const triggeredCount =
    (isDrawdownTriggered ? 1 : 0) +
    (isMajorSellingTriggered ? 1 : 0) +
    (isUpsideSellTriggered ? 1 : 0);

  const overallAction: '停損' | '賣出' | '續抱觀察' = isDrawdownTriggered
    ? '停損'
    : isMajorSellingTriggered || isUpsideSellTriggered
    ? '賣出'
    : '續抱觀察';

  const exceptionItems: Array<{ label: string; na_label: string; abs_diff_text: string }> = [];
  for (const inc of [incRevenue, incInventory, incAr, incGrossProfit, incSellingExp, incBadDebt, rdRatioInc]) {
    if (inc.na_label) {
      exceptionItems.push({
        label: inc.label,
        na_label: inc.na_label,
        abs_diff_text:
          inc.abs_diff !== null
            ? inc.unit === '千元'
              ? `絕對金額變化 ${fmtBillion(inc.abs_diff)}`
              : `絕對比率變化 ${inc.abs_diff >= 0 ? '+' : ''}${inc.abs_diff.toFixed(2)}%`
            : '無基期金額',
      });
    }
  }
  if (dolNa && blockPrev1) {
    exceptionItems.push({
      label: '營運槓桿 (DOL)',
      na_label: dolNa,
      abs_diff_text: `Δ營收 ${fmtBillion(dRevLev)} · ΔEBIT ${fmtBillion(dEbitLev)}`,
    });
  }
  if (dflNa && blockPrev1) {
    exceptionItems.push({
      label: '財務槓桿 (DFL)',
      na_label: dflNa,
      abs_diff_text: `ΔEBIT ${fmtBillion(dEbitLev)} · ΔEBT ${fmtBillion(dEbtLev)}`,
    });
  }

  return {
    spec_version: '1.0',
    independent_notice: '',
    quarters_available: qCount,
    has_3y_baseline: has3yBaseline,
    baseline_note: baselineNote,
    period_labels: [
      blockCurr ? formatBlockLabel(blockCurr) : '當期',
      blockPrev1 ? formatBlockLabel(blockPrev1) : '前一年',
      blockPrev2 ? formatBlockLabel(blockPrev2) : '前二年',
    ],
    section1_methodology: {
      formula_text: 'OOO增量 = (本年度 OOO - 前 2 年 OOO 平均) / 前 2 年 OOO 平均',
      exception_rule_text: '若分母為 0 或負數（虧損、零基期或無變動），標註 N/A 並以絕對金額變化輔助說明',
      periods_summary: blockCurr
        ? {
            current_label: formatBlockLabel(blockCurr),
            prev1_label: blockPrev1 ? formatBlockLabel(blockPrev1) : '無',
            prev2_label: blockPrev2 ? formatBlockLabel(blockPrev2) : null,
          }
        : null,
      exception_items: exceptionItems,
    },
    section2_thresholds: {
      operational_checks: opChecks,
      operational_passed_count: opChecks.filter((c) => c.passed === true).length,
      operational_evaluable_count: opChecks.filter((c) => c.passed !== null).length,
      structure_checks: structureChecks,
      structure_passed_count: structureChecks.filter((c) => c.passed === true).length,
      structure_evaluable_count: structureChecks.filter((c) => c.passed !== null).length,
    },
    section3_characteristics: {
      business_model: bm.model,
      business_model_reason: bm.reason,
      industry_name: company?.industry_name || indBench.name || '一般產業',
      company_dso: companyDso,
      dso_benchmark_label: dsoBenchmarkLabel,
      dso_threshold_days: dsoThresholdDays,
      dso_status: dsoStatus,
      listed_date: formatListedDateStr(company?.listed_date),
      listed_years: listedYears,
      lifecycle_stage: lifecycleStage,
      lifecycle_label: lifecycleLabel,
      primary_multiple: primaryMultiple,
      pe_ratio: peRatio,
      ps_ratio: psRatio,
      market_cap_billion: marketCapNtd !== null ? roundTo(marketCapNtd / 1e8, 2) : null,
      annual_revenue_billion: annualRevK !== null ? roundTo(annualRevK / 1e5, 2) : null,
      per_share_revenue: perShareRev,
    },
    section4_industry_comparison: {
      industry_name: indBench.name,
      peer_count: indBench.peer_count,
      profitability_and_expense: profitabilityAndExpense,
      rd_delta_comparison: {
        company_rd_ratio_curr: rdRatioCurr,
        company_rd_ratio_prev1: rdRatioPrev1,
        company_rd_ratio_prev2: rdRatioPrev2,
        company_rd_ratio_delta_pct: rdRatioInc.pct,
        company_rd_ratio_abs_diff: rdRatioInc.abs_diff,
        company_na_label: rdRatioInc.na_label,
        peer_rd_ratio_median: sm.rd_ratio.median,
        peer_rd_ratio_mean: sm.rd_ratio.mean,
        peer_rd_delta_median: sm.rd_ratio_delta.median,
        peer_rd_delta_mean: sm.rd_ratio_delta.mean,
        assessment: rdDeltaAssessment,
      },
      efficiency_and_turnover: efficiencyAndTurnover,
      leverage: {
        dol,
        dol_na_label: dolNa,
        dol_peer_median: sm.dol.median,
        dol_peer_mean: sm.dol.mean,
        dfl,
        dfl_na_label: dflNa,
        dfl_peer_median: sm.dfl.median,
        dfl_peer_mean: sm.dfl.mean,
        dtl,
        dtl_na_label: dtlNa,
        dtl_peer_median: sm.dtl.median,
        dtl_peer_mean: sm.dtl.mean,
        context_changes: {
          rev_curr: revCurr4 !== null ? roundTo(revCurr4, 0) : null,
          rev_prev: revPrev4 !== null ? roundTo(revPrev4, 0) : null,
          rev_diff: dRevLev !== null ? roundTo(dRevLev, 0) : null,
          ebit_curr: ebitCurr4 !== null ? roundTo(ebitCurr4, 0) : null,
          ebit_prev: ebitPrev4 !== null ? roundTo(ebitPrev4, 0) : null,
          ebit_diff: dEbitLev !== null ? roundTo(dEbitLev, 0) : null,
          ebt_curr: ebtCurr4 !== null ? roundTo(ebtCurr4, 0) : null,
          ebt_prev: ebtPrev4 !== null ? roundTo(ebtPrev4, 0) : null,
          ebt_diff: dEbtLev !== null ? roundTo(dEbtLev, 0) : null,
        },
      },
      dupont_3factor: {
        company: {
          roe: coRoe,
          net_margin: coNetMargin,
          asset_turnover: coAssetTurnover,
          equity_multiplier: coEquityMultiplier,
          driver_type: coDriver,
        },
        industry: {
          roe_median: sm.roe.median,
          roe_mean: sm.roe.mean,
          net_margin_median: sm.net_margin.median,
          asset_turnover_median: sm.asset_turnover.median,
          equity_multiplier_median: sm.equity_multiplier.median,
          driver_type: indDriver,
        },
        comparison_summary: `本公司屬「${coDriver}」（ROE ${coRoe !== null ? coRoe.toFixed(1) + '%' : 'N/A'}），同業基準屬「${indDriver}」（中位數 ${sm.roe.median.toFixed(1)}%）`,
      },
    },
    section5_exit_rules: {
      overall_action: overallAction,
      triggered_count: triggeredCount,
      rules: [
        {
          id: 'drawdown_20',
          title: '股價高點往下 20%',
          threshold_label: '現價 <= 歷史最高價 × 80%',
          recommended_action: '停損',
          triggered: isDrawdownTriggered,
          status: isDrawdownTriggered ? 'triggered_stoploss' : 'safe',
          current_value_label: `${drawdownPct.toFixed(1)}%（停損線 $${stopLossThreshold.toFixed(1)}）`,
          detail: isDrawdownTriggered
            ? `現價 $${priceCurrent.toFixed(1)} 已跌破歷史最高 $${allTimeHigh.toFixed(1)} 之 80%（$${stopLossThreshold.toFixed(1)}），觸發停損`
            : `現價 $${priceCurrent.toFixed(1)} 距歷史最高 $${allTimeHigh.toFixed(1)} 回撤 ${drawdownPct.toFixed(1)}%，高於停損線 $${stopLossThreshold.toFixed(1)}`,
          metrics: {
            price_current: priceCurrent,
            all_time_high: allTimeHigh,
            all_time_low: allTimeLow,
            hist_high: histPriceHigh > 0 ? roundTo(histPriceHigh, 2) : null,
            hist_low: hasHistLow ? roundTo(histPriceLow, 2) : null,
            hist_high_year: histHighYear,
            hist_low_year: histLowYear,
            start_year: startYear,
            end_year: endYear,
            range_position_pct: rangePositionPct,
            from_low_pct: fromLowPct,
            stop_loss_price: stopLossThreshold,
            drawdown_pct: drawdownPct,
            years_checked: validPriceYears,
          },
        },
        {
          id: 'major_selling',
          title: '大股東出貨',
          threshold_label: '400張以上12週減持 >= 1.5% 或散戶增 >= 1.5%',
          recommended_action: '賣出',
          triggered: isMajorSellingTriggered,
          status: isMajorSellingTriggered ? 'triggered_sell' : shTotalWeeks < 2 ? 'info' : 'safe',
          current_value_label:
            shTotalWeeks >= 2 && Number.isFinite(delta12w)
              ? `12W ${delta12w >= 0 ? '+' : ''}${delta12w.toFixed(2)}%`
              : Number.isFinite(curM400)
              ? `大股東 ${curM400.toFixed(1)}%`
              : '未載入',
          detail: majorSellingDetail,
          metrics: {
            total_weeks: shTotalWeeks,
            current_major_400: Number.isFinite(curM400) ? curM400 : null,
            delta_12w: Number.isFinite(delta12w) ? delta12w : null,
            delta_retail_12w: Number.isFinite(deltaRetail12w) ? deltaRetail12w : null,
          },
        },
        {
          id: 'upside_under_5',
          title: '上行空間 <= 5%',
          threshold_label: '估值上行空間 <= 5.0%',
          recommended_action: '賣出',
          triggered: isUpsideSellTriggered,
          status: isUpsideSellTriggered ? 'triggered_sell' : 'safe',
          current_value_label: `${upsidePct >= 0 ? '+' : ''}${upsidePct.toFixed(1)}%`,
          detail: isUpsideSellTriggered
            ? `採用估值模型上行空間僅 ${upsidePct.toFixed(1)}%（<= 5%），潛在報酬空間有限，建議賣出`
            : `採用估值模型上行空間為 +${upsidePct.toFixed(1)}%（> 5%），尚未觸發獲利了結門檻`,
          metrics: {
            upside_pct: upsidePct,
          },
        },
      ],
    },
  };
}
