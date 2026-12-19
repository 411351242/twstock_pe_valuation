export interface PeerSample {
  stock_id: string;
  name: string;
  value: number;
}

export interface DistributionBin {
  label: string;
  range_min: number;
  range_max: number;
  is_open_low?: boolean;
  is_open_high?: boolean;
  is_log?: boolean;
  count: number;
  pct: number;
  has_company: boolean;
  peers_sample: PeerSample[];
}

export type DistributionMetricKey =
  | 'net_margin'
  | 'roe'
  | 'cfo_ratio'
  | 'market_cap'
  | 'ccc'
  | 'gross_margin'
  | 'op_expense_ratio'
  | 'rd_ratio'
  | 'op_conversion_rate'
  | 'dso'
  | 'dol'
  | 'dfl'
  | 'dtl'
  | 'inventory_revenue_ratio'
  | 'ap_turnover'
  | 'inv_turnover'
  | 'ar_turnover'
  | 'rd_ratio_delta'
  | 'non_op_ratio';

export interface MetricDistribution {
  metric_key: DistributionMetricKey;
  label: string;
  unit: string;
  higher_is_better: boolean;
  sample_count: number;
  total_peers: number;
  is_sparse: boolean;
  mean: number;
  median: number;
  q1: number;
  q3: number;
  min: number;
  max: number;
  company_value: number | null;
  company_rank: number | null;
  company_percentile: number | null;
  company_bin_index: number | null;
  mean_bin_index: number | null;
  median_bin_index: number | null;
  company_marker_index: number | null;
  threshold_value: number | null;
  threshold_label: string | null;
  threshold_bin_index: number | null;
  bins: DistributionBin[];
  peer_points?: PeerSample[];
}

function roundTo(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

function quantileSorted(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function formatRangeVal(v: number, dp: number): string {
  const r = roundTo(v, dp);
  return Number.isInteger(r) ? String(r) : r.toFixed(dp);
}

function formatCompactScaleVal(v: number, dp: number, isMarketCap: boolean): string {
  if (!isMarketCap) return formatRangeVal(v, dp);
  if (Math.abs(v) >= 10000) {
    return `${roundTo(v / 10000, 1)}萬`;
  }
  if (Math.abs(v) >= 100) {
    return String(Math.round(v));
  }
  return formatRangeVal(v, 1);
}

/**
 * 計算數值落於直方圖分箱序列的連續內插位置（供 Chart.js 精確繪製垂直基準線與標記）
 */
export function resolveMarkerBinIndex(
  bins: DistributionBin[],
  val: number | null
): number | null {
  if (val === null || !Number.isFinite(val) || !bins.length) return null;

  for (let i = 0; i < bins.length; i++) {
    const b = bins[i];
    if (b.is_open_low && val < b.range_max) {
      return i;
    }
    if (b.is_open_high && val >= b.range_min) {
      return i;
    }
    const isLast = i === bins.length - 1;
    const inBin = isLast
      ? val >= b.range_min && val <= b.range_max
      : val >= b.range_min && val < b.range_max;
    if (inBin) {
      if (b.is_log && b.range_min > 0 && b.range_max > b.range_min && val > 0) {
        const logSpan = Math.log(b.range_max / b.range_min);
        const frac = clamp(Math.log(val / b.range_min) / logSpan, 0, 1);
        return roundTo(i - 0.5 + frac, 3);
      }
      const span = b.range_max - b.range_min;
      if (span <= 0) return i;
      const frac = clamp((val - b.range_min) / span, 0, 1);
      return roundTo(i - 0.5 + frac, 3);
    }
  }

  if (val < bins[0].range_min) return -0.4;
  return bins.length - 0.6;
}

export interface BuildDistributionOptions {
  metric_key: DistributionMetricKey;
  label: string;
  unit: string;
  higher_is_better: boolean;
  total_peers: number;
  company_stock_id?: string;
  company_name?: string;
  company_value?: number | null;
  decimals?: number;
  threshold_value?: number | null;
  threshold_label?: string | null;
  /** 固定分段邊界（僅當呼叫端明確指定時使用） */
  fixed_edges?: Array<{ min: number; max: number; label: string; is_open_high?: boolean }>;
  /** 分箱尺度：linear（預設）、log（跨量級正值產業全距）、auto（依該產業全距自動判斷） */
  range_scale?: 'linear' | 'log' | 'auto';
  target_bins?: number;
}

/**
 * 依據同業完整樣本陣列建立分布統計：
 * - 產業平均 (Mean)
 * - 產業中位數 (Median)
 * - Q1 / Q3 / Min / Max
 * - 直方圖分箱 (含各箱代表同業列表)
 * - 目標企業於同業中的排名 (Rank) 與百分位 (PR)
 */
export function buildMetricDistribution(
  rawSamples: PeerSample[],
  opts: BuildDistributionOptions
): MetricDistribution {
  const dp = opts.decimals ?? 1;
  const sampleMap = new Map<string, PeerSample>();
  for (const s of rawSamples) {
    if (!s.stock_id || !Number.isFinite(s.value)) continue;
    sampleMap.set(s.stock_id, {
      stock_id: s.stock_id,
      name: s.name || s.stock_id,
      value: s.value,
    });
  }

  // 若目標公司有效數值但尚未收錄於樣本集，納入同業比較池以維持分布一致性
  if (
    opts.company_stock_id &&
    opts.company_value !== null &&
    opts.company_value !== undefined &&
    Number.isFinite(opts.company_value) &&
    !sampleMap.has(opts.company_stock_id)
  ) {
    sampleMap.set(opts.company_stock_id, {
      stock_id: opts.company_stock_id,
      name: opts.company_name || opts.company_stock_id,
      value: opts.company_value,
    });
  }

  const samples = Array.from(sampleMap.values());
  const values = samples.map((s) => s.value);
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;

  const meanVal = n > 0 ? values.reduce((a, b) => a + b, 0) / n : 0;
  const medianVal = n > 0 ? quantileSorted(sorted, 0.5) : 0;
  const q1Val = n > 0 ? quantileSorted(sorted, 0.25) : 0;
  const q3Val = n > 0 ? quantileSorted(sorted, 0.75) : 0;
  const minVal = n > 0 ? sorted[0] : 0;
  const maxVal = n > 0 ? sorted[n - 1] : 0;

  let cVal: number | null =
    opts.company_value !== null &&
    opts.company_value !== undefined &&
    Number.isFinite(opts.company_value)
      ? opts.company_value
      : opts.company_stock_id && sampleMap.has(opts.company_stock_id)
      ? sampleMap.get(opts.company_stock_id)!.value
      : null;

  let rank: number | null = null;
  let percentile: number | null = null;
  if (cVal !== null && n > 0) {
    const betterCount = opts.higher_is_better
      ? values.filter((v) => v > cVal!).length
      : values.filter((v) => v < cVal!).length;
    const worseCount = opts.higher_is_better
      ? values.filter((v) => v < cVal!).length
      : values.filter((v) => v > cVal!).length;
    const equalCount = Math.max(0, n - betterCount - worseCount);
    rank = betterCount + 1;
    percentile = n === 1 ? 50 : Math.round(((worseCount + 0.5 * Math.max(0, equalCount - 1)) / (n - 1)) * 100);
    percentile = clamp(percentile, 0, 100);
  }

  // 建立直方圖分箱
  const bins: DistributionBin[] = [];
  if (opts.fixed_edges && opts.fixed_edges.length > 0) {
    for (const edge of opts.fixed_edges) {
      bins.push({
        label: edge.label,
        range_min: edge.min,
        range_max: edge.max,
        is_open_high: edge.is_open_high,
        count: 0,
        pct: 0,
        has_company: false,
        peers_sample: [],
      });
    }
  } else if (n > 0) {
    const targetBins = clamp(opts.target_bins ?? 9, 5, 12);
    const isMarketCap = opts.metric_key === 'market_cap';
    const scaleMode = opts.range_scale ?? 'linear';
    const useLogScale =
      minVal > 0 &&
      maxVal > minVal &&
      (scaleMode === 'log' || (scaleMode === 'auto' && maxVal / Math.max(minVal, 0.1) >= 10));

    if (useLogScale) {
      const ratio = maxVal / minVal;
      for (let i = 0; i < targetBins; i++) {
        const bMin = minVal * ratio ** (i / targetBins);
        const bMax = i === targetBins - 1 ? maxVal : minVal * ratio ** ((i + 1) / targetBins);
        bins.push({
          label: `${formatCompactScaleVal(bMin, dp, isMarketCap)}~${formatCompactScaleVal(bMax, dp, isMarketCap)}`,
          range_min: roundTo(bMin, dp + 1),
          range_max: roundTo(bMax, dp + 1),
          is_log: true,
          count: 0,
          pct: 0,
          has_company: false,
          peers_sample: [],
        });
      }
    } else if (scaleMode === 'auto') {
      let coreMin = minVal;
      let coreMax = maxVal;
      if (coreMax - coreMin < 1e-6) {
        const pad = Math.max(10 ** -dp, Math.abs(coreMin) * 0.08);
        coreMin = Math.max(isMarketCap ? 0 : -Infinity, coreMin - pad);
        coreMax += pad;
        if (coreMax - coreMin < 1e-6) coreMax = coreMin + 1;
      }
      const step = (coreMax - coreMin) / targetBins;
      for (let i = 0; i < targetBins; i++) {
        const bMin = coreMin + step * i;
        const bMax = i === targetBins - 1 ? coreMax : coreMin + step * (i + 1);
        bins.push({
          label: `${formatCompactScaleVal(bMin, dp, isMarketCap)}~${formatCompactScaleVal(bMax, dp, isMarketCap)}`,
          range_min: roundTo(bMin, dp + 1),
          range_max: roundTo(bMax, dp + 1),
          count: 0,
          pct: 0,
          has_company: false,
          peers_sample: [],
        });
      }
    } else {
      const p5 = quantileSorted(sorted, 0.05);
      const p95 = quantileSorted(sorted, 0.95);
      const hasLowTail = n >= 6 && minVal < p5 - (p95 - p5) * 0.25;
      const hasHighTail = n >= 6 && maxVal > p95 + (p95 - p5) * 0.25;

      let coreMin = hasLowTail ? p5 : minVal;
      let coreMax = hasHighTail ? p95 : maxVal;
      if (coreMax - coreMin < 1e-6) {
        const pad = Math.max(10 ** -dp, Math.abs(coreMin) * 0.08);
        coreMin -= pad;
        coreMax += pad;
      }

      const coreBinCount = Math.max(
        4,
        targetBins - (hasLowTail ? 1 : 0) - (hasHighTail ? 1 : 0)
      );
      const step = (coreMax - coreMin) / coreBinCount;

      if (hasLowTail) {
        bins.push({
          label: `<${formatRangeVal(coreMin, dp)}`,
          range_min: minVal,
          range_max: coreMin,
          is_open_low: true,
          count: 0,
          pct: 0,
          has_company: false,
          peers_sample: [],
        });
      }

      for (let i = 0; i < coreBinCount; i++) {
        const bMin = coreMin + step * i;
        const bMax = i === coreBinCount - 1 ? coreMax : coreMin + step * (i + 1);
        bins.push({
          label: `${formatRangeVal(bMin, dp)}~${formatRangeVal(bMax, dp)}`,
          range_min: roundTo(bMin, dp + 1),
          range_max: roundTo(bMax, dp + 1),
          count: 0,
          pct: 0,
          has_company: false,
          peers_sample: [],
        });
      }

      if (hasHighTail) {
        bins.push({
          label: `≥${formatRangeVal(coreMax, dp)}`,
          range_min: coreMax,
          range_max: maxVal,
          is_open_high: true,
          count: 0,
          pct: 0,
          has_company: false,
          peers_sample: [],
        });
      }
    }
  }

  const findBinIndex = (v: number): number => {
    if (!bins.length) return -1;
    for (let i = 0; i < bins.length; i++) {
      const b = bins[i];
      if (b.is_open_low && v < b.range_max) return i;
      if (b.is_open_high && v >= b.range_min) return i;
      const isLast = i === bins.length - 1;
      if (isLast) {
        if (v >= b.range_min && v <= b.range_max + 1e-9) return i;
      } else if (v >= b.range_min && v < b.range_max) {
        return i;
      }
    }
    return v < bins[0].range_min ? 0 : bins.length - 1;
  };

  for (const s of samples) {
    const bIdx = findBinIndex(s.value);
    if (bIdx >= 0) {
      bins[bIdx].count += 1;
      bins[bIdx].peers_sample.push({
        stock_id: s.stock_id,
        name: s.name,
        value: roundTo(s.value, dp),
      });
    }
  }

  for (const b of bins) {
    b.pct = n > 0 ? roundTo((b.count / n) * 100, 1) : 0;
    b.peers_sample.sort((a, x) =>
      opts.higher_is_better ? x.value - a.value : a.value - x.value
    );
    b.peers_sample = b.peers_sample.slice(0, 5);
  }

  let companyBinIndex: number | null = null;
  if (cVal !== null && bins.length > 0) {
    companyBinIndex = findBinIndex(cVal);
    if (companyBinIndex >= 0) {
      bins[companyBinIndex].has_company = true;
    }
  }

  return {
    metric_key: opts.metric_key,
    label: opts.label,
    unit: opts.unit,
    higher_is_better: opts.higher_is_better,
    sample_count: n,
    total_peers: opts.total_peers,
    is_sparse: n < 3,
    mean: roundTo(meanVal, dp),
    median: roundTo(medianVal, dp),
    q1: roundTo(q1Val, dp),
    q3: roundTo(q3Val, dp),
    min: roundTo(minVal, dp),
    max: roundTo(maxVal, dp),
    company_value: cVal !== null ? roundTo(cVal, dp) : null,
    company_rank: rank,
    company_percentile: percentile,
    company_bin_index: companyBinIndex,
    mean_bin_index: n > 0 ? resolveMarkerBinIndex(bins, meanVal) : null,
    median_bin_index: n > 0 ? resolveMarkerBinIndex(bins, medianVal) : null,
    company_marker_index: cVal !== null ? resolveMarkerBinIndex(bins, cVal) : null,
    threshold_value: opts.threshold_value ?? null,
    threshold_label: opts.threshold_label ?? null,
    threshold_bin_index:
      opts.threshold_value !== null && opts.threshold_value !== undefined
        ? resolveMarkerBinIndex(bins, opts.threshold_value)
        : null,
    bins,
    peer_points: samples
      .map((s) => ({
        stock_id: s.stock_id,
        name: s.name,
        value: roundTo(s.value, dp),
      }))
      .sort((a, b) => a.value - b.value),
  };
}

export const MARKET_CAP_DISTRIBUTION_EDGES: Array<{
  min: number;
  max: number;
  label: string;
  is_open_high?: boolean;
}> = [
  { min: 0, max: 50, label: '<50億' },
  { min: 50, max: 200, label: '50~200億' },
  { min: 200, max: 500, label: '200~500億' },
  { min: 500, max: 1000, label: '500~1千億' },
  { min: 1000, max: 3000, label: '1千~3千億' },
  { min: 3000, max: 10000, label: '3千~1兆' },
  { min: 10000, max: 1000000, label: '≥1兆', is_open_high: true },
];
