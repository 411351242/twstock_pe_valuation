/* ─── 估值主結果渲染、圖表引擎、階段公式與情境敏感度試算 ─── */

function renderQualityWarnings(d) {
  const banner = document.getElementById('quality-warnings-banner');
  if (!banner) return;
  const warnings = Array.isArray(d?.quality_warnings) ? d.quality_warnings : [];
  if (!warnings.length) {
    banner.innerHTML = '';
    banner.className = 'quality-warnings-banner hidden';
    return;
  }

  const hasDanger = warnings.some((w) => w.severity === 'danger');
  const hasWarning = warnings.some((w) => w.severity === 'warning');
  const sevLabel = (sev) => (sev === 'danger' ? '警示' : sev === 'warning' ? '注意' : '說明');

  banner.className = `quality-warnings-banner${hasDanger ? ' has-danger' : hasWarning ? ' has-warning' : ''}`;
  banner.innerHTML = `
    <div class="qw-header">
      <span>盈餘品質與估值提示</span>
    </div>
    <div class="qw-list">
      ${warnings
        .map((w) => {
          const sev = w.severity === 'danger' || w.severity === 'warning' ? w.severity : 'info';
          return `
            <div class="qw-item ${sev}">
              <span class="qw-severity ${sev}">${sevLabel(sev)}</span>
              <div class="qw-body">
                <div class="qw-title">${escapeHtml(w.title || w.code || '提示')}<span class="qw-stage">${escapeHtml(
            w.stage || ''
          )}</span></div>
                <div class="qw-detail">${escapeHtml(w.detail || '')}</div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

let activeEpsChartMode = 'annual';
let activeRiverPriceMode = 'range';

function switchEpsChartMode(mode) {
  activeEpsChartMode = mode === 'quarter' ? 'quarter' : 'annual';
  document.querySelectorAll('#eps-chart-mode-tabs .ts-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === activeEpsChartMode);
  });
  if (currentValuationData) {
    if (typeof Chart !== 'undefined') {
      renderEpsTrendChart(currentValuationData, activeEpsChartMode);
    } else {
      drawCanvasEPSTrend(currentValuationData);
    }
  }
}
window.switchEpsChartMode = switchEpsChartMode;

function resolveHistoricalRangeSummary(d) {
  if (d?.historical_price_range && Array.isArray(d.historical_price_range.annual_series)) {
    return d.historical_price_range;
  }
  const isPbMode = d?.valuation_mode === 'PB';
  const rows = (isPbMode && d?.pb_table ? d.pb_table : d?.pe_table) || [];
  const series = rows
    .filter((r) => Number(r.price_high) > 0 && Number(r.price_low) > 0)
    .map((r) => ({
      year: Number(r.year),
      price_high: Number(r.price_high),
      price_low: Number(r.price_low),
      avg_close: Number(r.avg_close) > 0 ? Number(r.avg_close) : (Number(r.price_high) + Number(r.price_low)) / 2,
      adj_avg_close: Number(r.adj_avg_close) > 0 ? Number(r.adj_avg_close) : undefined,
      adj_close_end: Number(r.adj_close_end) > 0 ? Number(r.adj_close_end) : undefined,
    }))
    .sort((a, b) => a.year - b.year);

  let histHigh = null;
  let histHighYear = null;
  let histLow = null;
  let histLowYear = null;
  for (const pt of series) {
    if (histHigh === null || pt.price_high > histHigh) {
      histHigh = pt.price_high;
      histHighYear = pt.year;
    }
    if (histLow === null || pt.price_low < histLow) {
      histLow = pt.price_low;
      histLowYear = pt.year;
    }
  }
  const cur = Number(d?.price_current) > 0 ? Number(d.price_current) : 0;
  const overallHigh = histHigh !== null && cur > 0 ? Math.max(histHigh, cur) : histHigh ?? (cur || null);
  const overallLow = histLow !== null && cur > 0 ? Math.min(histLow, cur) : histLow ?? (cur || null);
  const posPct =
    overallHigh !== null && overallLow !== null && cur > 0 && overallHigh > overallLow
      ? Math.round(Math.max(0, Math.min(100, ((cur - overallLow) / (overallHigh - overallLow)) * 100)) * 10) / 10
      : null;
  const vsHighPct =
    overallHigh && cur > 0 ? Math.round(((cur - overallHigh) / overallHigh) * 1000) / 10 : null;
  const vsLowPct =
    overallLow && cur > 0 ? Math.round(((cur - overallLow) / overallLow) * 1000) / 10 : null;

  return {
    years_count: series.length,
    start_year: series.length ? series[0].year : null,
    end_year: series.length ? series[series.length - 1].year : null,
    hist_high: histHigh,
    hist_high_year: histHighYear,
    hist_low: histLow,
    hist_low_year: histLowYear,
    overall_high: overallHigh,
    overall_low: overallLow,
    price_current: cur,
    position_pct: posPct,
    vs_high_pct: vsHighPct,
    vs_low_pct: vsLowPct,
    annual_series: series,
  };
}

function updateRiverPriceDrawdown(d, mode = activeRiverPriceMode) {
  const ddEl = document.getElementById('m-price-dd');
  const sepEl = document.getElementById('m-price-dd-sep');
  if (!ddEl) return;

  const cur = Number(d?.price_current);
  if (!Number.isFinite(cur) || cur <= 0) {
    ddEl.textContent = '';
    ddEl.className = 'river-price-dd hidden';
    ddEl.removeAttribute('title');
    if (sepEl) sepEl.classList.add('hidden');
    return;
  }

  const isPbMode = d?.valuation_mode === 'PB';
  const hr = resolveHistoricalRangeSummary(d);
  const useRange = mode === 'range' && hr?.annual_series?.length > 0;
  const rows = useRange
    ? hr.annual_series
    : (isPbMode && d?.pb_table ? d.pb_table : d?.pe_table) || [];

  let peak = null;
  let peakYear = null;
  for (const r of rows) {
    const h = Number(r?.price_high);
    if (Number.isFinite(h) && h > 0 && (peak === null || h > peak)) {
      peak = h;
      peakYear = r?.year ?? null;
    }
  }
  if (peak === null && useRange && hr?.overall_high > 0) {
    peak = Number(hr.overall_high);
    peakYear = hr.hist_high_year ?? null;
  }
  if (peak === null || peak <= 0) {
    ddEl.textContent = '';
    ddEl.className = 'river-price-dd hidden';
    ddEl.removeAttribute('title');
    if (sepEl) sepEl.classList.add('hidden');
    return;
  }

  const effectivePeak = Math.max(peak, cur);
  const effectiveYear = cur > peak ? (new Date().getFullYear()) : peakYear;
  const ddPct = ((cur - effectivePeak) / effectivePeak) * 100;
  const startYr = rows.length ? rows[0].year : null;
  const endYr = rows.length ? rows[rows.length - 1].year : null;
  const spanLabel = startYr && endYr ? (startYr === endYr ? `${startYr} 年` : `${startYr}–${endYr}`) : '資料區間';
  const adjHint = mode === 'adjusted' ? '（未還原價基準）' : '';

  ddEl.textContent = ddPct <= -0.05 ? `回撤 ${ddPct.toFixed(1)}%` : '回撤 0.0%';
  ddEl.title = `${spanLabel}高點 $${effectivePeak.toFixed(1)}${effectiveYear ? ` (${effectiveYear})` : ''} 起算回撤${adjHint}`;
  ddEl.className = `river-price-dd ${ddPct <= -20 ? 'warn' : ddPct <= -0.05 ? 'neg' : 'flat'}`;
  if (sepEl) sepEl.classList.remove('hidden');
}

function renderHistoricalRangeSummaryBar(d) {
  const host = document.getElementById('river-hist-range-summary');
  if (!host) return;
  if (activeRiverPriceMode !== 'range') {
    host.innerHTML = '';
    host.classList.add('hidden');
    return;
  }
  const hr = resolveHistoricalRangeSummary(d);
  if (!hr || hr.overall_high == null || hr.overall_low == null || hr.overall_high <= 0) {
    host.innerHTML = '';
    host.classList.add('hidden');
    return;
  }

  const fmtP = (v) =>
    v == null || isNaN(v)
      ? '—'
      : `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
  const fmtSignedPct = (v) => (v == null || isNaN(v) ? '—' : `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(1)}%`);

  const lo = Number(hr.overall_low);
  const hi = Number(hr.overall_high);
  const cur = Number(hr.price_current || 0);
  const posPct = hr.position_pct != null ? Math.max(0, Math.min(100, Number(hr.position_pct))) : 50;
  const stopLine = hi * 0.8;
  const stopPct = hi > lo && stopLine >= lo ? Math.max(0, Math.min(100, ((stopLine - lo) / (hi - lo)) * 100)) : null;

  host.className = 'river-hist-range-summary';
  host.innerHTML = `
    <div class="river-hist-range-top">
      <div class="river-hist-endpoint low">
        <span class="hist-ep-tag">歷史最低${hr.hist_low_year ? ` (${hr.hist_low_year})` : ''}</span>
        <span class="hist-ep-val">${fmtP(lo)}</span>
        <span class="hist-ep-diff pos">現價 ${fmtSignedPct(hr.vs_low_pct)}</span>
      </div>
      <div class="river-hist-center-meta">
        <span class="hist-pos-badge">區間位階 <strong>${hr.position_pct != null ? `${hr.position_pct.toFixed(1)}%` : '—'}</strong></span>
      </div>
      <div class="river-hist-endpoint high">
        <span class="hist-ep-tag">歷史最高${hr.hist_high_year ? ` (${hr.hist_high_year})` : ''}</span>
        <span class="hist-ep-val">${fmtP(hi)}</span>
        <span class="hist-ep-diff ${Number(hr.vs_high_pct) <= -20 ? 'neg' : 'neu'}">現價 ${fmtSignedPct(hr.vs_high_pct)}</span>
      </div>
    </div>
    <div class="hist-range-bar-track" title="歷史區間 ${fmtP(lo)} ~ ${fmtP(hi)}｜目前 ${fmtP(cur)}（位階 ${hr.position_pct != null ? hr.position_pct.toFixed(1) + '%' : '—'}）">
      <div class="hist-range-bar-fill" style="width:${posPct.toFixed(1)}%;"></div>
      ${stopPct !== null ? `<div class="hist-range-stop-tick" style="left:${stopPct.toFixed(1)}%;" title="高點 -20% 停損參考線 ${fmtP(stopLine)}"></div>` : ''}
      <div class="hist-range-marker" style="left:${posPct.toFixed(1)}%;"></div>
    </div>
  `;
}

function updateRiverChartTitle(d, mode = activeRiverPriceMode) {
  const isPbMode = d?.valuation_mode === 'PB';
  const hr = resolveHistoricalRangeSummary(d);
  const riverRows =
    mode === 'range' && hr?.annual_series?.length
      ? hr.annual_series
      : (isPbMode && d?.pb_table ? d.pb_table : d?.pe_table) || [];
  const hasAdj = riverRows.some((r) => Number(r.adj_avg_close) > 0 || Number(r.adj_close_end) > 0);
  const riverTitle = document.getElementById('chart-river-title');
  if (!riverTitle) return;
  const baseRiver =
    mode === 'range'
      ? '歷史高低價格區間'
      : isPbMode
      ? '歷史淨值比 (P/B) 河流圖'
      : '歷史本益比河流圖';
  const modeSuffix =
    mode === 'adjusted'
      ? hasAdj
        ? ' · 還原權息'
        : ' · 尚無還原資料'
      : '';
  if (riverRows.length >= 2) {
    const yFirst = riverRows[0].year;
    const yLast = riverRows[riverRows.length - 1].year;
    riverTitle.textContent = `${baseRiver} (${yFirst}–${yLast} · ${riverRows.length} 年)${modeSuffix}`;
  } else if (riverRows.length === 1) {
    riverTitle.textContent = `${baseRiver} (${riverRows[0].year})${modeSuffix}`;
  } else {
    riverTitle.textContent = `${baseRiver}${modeSuffix}`;
  }
}

function switchRiverPriceMode(mode) {
  activeRiverPriceMode = mode === 'adjusted' ? 'adjusted' : mode === 'range' ? 'range' : 'unadjusted';
  document.querySelectorAll('#river-price-mode-tabs .ts-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === activeRiverPriceMode);
  });
  if (currentValuationData) {
    renderHistoricalRangeSummaryBar(currentValuationData);
    updateRiverPriceDrawdown(currentValuationData, activeRiverPriceMode);
    updateRiverChartTitle(currentValuationData, activeRiverPriceMode);
    if (typeof Chart !== 'undefined') {
      renderRiverChart(currentValuationData, activeRiverPriceMode);
    } else {
      drawCanvasPERiver(currentValuationData);
    }
  }
}
window.switchRiverPriceMode = switchRiverPriceMode;

function renderResult(d) {
  currentValuationData = d;
  const singleEmpty = document.getElementById('single-empty-state');
  const resultArea = document.getElementById('result-area');
  if (singleEmpty) singleEmpty.classList.add('hidden');
  if (resultArea) resultArea.classList.remove('hidden');
  const bmHost = document.getElementById('card-peer-benchmarks');
  if (bmHost && bmHost.clientWidth > 0) {
    lastDistTrackContainerW = bmHost.clientWidth;
  }
  if (typeof updateWatchlistButtonState === 'function') {
    updateWatchlistButtonState();
  }
  renderQualityWarnings(d);

  const fmt = (v, dp = 2) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(dp));
  const cur = (v) => (v == null || isNaN(v) ? '—' : `$${Number(v).toFixed(1)}`);

  const epsCyEl = document.getElementById('m-eps-cy');
  if (epsCyEl) epsCyEl.textContent = fmt(d.eps_this_year);
  const epsNyEl = document.getElementById('m-eps-ny');
  if (epsNyEl) epsNyEl.textContent = fmt(d.eps_next_year);
  const priceCurEl = document.getElementById('m-price-cur');
  if (priceCurEl) priceCurEl.textContent = cur(d.price_current);
  const mRrEl = document.getElementById('m-rr-best');
  if (mRrEl) mRrEl.textContent = fmt(d.best_risk_reward);

  const hasQuarters = Array.isArray(d.eps_quarters) && d.eps_quarters.length > 0;
  const epsTabsEl = document.getElementById('eps-chart-mode-tabs');
  if (epsTabsEl) {
    epsTabsEl.classList.toggle('hidden', !hasQuarters);
    if (!hasQuarters) activeEpsChartMode = 'annual';
    epsTabsEl.querySelectorAll('.ts-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === activeEpsChartMode);
    });
  }

  const fe = d.financial_evaluation || {};
  document.getElementById('m-market-cap').textContent = `${fe.market_cap_billion || 0} 億`;
  document.getElementById('m-cap-badge').textContent = fe.is_large_cap ? '大市值 (>200億)' : '中小型 (<200億)';

  const cf = fe.cash_flow_matrix || {};
  document.getElementById('m-cf-category').textContent = cf.category || '甲類';
  const cfSub = (cf.label || '營運正常').replace(/^【[^】]+】\s*/, '');
  document.getElementById('m-cf-label').textContent = cfSub || '營運正常';

  const ch = d.company_history || {};

  const cpaFirm = ch.cpa_firm || '未提供';
  document.getElementById('m-cpa-firm').textContent = cpaFirm;
  const isBig4 =
    cpaFirm.includes('勤業') || cpaFirm.includes('資誠') || cpaFirm.includes('安侯') || cpaFirm.includes('安永');
  document.getElementById('m-cpa-badge').textContent = isBig4 ? '四大會計師' : '一般會計師';

  const shStr =
    ch.shares_outstanding_str || (d.shares_outstanding ? `${(d.shares_outstanding / 1e8).toFixed(2)} 億股` : '—');
  document.getElementById('m-shares-out').textContent = shStr;
  document.getElementById('m-shares-par').textContent = ch.par_value ? `面額 ${ch.par_value}` : '面額 $10';

  const prefStr = ch.preferred_shares ? `${(ch.preferred_shares / 1e4).toFixed(0)} 萬股` : '無';
  document.getElementById('m-pref-shares').textContent = prefStr;
  const privStr = ch.private_placement_shares ? `${(ch.private_placement_shares / 1e4).toFixed(0)} 萬股私募` : '無私募';
  document.getElementById('m-priv-shares').textContent = privStr;

  const webEl = document.getElementById('m-website-link');
  if (ch.website) {
    webEl.href = ch.website;
    webEl.textContent = '前往官網';
    webEl.style.pointerEvents = 'auto';
    document.getElementById('m-website-domain').textContent = ch.website
      .replace('https://', '')
      .replace('http://', '')
      .split('/')[0];
  } else {
    webEl.href = '#';
    webEl.textContent = '無官網';
    webEl.style.pointerEvents = 'none';
    document.getElementById('m-website-domain').textContent = '—';
  }

  const listedYears = ch.listed_years
    ? `上市 ${ch.listed_years} 年`
    : ch.setup_years
    ? `成立 ${ch.setup_years} 年`
    : '—';
  document.getElementById('m-company-years').textContent = listedYears;
  const setupSubText = ch.setup_years ? `成立 ${ch.setup_years} 年` : '';
  const dateSub =
    ch.listed_date && ch.listed_date !== '—'
      ? `上市 ${ch.listed_date}${setupSubText ? ` (${setupSubText})` : ''}`
      : ch.setup_date && ch.setup_date !== '—'
      ? `成立 ${ch.setup_date}`
      : '—';
  document.getElementById('m-company-dates').textContent = dateSub;

  const ind = fe.industry_comparison || {};
  const dists = ind.distributions || {};
  const specSec3 = d.spec_evaluation?.section3_characteristics || {};
  const specSec4 = d.spec_evaluation?.section4_industry_comparison || {};
  const dsoThresh = specSec3.business_model === 'B2C' ? 14 : 90;

  const bmCompNameEl = document.getElementById('bm-legend-company-name');
  if (bmCompNameEl) {
    const rawLegendName = (ch.company_name || '').trim();
    bmCompNameEl.textContent = rawLegendName ? (rawLegendName.length > 8 ? rawLegendName.slice(0, 8) : rawLegendName) : '本企業';
  }

  renderDistributionBenchmarkTrack('rd_ratio', dists.rd_ratio, ind.company_rd_ratio, ind.industry_rd_ratio_mean, ind.industry_rd_ratio_median, '%', true, 2);
  renderDistributionBenchmarkTrack('net_margin', dists.net_margin, ind.company_net_margin, ind.industry_net_margin_mean ?? ind.industry_net_margin, ind.industry_net_margin_median ?? ind.industry_net_margin, '%', true, 1);
  renderDistributionBenchmarkTrack('roe', dists.roe, ind.company_roe, ind.industry_roe_mean ?? ind.industry_roe, ind.industry_roe_median ?? ind.industry_roe, '%', true, 1);

  const effRowsAll = Array.isArray(specSec4.efficiency_and_turnover) ? specSec4.efficiency_and_turnover : [];
  const findEff = (k) => effRowsAll.find((r) => r.key === k) || null;
  const effInvRev = findEff('inventory_revenue_ratio');
  const effApTurn = findEff('ap_turnover');
  const effInvTurn = findEff('inv_turnover');
  const effArTurn = findEff('ar_turnover');
  const effDso = findEff('dso');
  const effCcc = findEff('ccc');
  renderDistributionBenchmarkTrack('inventory_revenue_ratio', dists.inventory_revenue_ratio, ind.company_inventory_revenue_ratio ?? effInvRev?.company_value, ind.industry_inventory_revenue_ratio_mean ?? effInvRev?.peer_mean, ind.industry_inventory_revenue_ratio_median ?? effInvRev?.peer_median, '%', false, 1);
  renderDistributionBenchmarkTrack('ap_turnover', dists.ap_turnover, ind.company_ap_turnover ?? effApTurn?.company_value, ind.industry_ap_turnover_mean ?? effApTurn?.peer_mean, ind.industry_ap_turnover_median ?? effApTurn?.peer_median, 'x', false, 2);
  renderDistributionBenchmarkTrack('inv_turnover', dists.inv_turnover, ind.company_inv_turnover ?? effInvTurn?.company_value, ind.industry_inv_turnover_mean ?? effInvTurn?.peer_mean, ind.industry_inv_turnover_median ?? effInvTurn?.peer_median, 'x', true, 2);
  renderDistributionBenchmarkTrack('ar_turnover', dists.ar_turnover, ind.company_ar_turnover ?? effArTurn?.company_value, ind.industry_ar_turnover_mean ?? effArTurn?.peer_mean, ind.industry_ar_turnover_median ?? effArTurn?.peer_median, 'x', true, 2);
  renderDistributionBenchmarkTrack('ccc', dists.ccc, effCcc?.company_value, effCcc?.peer_mean, effCcc?.peer_median, '天', false, 1);

  const levObj = specSec4.leverage || {};
  renderDistributionBenchmarkTrack('dol', dists.dol, ind.company_dol ?? levObj.dol, ind.industry_dol_mean ?? levObj.dol_peer_mean, ind.industry_dol_median ?? levObj.dol_peer_median, 'x', true, 2);
  renderDistributionBenchmarkTrack('dfl', dists.dfl, ind.company_dfl ?? levObj.dfl, ind.industry_dfl_mean ?? levObj.dfl_peer_mean, ind.industry_dfl_median ?? levObj.dfl_peer_median, 'x', false, 2);
  renderDistributionBenchmarkTrack('dtl', dists.dtl, ind.company_dtl ?? levObj.dtl, ind.industry_dtl_mean ?? levObj.dtl_peer_mean, ind.industry_dtl_median ?? levObj.dtl_peer_median, 'x', false, 2);

  const rdComp = specSec4.rd_delta_comparison || {};
  const profitRows = specSec4.profitability_and_expense || [];
  const nonOpRow = profitRows.find((r) => r.key === 'non_op_ratio') || {};
  renderDistributionBenchmarkTrack(
    'rd_ratio_delta',
    dists.rd_ratio_delta,
    ind.company_rd_ratio_delta ?? rdComp.company_rd_ratio_delta_pct,
    ind.industry_rd_ratio_delta_mean ?? rdComp.peer_rd_delta_mean,
    ind.industry_rd_ratio_delta_median ?? rdComp.peer_rd_delta_median,
    '%',
    true,
    1
  );
  renderDistributionBenchmarkTrack(
    'non_op_ratio',
    dists.non_op_ratio,
    ind.company_non_op_ratio ?? nonOpRow.company_value,
    ind.industry_non_op_ratio_mean ?? nonOpRow.peer_mean,
    ind.industry_non_op_ratio_median ?? nonOpRow.peer_median,
    '%',
    false,
    2
  );

  const bmSrcBadge = document.getElementById('benchmark-source-badge');
  if (bmSrcBadge) {
    const srcText =
      ind.benchmark_source === 'dynamic_market'
        ? `中位數 / 平均基準 (${ind.peer_count || 0} 檔同業)`
        : ind.benchmark_source === 'hybrid_market'
        ? `市場基準 (${ind.peer_count || 0} 檔)`
        : '產業基準';
    bmSrcBadge.textContent = `${ind.industry_name || '同業'} · ${srcText}`;
  }

  const dp = fe.dupont || {};
  const dpSpec = specSec4.dupont_3factor || {};
  const dpComp = dpSpec.company || {};
  const dpInd = dpSpec.industry || {};
  document.getElementById('dp-roe').textContent = `${dpComp.roe ?? dp.roe ?? 0}%`;
  document.getElementById('dp-margin').textContent = `${dpComp.net_margin ?? dp.net_margin ?? 0}%`;
  document.getElementById('dp-turnover').textContent = `${dpComp.asset_turnover ?? dp.asset_turnover ?? 0}x`;
  document.getElementById('dp-multiplier').textContent = `${dpComp.equity_multiplier ?? dp.equity_multiplier ?? 0}x`;
  document.getElementById('dp-ebit-margin').textContent = `${dp.ebit_margin || 0}%`;
  document.getElementById('dp-interest-burden').textContent = `${dp.interest_burden || 0}x`;
  document.getElementById('dp-tax-retention').textContent = `${dp.tax_retention || 0}x`;
  document.getElementById('dp-liability-ratio').textContent = `${dp.liability_ratio || 0}%`;

  const setTxt = (id, txt) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };
  setTxt('dp-driver-badge', dpComp.driver_type ? `${dpComp.driver_type} · 同業 ${dpInd.driver_type || '—'}` : '三因子 / 進階拆解');
  setTxt('dp-peer-roe', dpInd.roe_median != null ? `同業中位 ${Number(dpInd.roe_median).toFixed(1)}% · 均 ${Number(dpInd.roe_mean ?? dpInd.roe_median).toFixed(1)}%` : '同業中位 —');
  setTxt('dp-peer-margin', dpInd.net_margin_median != null ? `同業中位 ${Number(dpInd.net_margin_median).toFixed(1)}%` : '同業中位 —');
  setTxt('dp-peer-turnover', dpInd.asset_turnover_median != null ? `同業中位 ${Number(dpInd.asset_turnover_median).toFixed(2)}x` : '同業中位 —');
  setTxt('dp-peer-multiplier', dpInd.equity_multiplier_median != null ? `同業中位 ${Number(dpInd.equity_multiplier_median).toFixed(2)}x` : '同業中位 —');
  const dpSumEl = document.getElementById('dp-compare-summary');
  if (dpSumEl) {
    dpSumEl.textContent = dpSpec.comparison_summary || '';
    dpSumEl.classList.toggle('hidden', !dpSpec.comparison_summary);
  }

  renderLeverageBreakdownSection(levObj, ind);

  const isPbMode = d.valuation_mode === 'PB';
  const riverRows = (isPbMode && d.pb_table ? d.pb_table : d.pe_table) || [];
  const hrSummary = resolveHistoricalRangeSummary(d);
  const hasRangeSeries = Array.isArray(hrSummary?.annual_series) && hrSummary.annual_series.length > 0;
  const hasAdjPrices = riverRows.some((r) => Number(r.adj_avg_close) > 0 || Number(r.adj_close_end) > 0);
  const riverTabsEl = document.getElementById('river-price-mode-tabs');
  if (riverTabsEl) {
    if (!hasAdjPrices && activeRiverPriceMode === 'adjusted') {
      activeRiverPriceMode = 'unadjusted';
    }
    if (!hasRangeSeries && activeRiverPriceMode === 'range') {
      activeRiverPriceMode = 'unadjusted';
    }
    riverTabsEl.querySelectorAll('.ts-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === activeRiverPriceMode);
      if (btn.dataset.mode === 'adjusted') {
        btn.disabled = !hasAdjPrices;
        btn.title = hasAdjPrices ? '切換顯示含除權息還原股價趨勢' : '尚無還原權息歷史資料，請先執行資料同步';
      } else if (btn.dataset.mode === 'range') {
        btn.disabled = !hasRangeSeries;
        btn.title = hasRangeSeries ? '檢視全部蒐集年度之歷史最高與最低區間' : '尚無歷年價格區間資料';
      }
    });
  }
  renderHistoricalRangeSummaryBar(d);
  updateRiverPriceDrawdown(d, activeRiverPriceMode);
  updateRiverChartTitle(d, activeRiverPriceMode);
  const legHigh = document.getElementById('legend-river-high');
  const legLow = document.getElementById('legend-river-low');
  if (legHigh) legHigh.textContent = isPbMode ? '昂貴 P/B 通道' : '昂貴本益比通道';
  if (legLow) legLow.textContent = isPbMode ? '便宜 P/B 通道' : '便宜本益比通道';
  const lblCon = document.getElementById('lbl-con-title');
  const lblSta = document.getElementById('lbl-sta-title');
  if (lblCon) lblCon.textContent = isPbMode ? '保守估算（歷史 P/B 均值）' : '保守估算（歷史本益比均值）';
  if (lblSta) lblSta.textContent = isPbMode ? '不動估算（近一年 P/B）' : '不動估算（近一年本益比）';

  const con = d.price_range_conservative || {};
  const sta = d.price_range_static_pe || {};
  const pc = d.price_current || 0;
  const priceNums = [con.price_lower, con.price_upper, sta.price_lower, sta.price_upper, pc]
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v > 0);
  const sharedPriceBounds = priceNums.length
    ? { min: Math.min(...priceNums), max: Math.max(...priceNums) }
    : null;
  renderPriceBar('con', con.price_lower, con.price_upper, pc, sharedPriceBounds);
  renderPriceBar('sta', sta.price_lower, sta.price_upper, pc, sharedPriceBounds);

  renderGauge(d.best_risk_reward);

  const cls = d.classification || {};
  const badge = document.getElementById('classification-badge');
  badge.className = `badge tier-${cls.tier ?? 0}`;
  badge.textContent = isPbMode
    ? `P/B 淨值模式 · 淨值 $${fmt(d.nav_per_share)} · PB ${fmt(d.pb_current)}x · ${cls.label || '—'}`
    : cls.label || '—';

  const coreFailed = Array.isArray(cls.failed_core_items) ? cls.failed_core_items : [];
  const minorFailed = Array.isArray(cls.failed_minor_items) ? cls.failed_minor_items : [];
  const naItems = Array.isArray(cls.na_items) ? cls.na_items : [];
  const tipLines = [];
  if (typeof cls.core_total_count === 'number' && cls.core_total_count > 0) {
    tipLines.push(`核心通過 ${cls.core_passed_count ?? 0}/${cls.core_total_count} · 小瑕疵項通過 ${cls.minor_passed_count ?? 0}/${cls.minor_total_count ?? 0}（已排除主觀 DSO）`);
  }
  if (coreFailed.length > 0) {
    tipLines.push(`硬傷未過 (${coreFailed.length})：${coreFailed.map((x) => x.label).join('、')}`);
  }
  if (minorFailed.length > 0) {
    tipLines.push(`小瑕疵 (${minorFailed.length})：${minorFailed.map((x) => x.label).join('、')}`);
  }
  if (naItems.length > 0) {
    tipLines.push(`N/A 不扣分 (${naItems.length})：${naItems.map((x) => x.label).join('、')}`);
  }
  badge.title = tipLines.join('\n') || '';

  const naNoteEl = document.getElementById('classification-na-note');
  if (naNoteEl) {
    if (naItems.length > 0) {
      naNoteEl.textContent = `含 ${naItems.length} 項 N/A（不扣分）`;
      naNoteEl.title = naItems.map((x) => `• ${x.label}：${x.detail || '資料不足'}`).join('\n');
      naNoteEl.classList.remove('hidden');
    } else {
      naNoteEl.textContent = '';
      naNoteEl.title = '';
      naNoteEl.classList.add('hidden');
    }
  }
  renderExitDecisionPanel(d);

  const mopsBadge = document.getElementById('mops-source-badge');
  if (mopsBadge) {
    if (fe.mops_data_status === 'real_mops') {
      mopsBadge.innerHTML = `<span style="color:var(--emerald); font-weight:600;">MOPS 季報 (${fe.mops_quarters_count || 0} 季)</span>`;
    } else {
      mopsBadge.innerHTML = `<span style="color:var(--orange-lite); font-weight:600;">TWSE 推估補值</span> <button type="button" class="btn-secondary btn-compact" onclick="syncActiveStockData()" style="margin-left:8px;">抓取 MOPS 財報</button>`;
    }
  }

  renderChecklist(fe.checklist || [], d);

  // 渲染已移至財務指標檢核卡片內的 6 項門檻分布軌道
  const dsoRuleEl = document.getElementById('bm-rule-dso');
  if (dsoRuleEl) dsoRuleEl.textContent = specSec3.business_model === 'B2C' ? 'B2C ≤14天' : 'B2B ≤90天';
  renderDistributionBenchmarkTrack('market_cap', dists.market_cap, ind.company_market_cap, ind.industry_market_cap_mean ?? ind.industry_market_cap, ind.industry_market_cap_median ?? ind.industry_market_cap, '億', true, 0, 200, '200億');
  renderDistributionBenchmarkTrack('gross_margin', dists.gross_margin, ind.company_gross_margin, ind.industry_gross_margin_mean, ind.industry_gross_margin_median, '%', true, 1, 10, '10%');
  renderDistributionBenchmarkTrack('op_expense_ratio', dists.op_expense_ratio, ind.company_op_expense_ratio, ind.industry_op_expense_ratio_mean, ind.industry_op_expense_ratio_median, '%', false, 1, 20, '20%');
  renderDistributionBenchmarkTrack('op_conversion_rate', dists.op_conversion_rate, ind.company_op_conversion_rate, ind.industry_op_conversion_rate_mean, ind.industry_op_conversion_rate_median, '%', true, 1, 60, '60%');
  renderDistributionBenchmarkTrack('cfo_ratio', dists.cfo_ratio, ind.company_cfo_ratio, ind.industry_cfo_ratio_mean ?? ind.industry_cfo_ratio, ind.industry_cfo_ratio_median ?? ind.industry_cfo_ratio, '%', true, 1, 50, '50%');
  renderDistributionBenchmarkTrack('dso', dists.dso, ind.company_dso ?? effDso?.company_value, ind.industry_dso_mean ?? effDso?.peer_mean, ind.industry_dso_median ?? effDso?.peer_median, '天', false, 1, dsoThresh, `${dsoThresh}天`);

  renderValuationStages(d);
  initScenarioSimulator(d);
}

/* ─── 情境敏感度試算 (Scenario Sensitivity Simulator) ─── */
let scenarioState = null;

function initScenarioSimulator(d) {
  const card = document.getElementById('scenario-simulator-card');
  if (!card || !d) return;

  const isPbMode = d.valuation_mode === 'PB';
  const con = d.price_range_conservative || {};
  const cashDivBase = Number(d.cash_div || 0);
  const epsCyBase = Number(d.eps_this_year || 0);
  const priceNow = Number(d.price_current || 0);

  if (isPbMode) {
    const navCur = Number(d.nav_per_share || 0);
    const dupontRoe = Number(d.financial_evaluation?.dupont?.roe || 0);
    const impliedRoePct =
      navCur > 0 && epsCyBase > 0 ? (epsCyBase / navCur) * 100 : dupontRoe > 0 ? dupontRoe : 10;
    const payoutPct =
      epsCyBase > 0 ? Math.max(0, Math.min(90, Math.round((cashDivBase / epsCyBase) * 100))) : 50;

    scenarioState = {
      mode: 'PB',
      stockId: d.stock_id,
      priceCurrent: priceNow,
      navCurrent: navCur,
      pbLowRef: Number(con.pb_low_ref || con.pe_low_ref || 0.9),
      pbHighRef: Number(con.pb_high_ref || con.pe_high_ref || 1.4),
      base: {
        roePct: Math.round(impliedRoePct * 10) / 10,
        payoutPct,
        multScalePct: 100,
        cashDiv: Math.round(cashDivBase * 10) / 10,
      },
      current: {
        roePct: Math.round(impliedRoePct * 10) / 10,
        payoutPct,
        multScalePct: 100,
        cashDiv: Math.round(cashDivBase * 10) / 10,
      },
    };
  } else {
    const growthPct = Math.round(Number(d.revenue_growth_rate || 0) * 1000) / 10;
    const rawMargin = Number(d.avg_net_margin || 0);
    const marginPct =
      rawMargin > 0
        ? Math.round(rawMargin * 1000) / 10
        : d.est_annual_revenue > 0 && d.est_annual_net_income > 0
        ? Math.round((d.est_annual_net_income / d.est_annual_revenue) * 1000) / 10
        : 12;
    scenarioState = {
      mode: 'PE',
      stockId: d.stock_id,
      priceCurrent: priceNow,
      epsCyBase,
      estAnnualRevenue: Number(d.est_annual_revenue || 0),
      sharesOutstanding: Number(d.shares_outstanding || 0),
      peLowRef: Number(con.pe_low_ref || 10),
      peHighRef: Number(con.pe_high_ref || 16),
      base: {
        growthPct,
        marginPct,
        multScalePct: 100,
        cashDiv: Math.round(cashDivBase * 10) / 10,
      },
      current: {
        growthPct,
        marginPct,
        multScalePct: 100,
        cashDiv: Math.round(cashDivBase * 10) / 10,
      },
    };
  }

  const modeLabel = document.getElementById('scenario-mode-label');
  if (modeLabel) {
    modeLabel.textContent = `${d.stock_id} · ${isPbMode ? 'P/B' : 'P/E'}`;
  }
  const verifyBox = document.getElementById('scenario-server-verify');
  if (verifyBox) {
    verifyBox.textContent = '';
    verifyBox.classList.add('hidden');
  }

  renderScenarioControls();
  updateScenarioSimulation();
}

function renderScenarioControls() {
  const area = document.getElementById('scenario-controls-area');
  if (!area || !scenarioState) return;
  const c = scenarioState.current;
  const maxDiv = scenarioState.mode === 'PB'
    ? Math.max(8, Math.ceil((scenarioState.base.cashDiv || 2) * 2.5))
    : Math.max(20, Math.ceil((scenarioState.base.cashDiv || 5) * 2.5));

  if (scenarioState.mode === 'PB') {
    area.innerHTML = `
      <div class="scenario-slider-row">
        <div class="scenario-slider-head">
          <span>永續 ROE 假設</span>
          <span class="scenario-slider-val" id="scen-val-p1">${c.roePct.toFixed(1)}%</span>
        </div>
        <input id="scen-input-p1" class="scenario-range" type="range" min="-5" max="35" step="0.1" value="${c.roePct}"
          oninput="onScenarioSliderChange('roePct', this.value)" />
      </div>
      <div class="scenario-slider-row">
        <div class="scenario-slider-head">
          <span>盈餘現金配發率 (Payout)</span>
          <span class="scenario-slider-val" id="scen-val-p2">${c.payoutPct.toFixed(0)}%</span>
        </div>
        <input id="scen-input-p2" class="scenario-range" type="range" min="0" max="95" step="5" value="${c.payoutPct}"
          oninput="onScenarioSliderChange('payoutPct', this.value)" />
      </div>
      <div class="scenario-slider-row">
        <div class="scenario-slider-head">
          <span>P/B 倍數情境調整 (${(c.multScalePct / 100).toFixed(2)}x)</span>
          <span class="scenario-slider-val" id="scen-val-p3">${c.multScalePct}%</span>
        </div>
        <input id="scen-input-p3" class="scenario-range" type="range" min="65" max="145" step="5" value="${c.multScalePct}"
          oninput="onScenarioSliderChange('multScalePct', this.value)" />
      </div>
      <div class="scenario-slider-row">
        <div class="scenario-slider-head">
          <span>預估每股現金股利</span>
          <span class="scenario-slider-val" id="scen-val-p4">$${c.cashDiv.toFixed(1)}</span>
        </div>
        <input id="scen-input-p4" class="scenario-range" type="range" min="0" max="${maxDiv}" step="0.1" value="${c.cashDiv}"
          oninput="onScenarioSliderChange('cashDiv', this.value)" />
      </div>
    `;
  } else {
    area.innerHTML = `
      <div class="scenario-slider-row">
        <div class="scenario-slider-head">
          <span>明年營收成長率假設 (g)</span>
          <span class="scenario-slider-val" id="scen-val-p1">${c.growthPct >= 0 ? '+' : ''}${c.growthPct.toFixed(1)}%</span>
        </div>
        <input id="scen-input-p1" class="scenario-range" type="range" min="-30" max="75" step="0.5" value="${c.growthPct}"
          oninput="onScenarioSliderChange('growthPct', this.value)" />
      </div>
      <div class="scenario-slider-row">
        <div class="scenario-slider-head">
          <span>預估稅後淨利率</span>
          <span class="scenario-slider-val" id="scen-val-p2">${c.marginPct.toFixed(1)}%</span>
        </div>
        <input id="scen-input-p2" class="scenario-range" type="range" min="1" max="65" step="0.5" value="${c.marginPct}"
          oninput="onScenarioSliderChange('marginPct', this.value)" />
      </div>
      <div class="scenario-slider-row">
        <div class="scenario-slider-head">
          <span>PE 倍數情境調整 (${(c.multScalePct / 100).toFixed(2)}x)</span>
          <span class="scenario-slider-val" id="scen-val-p3">${c.multScalePct}%</span>
        </div>
        <input id="scen-input-p3" class="scenario-range" type="range" min="65" max="145" step="5" value="${c.multScalePct}"
          oninput="onScenarioSliderChange('multScalePct', this.value)" />
      </div>
      <div class="scenario-slider-row">
        <div class="scenario-slider-head">
          <span>預估每股現金股利</span>
          <span class="scenario-slider-val" id="scen-val-p4">$${c.cashDiv.toFixed(1)}</span>
        </div>
        <input id="scen-input-p4" class="scenario-range" type="range" min="0" max="${maxDiv}" step="0.5" value="${c.cashDiv}"
          oninput="onScenarioSliderChange('cashDiv', this.value)" />
      </div>
    `;
  }
}

function onScenarioSliderChange(key, val) {
  if (!scenarioState) return;
  scenarioState.current[key] = Number(val);
  updateScenarioSimulation();
}

function resetScenarioInputs() {
  if (!scenarioState) return;
  scenarioState.current = { ...scenarioState.base };
  renderScenarioControls();
  updateScenarioSimulation();
  const verifyBox = document.getElementById('scenario-server-verify');
  if (verifyBox) {
    verifyBox.textContent = '已重設為基準模型參數';
    verifyBox.classList.remove('hidden');
  }
}

function calcScenarioOutcome(state, overrideP1 = null, overrideP2 = null) {
  const c = state.current;
  const multScale = (state.mode === 'PB' && overrideP2 !== null ? overrideP2 : c.multScalePct) / 100;
  const cashDiv = c.cashDiv;
  const refPrice = Math.max(0.1, state.priceCurrent - cashDiv);

  let nextCoreVal = 0;
  let priceLower = 0;
  let priceUpper = 0;

  if (state.mode === 'PB') {
    const roe = (overrideP1 !== null ? overrideP1 : c.roePct) / 100;
    const payout = c.payoutPct / 100;
    const gBvps = Math.max(-0.15, Math.min(0.35, roe * Math.max(0.05, 1 - payout)));
    nextCoreVal = state.navCurrent * (1 + gBvps);
    priceLower = Math.max(0, nextCoreVal * state.pbLowRef * multScale);
    priceUpper = Math.max(priceLower, nextCoreVal * state.pbHighRef * multScale);
  } else {
    const growth = (overrideP1 !== null ? overrideP1 : c.growthPct) / 100;
    const marginPct = overrideP2 !== null ? overrideP2 : c.marginPct;
    const baseMargin = Math.max(0.5, state.base.marginPct);
    const epsCyAdj = state.epsCyBase * (marginPct / baseMargin);
    nextCoreVal = Math.max(0.05, epsCyAdj * (1 + growth));
    priceLower = Math.max(0, nextCoreVal * state.peLowRef * multScale);
    priceUpper = Math.max(priceLower, nextCoreVal * state.peHighRef * multScale);
  }

  const upside = priceUpper / refPrice - 1;
  const downside = 1 - priceLower / refPrice;
  let rr = 0;
  if (upside <= 0) {
    rr = 0;
  } else if (downside < 0.02) {
    const effectiveDenom = Math.max(0.02, Math.abs(downside));
    rr = Math.abs(upside / effectiveDenom);
  } else {
    rr = upside / downside;
  }

  return {
    nextCoreVal,
    priceLower,
    priceUpper,
    upside,
    downside,
    riskReward: Math.round(Math.max(0, rr) * 100) / 100,
  };
}

function updateScenarioSimulation() {
  if (!scenarioState) return;
  const c = scenarioState.current;

  const p1El = document.getElementById('scen-val-p1');
  const p2El = document.getElementById('scen-val-p2');
  const p3El = document.getElementById('scen-val-p3');
  const p4El = document.getElementById('scen-val-p4');

  if (scenarioState.mode === 'PB') {
    if (p1El) p1El.textContent = `${c.roePct.toFixed(1)}%`;
    if (p2El) p2El.textContent = `${c.payoutPct.toFixed(0)}%`;
    if (p3El) p3El.textContent = `${c.multScalePct}%`;
    if (p4El) p4El.textContent = `$${c.cashDiv.toFixed(1)}`;
  } else {
    if (p1El) p1El.textContent = `${c.growthPct >= 0 ? '+' : ''}${c.growthPct.toFixed(1)}%`;
    if (p2El) p2El.textContent = `${c.marginPct.toFixed(1)}%`;
    if (p3El) p3El.textContent = `${c.multScalePct}%`;
    if (p4El) p4El.textContent = `$${c.cashDiv.toFixed(1)}`;
  }

  const out = calcScenarioOutcome(scenarioState);
  const kpiMainLabel = document.getElementById('scen-kpi-main-label');
  const kpiMainVal = document.getElementById('scen-kpi-main-val');
  const kpiRange = document.getElementById('scen-kpi-range');
  const kpiRr = document.getElementById('scen-kpi-rr');

  if (kpiMainLabel) {
    kpiMainLabel.textContent = scenarioState.mode === 'PB' ? '試算明年每股淨值' : '試算明年 EPS';
  }
  if (kpiMainVal) kpiMainVal.textContent = `$${out.nextCoreVal.toFixed(2)}`;
  if (kpiRange) kpiRange.textContent = `$${out.priceLower.toFixed(1)} ~ $${out.priceUpper.toFixed(1)}`;
  if (kpiRr) {
    kpiRr.textContent = `${out.riskReward.toFixed(2)}x`;
    kpiRr.style.color =
      out.riskReward >= 2.5 ? 'var(--emerald)' : out.riskReward >= 1.5 ? 'var(--orange-lite)' : 'var(--rose)';
  }

  const matrixEl = document.getElementById('scenario-matrix-container');
  if (!matrixEl) return;

  if (scenarioState.mode === 'PB') {
    const roeSteps = [c.roePct - 2, c.roePct, c.roePct + 2];
    const multSteps = [Math.max(60, c.multScalePct - 15), c.multScalePct, Math.min(160, c.multScalePct + 15)];
    matrixEl.innerHTML = `
      <table class="scenario-matrix-table">
        <thead>
          <tr>
            <th>ROE \\ PB倍數</th>
            ${multSteps.map((m) => `<th>${m}%</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${roeSteps
            .map(
              (rVal, ri) => `
            <tr>
              <th>${rVal.toFixed(1)}%</th>
              ${multSteps
                .map((mVal, ci) => {
                  const cell = calcScenarioOutcome(scenarioState, rVal, mVal);
                  const isBase = ri === 1 && ci === 1;
                  return `<td class="${isBase ? 'scenario-matrix-cell-base' : ''}">
                    <div style="font-weight:700;color:var(--text);">$${cell.priceLower.toFixed(1)}~$${cell.priceUpper.toFixed(1)}</div>
                    <div style="font-size:11px;color:${
                      cell.riskReward >= 2.5
                        ? 'var(--emerald)'
                        : cell.riskReward >= 1.5
                        ? 'var(--orange-lite)'
                        : 'var(--text-soft)'
                    };">RR ${cell.riskReward.toFixed(2)}x</div>
                  </td>`;
                })
                .join('')}
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;
  } else {
    const growthSteps = [c.growthPct - 5, c.growthPct, c.growthPct + 5];
    const marginSteps = [Math.max(1, c.marginPct - 2), c.marginPct, Math.min(80, c.marginPct + 2)];
    matrixEl.innerHTML = `
      <table class="scenario-matrix-table">
        <thead>
          <tr>
            <th>成長率 \\ 淨利率</th>
            ${marginSteps.map((m) => `<th>${m.toFixed(1)}%</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${growthSteps
            .map(
              (gVal, ri) => `
            <tr>
              <th>${gVal >= 0 ? '+' : ''}${gVal.toFixed(1)}%</th>
              ${marginSteps
                .map((mVal, ci) => {
                  const cell = calcScenarioOutcome(scenarioState, gVal, mVal);
                  const isBase = ri === 1 && ci === 1;
                  return `<td class="${isBase ? 'scenario-matrix-cell-base' : ''}">
                    <div style="font-weight:700;color:var(--text);">$${cell.priceLower.toFixed(1)}~$${cell.priceUpper.toFixed(1)}</div>
                    <div style="font-size:11px;color:${
                      cell.riskReward >= 2.5
                        ? 'var(--emerald)'
                        : cell.riskReward >= 1.5
                        ? 'var(--orange-lite)'
                        : 'var(--text-soft)'
                    };">RR ${cell.riskReward.toFixed(2)}x</div>
                  </td>`;
                })
                .join('')}
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;
  }
}

async function applyScenarioToServer() {
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    showAlert('唯讀發布模式無法執行後端複驗（試算結果仍可即時預覽）', 'warning');
    return;
  }
  if (!scenarioState) return;
  const verifyBox = document.getElementById('scenario-server-verify');
  if (verifyBox) {
    verifyBox.classList.remove('hidden');
    verifyBox.textContent = '複驗計算中...';
  }

  const c = scenarioState.current;

  const payload =
    scenarioState.mode === 'PB'
      ? {
          stock_id: scenarioState.stockId,
          cash_div: c.cashDiv,
          roe_override: c.roePct / 100,
          payout_override: c.payoutPct / 100,
          multiplier_scale_override: c.multScalePct / 100,
        }
      : {
          stock_id: scenarioState.stockId,
          cash_div: c.cashDiv,
          growth_rate_override: c.growthPct / 100,
          avg_net_margin_override: c.marginPct / 100,
          multiplier_scale_override: c.multScalePct / 100,
        };

  try {
    const resp = await fetch(`${API}/valuation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await resp.json();
    if (!resp.ok || json.error || !json.data) {
      throw new Error(json.error || `HTTP ${resp.status}`);
    }
    const vd = json.data;
    if (vd.status === '跳過' || vd.status === '錯誤') {
      if (verifyBox) verifyBox.textContent = `無法複驗：${vd.reason}`;
      return;
    }
    const winScenario = vd.winning_scenario === 'static_pe' ? 'static_pe' : 'conservative';
    const winRange =
      (winScenario === 'static_pe' ? vd.price_range_static_pe : vd.price_range_conservative) ||
      vd.price_range_conservative ||
      {};
    const winRangeLabel = winScenario === 'static_pe' ? '近一年基準區間' : '保守均值區間';
    const cls = vd.classification || {};
    if (verifyBox) {
      verifyBox.innerHTML = `後端複驗：${winRangeLabel} <strong>$${Number(winRange.price_lower || 0).toFixed(1)} ~ $${Number(
        winRange.price_upper || 0
      ).toFixed(1)}</strong> · 盈虧比 <strong>${Number(vd.best_risk_reward || 0).toFixed(2)}x</strong> · ${
        escapeHtml(cls.label || '—')
      }`;
    }
  } catch (err) {
    if (verifyBox) verifyBox.textContent = `複驗失敗：${err.message}`;
  }
}

/* ─── 歷史趨勢圖表繪製 (支援 Chart.js 與 Native Canvas) ─── */
function renderTrendCharts(d) {
  if (typeof Chart !== 'undefined') {
    try {
      renderWithChartJS(d);
      return;
    } catch (e) {
      console.warn('Chart.js 繪製失敗，自動切換至 Native Canvas 繪圖引擎', e);
    }
  }
  drawCanvasPERiver(d);
  drawCanvasMonthlyRev(d);
  drawCanvasEPSTrend(d);
  drawCanvasIndustryCompare(d);
}

function formatYearMonthLabel(r) {
  if (!r) return '—';
  const yr = r.year ? String(r.year) : String(r.data_ym || '').slice(0, 4);
  const mo = r.month ? String(r.month).padStart(2, '0') : String(r.data_ym || '').slice(-2).padStart(2, '0');
  if (yr.length >= 4 && mo.length === 2) {
    return `${yr.slice(-2)}/${mo}`;
  }
  return r.data_ym ? String(r.data_ym) : `${mo}月`;
}

function formatDistMetricVal(val, metricKey, unit) {
  if (val == null || isNaN(val)) return '—';
  const num = Number(val);
  if (metricKey === 'market_cap') {
    if (Math.abs(num) >= 10000) return `${(num / 10000).toFixed(2)}兆`;
    return `${Math.round(num).toLocaleString()}億`;
  }
  if (metricKey === 'rd_ratio' || metricKey === 'dol' || metricKey === 'dfl' || metricKey === 'dtl') {
    return `${num.toFixed(2)}${unit || ''}`;
  }
  const abs = Math.abs(num);
  const formatted = abs >= 100 ? num.toFixed(0) : num.toFixed(1);
  return `${formatted}${unit || ''}`;
}

/**
 * Chart.js 垂直標記插件工廠（供同業關鍵指標分布與 Checklist #1 市值分布共用）
 * 支援繪製：產業平均、產業中位數、本企業位置、以及門檻線（如 200億 / 50%），並自動錯層防碰撞標籤。
 */
function createDistMarkersPlugin(markers) {
  return {
    id: 'distMarkersPlugin',
    afterDatasetsDraw(chart) {
      if (!markers || !markers.length) return;
      const xScale = chart.scales && chart.scales.x;
      const area = chart.chartArea;
      if (!xScale || !area) return;

      const ctx = chart.ctx;
      const drawable = [];
      for (const m of markers) {
        if (m == null || m.binIndex == null || isNaN(m.binIndex)) continue;
        let px = xScale.getPixelForValue(m.binIndex);
        if (!Number.isFinite(px)) continue;
        px = Math.max(area.left + 4, Math.min(area.right - 4, px));
        drawable.push({ ...m, px });
      }
      if (!drawable.length) return;

      drawable.sort((a, b) => a.px - b.px);

      // 錯開彼此過近的標籤 Y 層級
      const rowRightEdges = [-Infinity, -Infinity, -Infinity];
      ctx.save();
      ctx.font = "700 10px 'JetBrains Mono', 'Noto Sans TC', monospace";

      for (const m of drawable) {
        // 畫垂直基準線
        ctx.save();
        ctx.beginPath();
        ctx.strokeStyle = m.color || '#f4f4f5';
        ctx.lineWidth = m.lineWidth || 1.6;
        if (m.dash && m.dash.length) ctx.setLineDash(m.dash);
        ctx.moveTo(m.px, area.top);
        ctx.lineTo(m.px, area.bottom);
        ctx.stroke();

        // 若為目標企業位置，補畫醒目頂端圓點
        if (m.isPin) {
          ctx.setLineDash([]);
          ctx.fillStyle = m.color || '#f97316';
          ctx.beginPath();
          ctx.arc(m.px, area.top + 4, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#09090b';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.restore();

        if (!m.label) continue;
        const tw = ctx.measureText(m.label).width;
        const boxW = tw + 8;
        const boxH = 15;
        let labelX = m.px - boxW / 2;
        labelX = Math.max(area.left + 1, Math.min(area.right - boxW - 1, labelX));

        let rowIdx = 0;
        for (let r = 0; r < rowRightEdges.length; r++) {
          if (labelX >= rowRightEdges[r] + 4) {
            rowIdx = r;
            break;
          }
          if (r === rowRightEdges.length - 1) rowIdx = r;
        }
        rowRightEdges[rowIdx] = Math.max(rowRightEdges[rowIdx], labelX + boxW);

        const labelY = Math.max(1, area.top - 16 - rowIdx * 16);

        ctx.save();
        ctx.fillStyle = 'rgba(9, 9, 11, 0.92)';
        ctx.strokeStyle = m.color || '#f4f4f5';
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(labelX, labelY, boxW, boxH, 3);
        } else {
          ctx.rect(labelX, labelY, boxW, boxH);
        }
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = m.color || '#f4f4f5';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(m.label, labelX + boxW / 2, labelY + boxH / 2 + 0.5);
        ctx.restore();
      }
      ctx.restore();
    },
  };
}
window.createDistMarkersPlugin = createDistMarkersPlugin;

/**
 * 計算門檻值對應直方圖 X 軸繪圖區的精確像素位置（平滑鉗位至 [area.left, area.right]）
 */
function resolveThresholdPixelX(area, bins, thresholdValue) {
  if (!area || !Array.isArray(bins) || !bins.length || thresholdValue == null || isNaN(thresholdValue)) {
    return null;
  }
  const val = Number(thresholdValue);
  const n = bins.length;
  const width = area.right - area.left;
  if (width <= 0) return area.left;

  const first = bins[0];
  const last = bins[n - 1];
  if (!first.is_open_low && val <= first.range_min) return area.left;
  if (!last.is_open_high && val >= last.range_max) return area.right;

  for (let i = 0; i < n; i++) {
    const b = bins[i];
    const isLast = i === n - 1;
    const hitOpenLow = b.is_open_low && val < b.range_max;
    const hitOpenHigh = b.is_open_high && val >= b.range_min;
    const hitNormal = isLast
      ? val >= b.range_min && val <= b.range_max
      : val >= b.range_min && val < b.range_max;
    if (hitOpenLow || hitOpenHigh || hitNormal) {
      let frac = 0.5;
      if (b.is_log && b.range_min > 0 && b.range_max > b.range_min && val > 0) {
        frac = Math.max(0, Math.min(1, Math.log(val / b.range_min) / Math.log(b.range_max / b.range_min)));
      } else if (b.range_max > b.range_min) {
        frac = Math.max(0, Math.min(1, (val - b.range_min) / (b.range_max - b.range_min)));
      }
      return area.left + ((i + frac) / n) * width;
    }
  }
  return val < first.range_min ? area.left : area.right;
}

/**
 * Chart.js X 軸無文字雙層紅綠門檻區塊插件（供含檢定門檻之同業分布圖與檢核 #1 共用）
 * - beforeDatasetsDraw：於繪圖區填入極淡安全綠 / 危險紅背景底色
 * - afterDatasetsDraw ：於繪圖區正底緣堆疊 8px 無文字飽和紅綠安全 / 危險色帶
 */
function createThresholdXZonePlugin(opts) {
  const { bins, thresholdValue, higherIsBetter = true, ribbonHeight = 8 } = opts || {};
  return {
    id: 'thresholdXZonePlugin',
    beforeDatasetsDraw(chart) {
      const area = chart.chartArea;
      if (!area) return;
      const xSplit = resolveThresholdPixelX(area, bins, thresholdValue);
      if (xSplit == null) return;

      const ctx = chart.ctx;
      const safeBg = 'rgba(34, 197, 94, 0.08)';
      const dangerBg = 'rgba(239, 68, 68, 0.08)';
      const leftColor = higherIsBetter ? dangerBg : safeBg;
      const rightColor = higherIsBetter ? safeBg : dangerBg;
      const h = area.bottom - area.top;

      ctx.save();
      if (xSplit > area.left) {
        ctx.fillStyle = leftColor;
        ctx.fillRect(area.left, area.top, xSplit - area.left, h);
      }
      if (xSplit < area.right) {
        ctx.fillStyle = rightColor;
        ctx.fillRect(xSplit, area.top, area.right - xSplit, h);
      }
      if (xSplit > area.left + 1 && xSplit < area.right - 1) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(xSplit, area.top);
        ctx.lineTo(xSplit, area.bottom);
        ctx.stroke();
      }
      ctx.restore();
    },
    afterDatasetsDraw(chart) {
      const area = chart.chartArea;
      if (!area) return;
      const xSplit = resolveThresholdPixelX(area, bins, thresholdValue);
      if (xSplit == null) return;

      const ctx = chart.ctx;
      const safeBand = 'rgba(34, 197, 94, 0.85)';
      const dangerBand = 'rgba(239, 68, 68, 0.85)';
      const leftColor = higherIsBetter ? dangerBand : safeBand;
      const rightColor = higherIsBetter ? safeBand : dangerBand;
      const yTop = area.bottom;

      ctx.save();
      if (xSplit > area.left) {
        ctx.fillStyle = leftColor;
        ctx.fillRect(area.left, yTop, xSplit - area.left, ribbonHeight);
      }
      if (xSplit < area.right) {
        ctx.fillStyle = rightColor;
        ctx.fillRect(xSplit, yTop, area.right - xSplit, ribbonHeight);
      }
      if (xSplit > area.left + 1 && xSplit < area.right - 1) {
        ctx.fillStyle = 'rgba(9, 9, 11, 0.85)';
        ctx.fillRect(xSplit - 0.5, yTop, 1, ribbonHeight);
      }
      ctx.restore();
    },
  };
}
window.createThresholdXZonePlugin = createThresholdXZonePlugin;

/**
 * Chart.js Y 軸無文字雙層紅綠門檻區塊插件（供具檢定門檻之多季檢核圖 #2, #3, #4, #6 共用）
 * - beforeDatasetsDraw：依 Y 軸門檻像素切分極淡安全綠 / 危險紅背景底色
 * - afterDatasetsDraw ：於繪圖區正底緣堆疊 8px 逐季紅綠狀態色帶
 */
function createThresholdYZonePlugin(opts) {
  const {
    thresholdValue = 0,
    higherIsBetter = true,
    yAxisID = 'y',
    statuses = [],
    ribbonHeight = 8,
  } = opts || {};
  return {
    id: 'thresholdYZonePlugin',
    beforeDatasetsDraw(chart) {
      const area = chart.chartArea;
      const yScale = (chart.scales && (chart.scales[yAxisID] || chart.scales.y)) || null;
      if (!area || !yScale) return;

      const rawY = yScale.getPixelForValue(thresholdValue);
      if (!Number.isFinite(rawY)) return;
      const ySplit = Math.max(area.top, Math.min(area.bottom, rawY));

      const ctx = chart.ctx;
      const safeBg = 'rgba(34, 197, 94, 0.08)';
      const dangerBg = 'rgba(239, 68, 68, 0.08)';
      const upperColor = higherIsBetter ? safeBg : dangerBg;
      const lowerColor = higherIsBetter ? dangerBg : safeBg;
      const w = area.right - area.left;

      ctx.save();
      if (ySplit > area.top) {
        ctx.fillStyle = upperColor;
        ctx.fillRect(area.left, area.top, w, ySplit - area.top);
      }
      if (ySplit < area.bottom) {
        ctx.fillStyle = lowerColor;
        ctx.fillRect(area.left, ySplit, w, area.bottom - ySplit);
      }
      if (ySplit > area.top + 1 && ySplit < area.bottom - 1) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(area.left, ySplit);
        ctx.lineTo(area.right, ySplit);
        ctx.stroke();
      }
      ctx.restore();
    },
    afterDatasetsDraw(chart) {
      const area = chart.chartArea;
      const labels = chart.data?.labels || [];
      const count = Math.max(labels.length, statuses.length);
      if (!area || !count) return;

      const ctx = chart.ctx;
      const yTop = area.bottom;
      const slotW = (area.right - area.left) / count;
      const safeBand = 'rgba(34, 197, 94, 0.85)';
      const dangerBand = 'rgba(239, 68, 68, 0.85)';
      const neutralBand = 'rgba(148, 163, 184, 0.25)';

      ctx.save();
      for (let i = 0; i < count; i++) {
        const st = statuses[i];
        ctx.fillStyle = st === true ? safeBand : st === false ? dangerBand : neutralBand;
        const x = area.left + i * slotW;
        ctx.fillRect(x, yTop, slotW, ribbonHeight);
        if (i > 0) {
          ctx.fillStyle = 'rgba(9, 9, 11, 0.72)';
          ctx.fillRect(x - 0.5, yTop, 1, ribbonHeight);
        }
      }
      ctx.restore();
    },
  };
}
window.createThresholdYZonePlugin = createThresholdYZonePlugin;

function switchIndustryDistMetric(metricKey) {
  activeDistMetric = metricKey || 'net_margin';
  document.querySelectorAll('#dist-metric-tabs .dist-tab').forEach((btn) => {
    if (btn.dataset.metric === activeDistMetric) btn.classList.add('active');
    else btn.classList.remove('active');
  });
  if (currentValuationData) {
    if (typeof Chart !== 'undefined') {
      renderIndustryDistributionChart(currentValuationData, activeDistMetric);
    } else {
      drawCanvasIndustryCompare(currentValuationData);
    }
  }
}
window.switchIndustryDistMetric = switchIndustryDistMetric;

function renderIndustryDistributionChart(d, metricKey) {
  const key = metricKey || activeDistMetric || 'net_margin';
  const ind = d.financial_evaluation?.industry_comparison || {};
  const dists = ind.distributions || {};
  const dist = dists[key];

  document.querySelectorAll('#dist-metric-tabs .dist-tab').forEach((btn) => {
    if (btn.dataset.metric === key) btn.classList.add('active');
    else btn.classList.remove('active');
  });

  const titleEl = document.getElementById('chart-dist-title');
  const compEl = document.getElementById('dist-stat-company');
  const meanEl = document.getElementById('dist-stat-mean');
  const medEl = document.getElementById('dist-stat-median');
  const rankEl = document.getElementById('dist-stat-rank');

  if (!dist || !dist.bins || !dist.bins.length) {
    if (titleEl) titleEl.textContent = `${ind.industry_name || '同業'} · 指標分布`;
    if (compEl) compEl.textContent = '—';
    if (meanEl) meanEl.textContent = '—';
    if (medEl) medEl.textContent = '—';
    if (rankEl) rankEl.textContent = '—';
    return;
  }

  const indName = ind.industry_name || '同產業';
  if (titleEl) titleEl.textContent = `${indName} · ${dist.label}分布`;

  if (compEl) {
    compEl.textContent =
      dist.company_value != null
        ? `${d.stock_id || '本企業'} ${formatDistMetricVal(dist.company_value, key, dist.unit)}`
        : '—';
    compEl.style.color = '#fb923c';
  }
  if (meanEl) meanEl.textContent = formatDistMetricVal(dist.mean, key, dist.unit);
  if (medEl) medEl.textContent = formatDistMetricVal(dist.median, key, dist.unit);
  if (rankEl) {
    rankEl.textContent =
      dist.company_rank != null
        ? `${dist.company_rank}/${dist.sample_count}名 · PR${dist.company_percentile}`
        : `${dist.sample_count} 檔`;
  }

  if (chartIndCompare) {
    try {
      chartIndCompare.destroy();
    } catch (e) {}
  }

  const canvas = document.getElementById('chart-industry-compare');
  if (!canvas) return;
  const ctxInd = canvas.getContext('2d');

  const bins = dist.bins;
  const labels = bins.map((b) => b.label);
  const counts = bins.map((b) => b.count);
  const hasThresholdZone = dist.threshold_value != null && !isNaN(Number(dist.threshold_value));
  const bgColors = bins.map((b) =>
    b.has_company ? 'rgba(249, 115, 22, 0.90)' : 'rgba(148, 163, 184, 0.28)'
  );
  const borderColors = bins.map((b) =>
    b.has_company ? '#fb923c' : 'rgba(148, 163, 184, 0.50)'
  );

  const markers = [];
  if (dist.mean_bin_index != null) {
    markers.push({
      binIndex: dist.mean_bin_index,
      label: `均 ${formatDistMetricVal(dist.mean, key, dist.unit)}`,
      color: '#38bdf8',
      dash: [4, 3],
      lineWidth: 1.6,
    });
  }
  if (dist.median_bin_index != null) {
    markers.push({
      binIndex: dist.median_bin_index,
      label: `中位 ${formatDistMetricVal(dist.median, key, dist.unit)}`,
      color: '#c084fc',
      dash: [2, 2],
      lineWidth: 1.6,
    });
  }
  if (dist.company_marker_index != null && dist.company_value != null) {
    markers.push({
      binIndex: dist.company_marker_index,
      label: `${d.stock_id || '本企業'} ${formatDistMetricVal(dist.company_value, key, dist.unit)}`,
      color: '#fb923c',
      dash: [],
      lineWidth: 2,
      isPin: true,
    });
  }

  const plugins = [createDistMarkersPlugin(markers)];
  if (hasThresholdZone) {
    plugins.unshift(
      createThresholdXZonePlugin({
        bins,
        thresholdValue: Number(dist.threshold_value),
        higherIsBetter: dist.higher_is_better !== false,
        ribbonHeight: 8,
      })
    );
  }

  chartIndCompare = new Chart(ctxInd, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: `${indName} 家數分布`,
          data: counts,
          backgroundColor: bgColors,
          borderColor: borderColors,
          borderWidth: 1.5,
          borderRadius: 5,
        },
      ],
    },
    plugins,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 38, right: 8, left: 4, bottom: 0 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex ?? 0;
              const b = bins[idx];
              return `${dist.label}區間：${b?.label || ''} ${dist.unit}${b?.has_company ? ' ★ 含本企業' : ''}`;
            },
            label: (ctx) => {
              const b = bins[ctx.dataIndex];
              if (!b) return '';
              const lines = [`家數：${b.count} 檔 (佔 ${b.pct}%)`];
              if (b.peers_sample && b.peers_sample.length) {
                const topStr = b.peers_sample
                  .slice(0, 4)
                  .map((p) => `${p.stock_id}${p.name ? p.name.slice(0, 4) : ''} ${formatDistMetricVal(p.value, key, dist.unit)}`)
                  .join('、');
                lines.push(`代表：${topStr}`);
              }
              return lines;
            },
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: { color: 'rgba(255,255,255,0.05)' },
          title: { display: true, text: '同業家數', color: '#a1a1aa', font: { size: 11 } },
          ticks: {
            color: '#a1a1aa',
            precision: 0,
            callback: (v) => (Number.isInteger(v) ? `${v} 家` : ''),
          },
        },
        x: {
          grid: { display: false },
          ticks: {
            color: '#a1a1aa',
            font: { size: 10 },
            maxRotation: 25,
            minRotation: 0,
            padding: hasThresholdZone ? 12 : 4,
          },
        },
      },
    },
  });
}

function resolveRiverForecastBand(d) {
  if (!d) return null;
  const isPbMode = d.valuation_mode === 'PB';
  const preferredKey = d.winning_scenario === 'static_pe' ? 'static_pe' : 'conservative';
  const fallbackKey = preferredKey === 'static_pe' ? 'conservative' : 'static_pe';

  const readRange = (key) => {
    const raw = key === 'static_pe' ? d.price_range_static_pe : d.price_range_conservative;
    if (!raw || typeof raw !== 'object') return null;
    const upper = Number(raw.price_upper);
    const lower = Number(raw.price_lower);
    if (!Number.isFinite(upper) || upper <= 0) return null;
    if (!Number.isFinite(lower) || lower < 0) return null;
    if (upper < lower) return null;
    return { key, lower, upper };
  };

  const chosen = readRange(preferredKey) || readRange(fallbackKey);
  if (!chosen) return null;

  const cur = Number(d.price_current);
  const hasCur = Number.isFinite(cur) && cur > 0;
  const scenarioLabel = isPbMode
    ? chosen.key === 'static_pe'
      ? '近一年 P/B'
      : '保守均值 P/B'
    : chosen.key === 'static_pe'
    ? '近一年基準'
    : '保守均值';

  return {
    scenarioKey: chosen.key,
    scenarioLabel,
    lower: chosen.lower,
    upper: chosen.upper,
    isSinglePoint: Math.abs(chosen.upper - chosen.lower) < 0.05,
    upsidePct: hasCur ? ((chosen.upper - cur) / cur) * 100 : null,
    downsidePct: hasCur ? ((chosen.lower - cur) / cur) * 100 : null,
  };
}

function createRiverForecastPlugin(opts) {
  const { forecast, forecastIdx, useAdjusted, numFmt } = opts || {};
  return {
    id: 'riverForecastBandPlugin',
    beforeDatasetsDraw(chart) {
      if (!forecast || !Number.isInteger(forecastIdx) || forecastIdx < 1) return;
      const { ctx, chartArea, scales } = chart;
      const xScale = scales?.x;
      if (!ctx || !chartArea || !xScale) return;

      const lastHistX = xScale.getPixelForValue(forecastIdx - 1);
      const forecastX = xScale.getPixelForValue(forecastIdx);
      if (!Number.isFinite(lastHistX) || !Number.isFinite(forecastX)) return;
      const dividerX = (lastHistX + forecastX) / 2;

      ctx.save();
      ctx.fillStyle = 'rgba(249, 115, 22, 0.06)';
      ctx.fillRect(dividerX, chartArea.top, Math.max(0, chartArea.right - dividerX), chartArea.bottom - chartArea.top);

      ctx.strokeStyle = 'rgba(251, 146, 60, 0.42)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(dividerX, chartArea.top);
      ctx.lineTo(dividerX, chartArea.bottom);
      ctx.stroke();
      ctx.setLineDash([]);

      const centerX = dividerX + Math.max(0, chartArea.right - dividerX) / 2;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = '600 10px "Plus Jakarta Sans", "Noto Sans TC", sans-serif';
      ctx.fillStyle = 'rgba(251, 146, 60, 0.88)';
      ctx.fillText('模型預估', Math.min(chartArea.right - 22, Math.max(dividerX + 22, centerX)), chartArea.top + 5);
      if (useAdjusted) {
        ctx.font = '500 9px "Plus Jakarta Sans", "Noto Sans TC", sans-serif';
        ctx.fillStyle = 'rgba(253, 186, 116, 0.72)';
        ctx.fillText('未還原基準', Math.min(chartArea.right - 24, Math.max(dividerX + 24, centerX)), chartArea.top + 18);
      }
      ctx.restore();
    },
    afterDatasetsDraw(chart) {
      if (!forecast || !Number.isInteger(forecastIdx) || forecastIdx < 1) return;
      const { ctx, chartArea, scales } = chart;
      const xScale = scales?.x;
      const yScale = scales?.y;
      if (!ctx || !chartArea || !xScale || !yScale) return;

      const forecastX = xScale.getPixelForValue(forecastIdx);
      if (!Number.isFinite(forecastX)) return;

      const endpoints = [];
      let upperY = null;
      let lowerY = null;

      chart.data.datasets.forEach((ds, idx) => {
        const role = ds._forecastRole;
        if (!role || !chart.isDatasetVisible(idx)) return;
        const val = ds.data[forecastIdx];
        if (val == null || !Number.isFinite(Number(val))) return;
        const y = yScale.getPixelForValue(Number(val));
        if (!Number.isFinite(y)) return;
        const color = role === 'lower' ? '#fbbf24' : '#fb923c';
        if (role === 'upper') upperY = y;
        if (role === 'lower') lowerY = y;
        endpoints.push({
          role,
          val: Number(val),
          y,
          drawY: y,
          text: `$${numFmt(Number(val), 1)}`,
          color,
        });
      });

      if (!endpoints.length) return;

      ctx.save();
      if (upperY !== null && lowerY !== null && Math.abs(lowerY - upperY) > 1) {
        ctx.strokeStyle = 'rgba(251, 146, 60, 0.58)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(forecastX, upperY);
        ctx.lineTo(forecastX, lowerY);
        ctx.stroke();
      }

      endpoints.sort((a, b) => a.y - b.y);
      const minGap = 13;
      const topLimit = chartArea.top + 8;
      const bottomLimit = chartArea.bottom - 8;

      for (let i = 0; i < endpoints.length; i++) {
        if (endpoints[i].drawY < topLimit) endpoints[i].drawY = topLimit;
        if (i > 0 && endpoints[i].drawY - endpoints[i - 1].drawY < minGap) {
          endpoints[i].drawY = endpoints[i - 1].drawY + minGap;
        }
      }
      for (let i = endpoints.length - 1; i >= 0; i--) {
        if (endpoints[i].drawY > bottomLimit) endpoints[i].drawY = bottomLimit;
        if (i < endpoints.length - 1 && endpoints[i + 1].drawY - endpoints[i].drawY < minGap) {
          endpoints[i].drawY = endpoints[i + 1].drawY - minGap;
        }
      }

      ctx.font = '600 10.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      endpoints.forEach((ep) => {
        ctx.fillStyle = ep.color;
        ctx.fillText(ep.text, forecastX + 8, ep.drawY);
      });
      ctx.restore();
    },
  };
}

function renderRiverChart(d, mode = activeRiverPriceMode) {
  const numFmt = (v, dp = 1) =>
    v == null || isNaN(v)
      ? '—'
      : Number(v).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });
  const fmtSignedPct = (v) => (v == null || !Number.isFinite(v) ? '' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`);

  const isPbMode = d.valuation_mode === 'PB';
  const hr = resolveHistoricalRangeSummary(d);
  const isRangeMode = mode === 'range' && hr?.annual_series?.length > 0;
  const peTable = isRangeMode
    ? hr.annual_series
    : (isPbMode && d.pb_table ? d.pb_table : d.pe_table) || [];
  const years = peTable.map((r) => String(r.year));
  const priceHighs = peTable.map((r) => r.price_high || 0);
  const priceLows = peTable.map((r) => r.price_low || 0);
  const currentPrice = Number(d.price_current) || 0;
  const closePrices = peTable.map((r) => {
    if (r.avg_close != null && Number(r.avg_close) > 0) return Number(r.avg_close);
    if (r.price_high && r.price_low) return (Number(r.price_high) + Number(r.price_low)) / 2;
    return currentPrice;
  });
  const hasAdj = peTable.some((r) => Number(r.adj_avg_close) > 0 || Number(r.adj_close_end) > 0);
  const useAdjusted = !isRangeMode && mode === 'adjusted' && hasAdj;

  updateRiverChartTitle(d, isRangeMode ? 'range' : useAdjusted ? 'adjusted' : 'unadjusted');

  const forecast = resolveRiverForecastBand(d);
  const baseYears = years.length ? years : [forecast ? '目前' : '年度'];
  const labelAxis = forecast ? [...baseYears, '預估'] : baseYears;
  const forecastIdx = forecast ? labelAxis.length - 1 : -1;
  const padTail = (arr) => (forecast ? [...arr, null] : arr);

  const adjAvgPrices = peTable.map((r) => (r.adj_avg_close != null && Number(r.adj_avg_close) > 0 ? Number(r.adj_avg_close) : null));

  const highLabel = isRangeMode
    ? '年度最高價'
    : isPbMode ? '昂貴 P/B 通道' : '昂貴本益比通道';
  const lowLabel = isRangeMode
    ? '年度最低價'
    : isPbMode ? '便宜 P/B 通道' : '便宜本益比通道';

  // Keep upper and lower bounds adjacent (index 0 & 1) so fill: '-1' shades the exact [low, high] corridor
  const datasets = [
    {
      label: highLabel,
      data: padTail(priceHighs.length ? priceHighs : [currentPrice > 0 ? currentPrice * 1.1 : 0]),
      borderColor: useAdjusted ? 'rgba(239,68,68,0.58)' : '#ef4444',
      backgroundColor: 'rgba(239,68,68,0.1)',
      borderWidth: useAdjusted ? 1.5 : 2,
      pointRadius: isRangeMode ? 3 : 2,
      pointHoverRadius: 5,
      fill: false,
      tension: 0.25,
    },
    {
      label: lowLabel,
      data: padTail(priceLows.length ? priceLows : [currentPrice > 0 ? currentPrice * 0.8 : 0]),
      borderColor: useAdjusted ? 'rgba(192,132,252,0.58)' : '#c084fc',
      backgroundColor: isRangeMode ? 'rgba(56,189,248,0.12)' : 'rgba(192,132,252,0.11)',
      borderWidth: useAdjusted ? 1.5 : 2,
      pointRadius: isRangeMode ? 3 : 2,
      pointHoverRadius: 5,
      fill: '-1',
      tension: 0.25,
    },
  ];

  if (useAdjusted) {
    datasets.push({
      label: '還原權息均價',
      data: padTail(adjAvgPrices),
      borderColor: '#34d399',
      backgroundColor: 'rgba(52,211,153,0.15)',
      borderWidth: 2.5,
      pointRadius: 4,
      pointHoverRadius: 6,
      spanGaps: true,
      fill: false,
      tension: 0.25,
    });
  } else {
    datasets.push({
      label: isRangeMode ? '年度收盤均價' : '收盤價走勢',
      data: padTail(closePrices.length ? closePrices : [currentPrice]),
      borderColor: '#38bdf8',
      backgroundColor: 'rgba(56,189,248,0.15)',
      borderWidth: 2.5,
      pointRadius: 4,
      pointHoverRadius: 6,
      fill: false,
      tension: 0.25,
    });
  }

  if (forecast) {
    const lastHistClose = closePrices.length ? closePrices[closePrices.length - 1] : 0;
    const anchorPrice =
      currentPrice > 0
        ? currentPrice
        : lastHistClose > 0
        ? lastHistClose
        : (forecast.upper + forecast.lower) / 2;
    const buildForecastSeries = (targetVal) => {
      const arr = new Array(labelAxis.length).fill(null);
      arr[forecastIdx - 1] = anchorPrice;
      arr[forecastIdx] = targetVal;
      return arr;
    };
    const ptRadii = labelAxis.map((_, i) => (i === forecastIdx ? 4.5 : 0));
    const ptHoverRadii = labelAxis.map((_, i) => (i === forecastIdx ? 6.5 : 0));
    const forecastLegend = useAdjusted ? '預估區間 (未還原)' : '預估區間';

    if (forecast.isSinglePoint) {
      datasets.push({
        label: forecastLegend,
        data: buildForecastSeries(forecast.upper),
        borderColor: '#fb923c',
        backgroundColor: '#fb923c',
        borderDash: [5, 4],
        borderWidth: 2,
        pointRadius: ptRadii,
        pointHoverRadius: ptHoverRadii,
        pointBackgroundColor: '#fb923c',
        pointBorderColor: '#09090b',
        pointBorderWidth: 1.5,
        fill: false,
        spanGaps: false,
        tension: 0,
        _forecastRole: 'single',
        _tooltipLabel: '預估目標',
      });
    } else {
      // Single legend toggle controls both upper & lower forecast datasets together
      datasets.push({
        label: forecastLegend,
        data: buildForecastSeries(forecast.upper),
        borderColor: '#fb923c',
        backgroundColor: 'rgba(249, 115, 22, 0.28)',
        borderDash: [5, 4],
        borderWidth: 2,
        pointRadius: ptRadii,
        pointHoverRadius: ptHoverRadii,
        pointBackgroundColor: '#fb923c',
        pointBorderColor: '#09090b',
        pointBorderWidth: 1.5,
        fill: false,
        spanGaps: false,
        tension: 0,
        _forecastRole: 'upper',
        _tooltipLabel: '預估上緣',
      });
      datasets.push({
        label: '預估下緣',
        data: buildForecastSeries(forecast.lower),
        borderColor: '#f59e0b',
        backgroundColor: 'rgba(249, 115, 22, 0.16)',
        borderDash: [5, 4],
        borderWidth: 2,
        pointRadius: ptRadii,
        pointHoverRadius: ptHoverRadii,
        pointBackgroundColor: '#fbbf24',
        pointBorderColor: '#09090b',
        pointBorderWidth: 1.5,
        fill: '-1',
        spanGaps: false,
        tension: 0,
        _forecastRole: 'lower',
        _tooltipLabel: '預估下緣',
        _hideInLegend: true,
      });
    }
  }

  datasets.push({
    label: '目前收盤價',
    data: labelAxis.map(() => currentPrice),
    borderColor: '#facc15',
    borderDash: [6, 5],
    borderWidth: 2,
    pointRadius: 0,
    fill: false,
    _hideInLegend: true,
  });

  if (chartPERiver) {
    try {
      chartPERiver.destroy();
    } catch (e) {}
  }
  const canvas = document.getElementById('chart-pe-river');
  if (!canvas) return;
  const ctxPE = canvas.getContext('2d');

  const plugins = forecast
    ? [createRiverForecastPlugin({ forecast, forecastIdx, useAdjusted, numFmt })]
    : [];
  const rightPad = forecast
    ? Math.max(58, `$${numFmt(forecast.upper, 1)}`.length * 7.2 + 16)
    : 0;

  chartPERiver = new Chart(ctxPE, {
    type: 'line',
    data: {
      labels: labelAxis,
      datasets,
    },
    plugins,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      layout: forecast ? { padding: { right: rightPad, top: 6, bottom: 2 } } : undefined,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          labels: {
            boxWidth: 11,
            color: '#f4f4f5',
            font: { size: 11 },
            filter: (item, data) => !data.datasets[item.datasetIndex]?._hideInLegend,
          },
          onClick(e, legendItem, legend) {
            const chart = legend.chart;
            const idx = legendItem.datasetIndex;
            const ds = chart.data.datasets[idx];
            if (ds?._forecastRole === 'upper') {
              const willShow = !chart.isDatasetVisible(idx);
              chart.data.datasets.forEach((item, i) => {
                if (item._forecastRole === 'upper' || item._forecastRole === 'lower') {
                  chart.setDatasetVisibility(i, willShow);
                }
              });
              chart.update();
              return;
            }
            Chart.defaults.plugins.legend.onClick.call(this, e, legendItem, legend);
          },
        },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              if (ctx.raw == null || !Number.isFinite(Number(ctx.raw))) return null;
              const role = ctx.dataset._forecastRole;
              if (role) {
                if (ctx.dataIndex !== forecastIdx) return null;
                const diffPct = role === 'lower' ? forecast.downsidePct : forecast.upsidePct;
                const pctSuffix = diffPct != null ? ` (較現價 ${fmtSignedPct(diffPct)})` : '';
                const name = ctx.dataset._tooltipLabel || ctx.dataset.label;
                return `${name}: $${numFmt(ctx.raw, 1)} 元${pctSuffix}`;
              }
              return `${ctx.dataset.label}: $${numFmt(ctx.raw, 1)} 元`;
            },
            afterBody: (items) => {
              if (!forecast || !items?.length) return [];
              if (items[0].dataIndex !== forecastIdx) return [];
              const lines = [
                `採用情境：${forecast.scenarioLabel} ($${numFmt(forecast.lower, 1)} ~ $${numFmt(forecast.upper, 1)})`,
              ];
              if (useAdjusted) {
                lines.push('※ 模型預估係以未還原股價與財報計算');
              }
              return lines;
            },
          },
        },
      },
      scales: {
        y: {
          grace: forecast ? '6%' : undefined,
          grid: { color: 'rgba(255,255,255,0.05)' },
          title: { display: true, text: useAdjusted ? '股價 (元 · 含還原參考)' : '股價 (元)', color: '#a1a1aa' },
          ticks: { color: '#a1a1aa', callback: (v) => `$${numFmt(v, 0)}` },
        },
        x: {
          grid: { display: false },
          ticks: {
            color: (ctx) => (forecast && ctx.index === forecastIdx ? '#fb923c' : '#a1a1aa'),
            font: (ctx) => ({
              size: 11,
              weight: forecast && ctx.index === forecastIdx ? '700' : '400',
            }),
          },
        },
      },
    },
  });
}

function renderWithChartJS(d) {
  Chart.defaults.color = '#a1a1aa';
  Chart.defaults.font.family = "'Plus Jakarta Sans', 'Noto Sans TC', sans-serif";

  const numFmt = (v, dp = 1) =>
    v == null || isNaN(v)
      ? '—'
      : Number(v).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });

  renderRiverChart(d, activeRiverPriceMode);

  // 近 N 個月營收（真實排序 oldest -> newest 與 YY/MM 標籤）
  const mTrend = (d.monthly_trend || []).slice().sort((a, b) => {
    const ya = Number(a.year || String(a.data_ym || '').slice(0, 4)) || 0;
    const yb = Number(b.year || String(b.data_ym || '').slice(0, 4)) || 0;
    if (ya !== yb) return ya - yb;
    const ma = Number(a.month || String(a.data_ym || '').slice(-2)) || 0;
    const mb = Number(b.month || String(b.data_ym || '').slice(-2)) || 0;
    return ma - mb;
  });
  const mLabels = mTrend.map(formatYearMonthLabel);
  const rawRevs = mTrend.map((r) => parseFloat(r.rev_month) || 0);
  const mYoYs = mTrend.map((r) => parseFloat(r.rev_yoy_pct) || 0);

  const mRevTitleEl = document.getElementById('chart-monthly-rev-title');
  if (mRevTitleEl) {
    if (mTrend.length >= 2) {
      mRevTitleEl.textContent = `近 ${mTrend.length} 月營收與年增率 (${mLabels[0]}–${mLabels[mLabels.length - 1]})`;
    } else if (mTrend.length === 1) {
      mRevTitleEl.textContent = `近 1 月營收與年增率 (${mLabels[0]})`;
    } else {
      mRevTitleEl.textContent = '月營收與年增率';
    }
  }

  const maxRawRev = Math.max(...rawRevs, 0);
  let revScale = 1000;
  let revUnitLabel = '百萬元';
  if (maxRawRev >= 100000000) {
    revScale = 100000000;
    revUnitLabel = '千億元';
  } else if (maxRawRev >= 100000) {
    revScale = 100000;
    revUnitLabel = '億元';
  }

  const mRevs = rawRevs.map((r) => r / revScale);

  if (chartMonthlyRev) {
    try {
      chartMonthlyRev.destroy();
    } catch (e) {}
  }
  const ctxM = document.getElementById('chart-monthly-rev').getContext('2d');
  chartMonthlyRev = new Chart(ctxM, {
    type: 'bar',
    data: {
      labels: mLabels.length ? mLabels : ['無資料'],
      datasets: [
        {
          type: 'bar',
          label: `當月營收 (${revUnitLabel})`,
          data: mRevs.length ? mRevs : [0],
          backgroundColor: 'rgba(249,115,22,0.78)',
          borderRadius: 4,
          yAxisID: 'y',
        },
        {
          type: 'line',
          label: '營收年增率 (%)',
          data: mYoYs.length ? mYoYs : [0],
          borderColor: '#38bdf8',
          backgroundColor: '#38bdf8',
          borderWidth: 2,
          pointRadius: 2.5,
          tension: 0.3,
          yAxisID: 'y1',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'top', labels: { boxWidth: 12, color: '#f4f4f5' } },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              if (ctx.datasetIndex === 0) {
                return `當月營收: ${numFmt(ctx.raw, 2)} ${revUnitLabel}`;
              }
              const sign = ctx.raw >= 0 ? '+' : '';
              return `營收年增率: ${sign}${numFmt(ctx.raw, 2)}%`;
            },
          },
        },
      },
      scales: {
        y: {
          type: 'linear',
          position: 'left',
          grid: { color: 'rgba(255,255,255,0.05)' },
          title: { display: true, text: `營收 (${revUnitLabel})`, color: '#a1a1aa' },
          ticks: { color: '#a1a1aa', callback: (v) => `${numFmt(v, 1)} ${revUnitLabel}` },
        },
        y1: {
          type: 'linear',
          position: 'right',
          grid: { display: false },
          title: { display: true, text: '年增率 (%)', color: '#a1a1aa' },
          ticks: { color: '#a1a1aa', callback: (v) => `${v >= 0 ? '+' : ''}${numFmt(v, 1)}%` },
        },
        x: {
          grid: { display: false },
          ticks: { color: '#a1a1aa', font: { size: 10.5 }, maxRotation: 0 },
        },
      },
    },
  });

  renderEpsTrendChart(d, activeEpsChartMode);

  // 同業關鍵指標完整分布直方圖
  renderIndustryDistributionChart(d, activeDistMetric);
}

function buildFallbackAnnualEpsHistory(d) {
  const isPbMode = d.valuation_mode === 'PB';
  const currentYear = Number(d.revenue_latest_year) || new Date().getFullYear();
  const epsSourceRows = isPbMode && d.pb_table ? d.pb_table : (d.pe_table || []);
  const entries = [];
  for (const r of epsSourceRows) {
    const yr = Number(r.year);
    if (yr < currentYear && r.eps != null && Number.isFinite(Number(r.eps))) {
      const val = Number(r.eps);
      entries.push({
        year: yr,
        label: String(yr),
        eps: val,
        actual_eps: val,
        est_remainder_eps: 0,
        kind: 'actual',
        is_estimated: false,
      });
    }
  }
  if (d.eps_this_year != null && Number.isFinite(Number(d.eps_this_year))) {
    const val = Number(d.eps_this_year);
    entries.push({
      year: currentYear,
      label: `${currentYear} (預估)`,
      eps: val,
      actual_eps: 0,
      est_remainder_eps: val,
      kind: 'est_current',
      is_estimated: true,
    });
  }
  if (d.eps_next_year != null && Number.isFinite(Number(d.eps_next_year))) {
    const val = Number(d.eps_next_year);
    entries.push({
      year: currentYear + 1,
      label: `${currentYear + 1} (預估)`,
      eps: val,
      actual_eps: 0,
      est_remainder_eps: val,
      kind: 'est_next',
      is_estimated: true,
    });
  }
  return entries.sort((a, b) => a.year - b.year);
}

function renderEpsTrendChart(d, mode = 'annual') {
  const numFmt = (v, dp = 2) =>
    v == null || isNaN(v)
      ? '—'
      : Number(v).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });

  const epsTitleEl = document.getElementById('chart-eps-title');
  const quarters = Array.isArray(d.eps_quarters) ? d.eps_quarters : [];
  const useQuarter = mode === 'quarter' && quarters.length > 0;

  if (chartEPSTrend) {
    try {
      chartEPSTrend.destroy();
    } catch (e) {}
  }
  const canvas = document.getElementById('chart-eps-trend');
  if (!canvas) return;
  const ctxEPS = canvas.getContext('2d');

  if (useQuarter) {
    if (epsTitleEl) {
      epsTitleEl.textContent = `單季 EPS 歷史與預估 (${quarters[0].label}–${quarters[quarters.length - 1].label})`;
    }
    const labels = quarters.map((q) => q.label);
    const actualData = quarters.map((q) => (!q.is_estimated ? Number(q.eps) : 0));
    const estData = quarters.map((q) => (q.is_estimated ? Number(q.eps) : 0));

    chartEPSTrend = new Chart(ctxEPS, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: '實際 EPS',
            data: actualData,
            backgroundColor: 'rgba(148, 163, 184, 0.78)',
            borderColor: '#cbd5e1',
            borderWidth: 1,
            borderRadius: 4,
          },
          {
            label: '預估 EPS',
            data: estData,
            backgroundColor: 'rgba(249, 115, 22, 0.88)',
            borderColor: '#fb923c',
            borderWidth: 1,
            borderRadius: 4,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { boxWidth: 12, color: '#f4f4f5' } },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                if (!ctx.raw) return null;
                return `${ctx.dataset.label}: $${numFmt(ctx.raw, 2)} 元/股`;
              },
            },
          },
        },
        scales: {
          y: {
            stacked: true,
            grid: { color: 'rgba(255,255,255,0.05)' },
            title: { display: true, text: 'EPS (元/股)', color: '#a1a1aa' },
            ticks: { color: '#a1a1aa', callback: (v) => `$${numFmt(v, 1)}` },
          },
          x: {
            stacked: true,
            grid: { display: false },
            ticks: { color: '#a1a1aa', font: { size: 10.5 }, maxRotation: 30, minRotation: 0 },
          },
        },
      },
    });
    return;
  }

  const history =
    Array.isArray(d.eps_history) && d.eps_history.length > 0
      ? d.eps_history
      : buildFallbackAnnualEpsHistory(d);

  if (epsTitleEl) {
    if (history.length >= 2) {
      epsTitleEl.textContent = `EPS 歷史與預估 (${history[0].year}–${history[history.length - 1].year})`;
    } else {
      epsTitleEl.textContent = 'EPS 歷史與預估';
    }
  }

  const labels = history.length ? history.map((h) => h.label) : ['今年 (預估)', '明年 (預估)'];
  const actualSeries = history.length
    ? history.map((h) => (h.actual_eps != null ? Number(h.actual_eps) : !h.is_estimated ? Number(h.eps) : 0))
    : [0, 0];
  const cyEstSeries = history.length
    ? history.map((h) =>
        h.kind === 'est_current' || h.kind === 'fallback_est'
          ? Number(h.est_remainder_eps != null ? h.est_remainder_eps : h.eps)
          : 0
      )
    : [Number(d.eps_this_year || 0), 0];
  const nyEstSeries = history.length
    ? history.map((h) =>
        h.kind === 'est_next' ? Number(h.est_remainder_eps != null ? h.est_remainder_eps : h.eps) : 0
      )
    : [0, Number(d.eps_next_year || 0)];

  chartEPSTrend = new Chart(ctxEPS, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: '實際',
          data: actualSeries,
          backgroundColor: 'rgba(148, 163, 184, 0.78)',
          borderColor: '#cbd5e1',
          borderWidth: 1,
          borderRadius: 5,
        },
        {
          label: '今年預估',
          data: cyEstSeries,
          backgroundColor: 'rgba(249, 115, 22, 0.88)',
          borderColor: '#fb923c',
          borderWidth: 1,
          borderRadius: 5,
        },
        {
          label: '明年預估',
          data: nyEstSeries,
          backgroundColor: 'rgba(56, 189, 248, 0.88)',
          borderColor: '#7dd3fc',
          borderWidth: 1,
          borderRadius: 5,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', labels: { boxWidth: 12, color: '#f4f4f5' } },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const row = history[ctx.dataIndex];
              if (!ctx.raw) return null;
              if (ctx.datasetIndex === 0 && row?.kind === 'est_current' && row.known_quarters) {
                return `已公告前 ${row.known_quarters} 季實際: $${numFmt(ctx.raw, 2)} 元/股`;
              }
              if (ctx.datasetIndex === 1 && row?.kind === 'est_current' && row.actual_eps > 0) {
                return `剩餘季度預估: $${numFmt(ctx.raw, 2)} 元/股`;
              }
              if (ctx.datasetIndex === 1 && row?.kind === 'fallback_est') {
                return `推估參考 EPS: $${numFmt(ctx.raw, 2)} 元/股`;
              }
              return `${ctx.dataset.label} EPS: $${numFmt(ctx.raw, 2)} 元/股`;
            },
            afterBody: (items) => {
              const idx = items[0]?.dataIndex;
              const row = idx != null ? history[idx] : null;
              if (row && row.kind === 'est_current' && row.actual_eps > 0) {
                return [`全年預估合計: $${numFmt(row.eps, 2)} 元/股`];
              }
              return [];
            },
          },
        },
      },
      scales: {
        y: {
          stacked: true,
          grid: { color: 'rgba(255,255,255,0.05)' },
          title: { display: true, text: 'EPS (元/股)', color: '#a1a1aa' },
          ticks: { color: '#a1a1aa', callback: (v) => `$${numFmt(v, 1)}` },
        },
        x: {
          stacked: true,
          grid: { display: false },
          ticks: { color: '#a1a1aa' },
        },
      },
    },
  });
}

function drawCanvasPERiver(d) {
  const cvs = document.getElementById('chart-pe-river');
  if (!cvs) return;
  const ctx = cvs.getContext('2d');
  cvs.width = cvs.parentElement.clientWidth || 400;
  cvs.height = 200;
  ctx.clearRect(0, 0, cvs.width, cvs.height);

  const hr = resolveHistoricalRangeSummary(d);
  const isRangeMode = activeRiverPriceMode === 'range' && hr?.annual_series?.length > 0;
  const peTable = isRangeMode
    ? hr.annual_series
    : (d.valuation_mode === 'PB' && d.pb_table ? d.pb_table : d.pe_table) || [];
  const forecast = resolveRiverForecastBand(d);
  const highs = peTable.map((r) => r.price_high || d.price_current * 1.2);
  const lows = peTable.map((r) => r.price_low || d.price_current * 0.8);
  const cur = Number(d.price_current) || 100;
  const useAdjusted =
    !isRangeMode &&
    activeRiverPriceMode === 'adjusted' &&
    peTable.some((r) => r.adj_avg_close != null && Number(r.adj_avg_close) > 0);
  const closes = peTable.map((r) => {
    if (useAdjusted && r.adj_avg_close != null && Number(r.adj_avg_close) > 0) {
      return Number(r.adj_avg_close);
    }
    if (r.avg_close != null && Number(r.avg_close) > 0) return Number(r.avg_close);
    if (r.price_high && r.price_low) return (Number(r.price_high) + Number(r.price_low)) / 2;
    return cur;
  });
  const forecastBounds = forecast ? [forecast.upper, forecast.lower] : [];
  const maxV = Math.max(...highs, ...closes, cur, ...forecastBounds) * 1.08;
  const minV = Math.min(...lows, ...closes, cur, ...forecastBounds) * 0.92;

  const w = cvs.width;
  const h = cvs.height;
  const padLeft = 40;
  const padTop = 32;
  const padBottom = 34;
  const padRight = forecast ? Math.max(64, `$${forecast.upper.toFixed(1)}`.length * 7.2 + 16) : 40;
  const totalSlots = highs.length > 0 ? highs.length + (forecast ? 1 : 0) : forecast ? 2 : 1;
  const getY = (v) => h - padBottom - ((v - minV) / (maxV - minV || 1)) * (h - padTop - padBottom);
  const getX = (i) => padLeft + (i / Math.max(1, totalSlots - 1)) * (w - padLeft - padRight);

  if (forecast) {
    const lastHistIdx = highs.length > 0 ? highs.length - 1 : 0;
    const lastHistX = getX(lastHistIdx);
    const forecastX = getX(totalSlots - 1);
    const dividerX = (lastHistX + forecastX) / 2;

    ctx.fillStyle = 'rgba(249, 115, 22, 0.06)';
    ctx.fillRect(dividerX, padTop, Math.max(0, w - padRight + 8 - dividerX), h - padTop - padBottom);

    ctx.strokeStyle = 'rgba(251, 146, 60, 0.42)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(dividerX, padTop);
    ctx.lineTo(dividerX, h - padBottom);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = 'rgba(251, 146, 60, 0.88)';
    ctx.font = '600 10px Plus Jakarta Sans, Noto Sans TC, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(useAdjusted ? '預估(未還原)' : '模型預估', (dividerX + w - padRight + 8) / 2, padTop + 12);
    ctx.fillStyle = '#fb923c';
    ctx.font = '700 10.5px Plus Jakarta Sans, Noto Sans TC, sans-serif';
    ctx.fillText('預估', forecastX, h - 12);
    ctx.textAlign = 'left';
  }

  if (highs.length >= 2) {
    ctx.fillStyle = isRangeMode ? 'rgba(56,189,248,0.12)' : 'rgba(192,132,252,0.11)';
    ctx.beginPath();
    highs.forEach((v, i) => {
      const x = getX(i), y = getY(v);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    for (let i = lows.length - 1; i >= 0; i--) {
      ctx.lineTo(getX(i), getY(lows[i]));
    }
    ctx.closePath();
    ctx.fill();
  }

  if (highs.length >= 1) {
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    highs.forEach((v, i) => {
      const x = getX(i), y = getY(v);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.strokeStyle = useAdjusted ? '#34d399' : '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    closes.forEach((v, i) => {
      const x = getX(i), y = getY(v);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.strokeStyle = '#c084fc';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    lows.forEach((v, i) => {
      const x = getX(i), y = getY(v);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  const curY = getY(cur);
  ctx.strokeStyle = '#facc15';
  ctx.setLineDash([5, 5]);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(padLeft, curY);
  ctx.lineTo(w - padRight, curY);
  ctx.stroke();
  ctx.setLineDash([]);

  if (forecast) {
    const anchorX = highs.length > 0 ? getX(highs.length - 1) : padLeft;
    const forecastX = getX(totalSlots - 1);
    const upperY = getY(forecast.upper);
    const lowerY = getY(forecast.lower);

    if (!forecast.isSinglePoint) {
      ctx.fillStyle = 'rgba(249, 115, 22, 0.16)';
      ctx.beginPath();
      ctx.moveTo(anchorX, curY);
      ctx.lineTo(forecastX, upperY);
      ctx.lineTo(forecastX, lowerY);
      ctx.closePath();
      ctx.fill();
    }

    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fb923c';
    ctx.beginPath();
    ctx.moveTo(anchorX, curY);
    ctx.lineTo(forecastX, upperY);
    ctx.stroke();

    if (!forecast.isSinglePoint) {
      ctx.strokeStyle = '#f59e0b';
      ctx.beginPath();
      ctx.moveTo(anchorX, curY);
      ctx.lineTo(forecastX, lowerY);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    if (!forecast.isSinglePoint && Math.abs(lowerY - upperY) > 1) {
      ctx.strokeStyle = 'rgba(251, 146, 60, 0.58)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(forecastX, upperY);
      ctx.lineTo(forecastX, lowerY);
      ctx.stroke();
    }

    const eps = forecast.isSinglePoint
      ? [{ y: upperY, drawY: upperY, text: `$${forecast.upper.toFixed(1)}`, color: '#fb923c' }]
      : [
          { y: upperY, drawY: upperY, text: `$${forecast.upper.toFixed(1)}`, color: '#fb923c' },
          { y: lowerY, drawY: lowerY, text: `$${forecast.lower.toFixed(1)}`, color: '#fbbf24' },
        ];
    eps.sort((a, b) => a.y - b.y);
    if (eps.length === 2 && eps[1].drawY - eps[0].drawY < 13) {
      eps[1].drawY = Math.min(h - padBottom - 4, eps[0].drawY + 13);
    }
    ctx.font = '600 10.5px JetBrains Mono, ui-monospace, monospace';
    ctx.textBaseline = 'middle';
    eps.forEach((ep) => {
      ctx.fillStyle = ep.color;
      ctx.beginPath();
      ctx.arc(forecastX, ep.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText(ep.text, forecastX + 8, ep.drawY);
    });
    ctx.textBaseline = 'alphabetic';
  }

  ctx.fillStyle = '#facc15';
  ctx.font = '12px Plus Jakarta Sans, sans-serif';
  ctx.fillText(`目前 $${cur.toFixed(1)}`, padLeft + 4, Math.max(padTop + 12, curY - 6));
}

function drawCanvasMonthlyRev(d) {
  const cvs = document.getElementById('chart-monthly-rev');
  if (!cvs) return;
  const ctx = cvs.getContext('2d');
  cvs.width = cvs.parentElement.clientWidth || 400;
  cvs.height = 200;
  ctx.clearRect(0, 0, cvs.width, cvs.height);

  const mTrend = (d.monthly_trend || []).slice().reverse();
  const revs = mTrend.map((r) => Math.round((parseFloat(r.rev_month) || 0) / 1000));
  if (!revs.length) return;

  const w = cvs.width,
    h = cvs.height,
    padding = 40;
  const maxR = Math.max(...revs, 100) * 1.2;
  const barW = Math.max(8, (w - 2 * padding) / revs.length - 6);

  revs.forEach((v, i) => {
    const barH = (v / maxR) * (h - 2 * padding);
    const x = padding + i * (barW + 6);
    const y = h - padding - barH;
    ctx.fillStyle = 'rgba(249,115,22,0.72)';
    ctx.fillRect(x, y, barW, barH);
    ctx.fillStyle = '#a1a1aa';
    ctx.font = '10px Plus Jakarta Sans, sans-serif';
    ctx.fillText(formatYearMonthLabel(mTrend[i]), x, h - padding + 14);
  });
}

function drawCanvasEPSTrend(d) {
  const cvs = document.getElementById('chart-eps-trend');
  if (!cvs) return;
  const ctx = cvs.getContext('2d');
  cvs.width = cvs.parentElement.clientWidth || 400;
  cvs.height = 200;
  ctx.clearRect(0, 0, cvs.width, cvs.height);

  const history =
    Array.isArray(d.eps_history) && d.eps_history.length > 0
      ? d.eps_history
      : buildFallbackAnnualEpsHistory(d);
  if (!history.length) return;

  const vals = history.map((h) => Number(h.eps) || 0);
  const w = cvs.width,
    h = cvs.height,
    padding = 36;
  const maxE = Math.max(...vals, 1) * 1.2;
  const slot = (w - 2 * padding) / Math.max(1, history.length);
  const barW = Math.min(54, Math.max(16, slot - 12));

  history.forEach((item, i) => {
    const v = Number(item.eps) || 0;
    const barH = (Math.max(0, v) / maxE) * (h - 2 * padding);
    const x = padding + i * slot + (slot - barW) / 2;
    const y = h - padding - barH;
    ctx.fillStyle =
      item.kind === 'est_next'
        ? 'rgba(56,189,248,0.88)'
        : item.is_estimated
        ? 'rgba(249,115,22,0.88)'
        : 'rgba(148,163,184,0.78)';
    ctx.fillRect(x, y, barW, barH);
    ctx.fillStyle = '#f4f4f5';
    ctx.font = '11px Plus Jakarta Sans, sans-serif';
    ctx.fillText(`$${v.toFixed(1)}`, x, y - 5);
    ctx.fillStyle = '#a1a1aa';
    ctx.fillText(item.label, x, h - padding + 14);
  });
}

function drawCanvasIndustryCompare(d) {
  const cvs = document.getElementById('chart-industry-compare');
  if (!cvs) return;
  const ctx = cvs.getContext('2d');
  cvs.width = cvs.parentElement.clientWidth || 400;
  cvs.height = 220;
  ctx.clearRect(0, 0, cvs.width, cvs.height);

  const key = activeDistMetric || 'net_margin';
  const dist = d.financial_evaluation?.industry_comparison?.distributions?.[key];
  if (!dist || !dist.bins || !dist.bins.length) return;

  const bins = dist.bins;
  const w = cvs.width,
    h = cvs.height,
    pad = 36;
  const maxC = Math.max(...bins.map((b) => b.count), 1);
  const bw = (w - 2 * pad) / bins.length - 4;
  const hasThresholdZone = dist.threshold_value != null && !isNaN(Number(dist.threshold_value));
  if (hasThresholdZone) {
    const plotW = w - 2 * pad;
    const plotH = h - 2 * pad;
    const first = bins[0];
    const last = bins[bins.length - 1];
    const tv = Number(dist.threshold_value);
    let xSplit = pad;
    if (!first.is_open_low && tv <= first.range_min) {
      xSplit = pad;
    } else if (!last.is_open_high && tv >= last.range_max) {
      xSplit = w - pad;
    } else {
      for (let i = 0; i < bins.length; i++) {
        const b = bins[i];
        const isLast = i === bins.length - 1;
        if (
          (b.is_open_low && tv < b.range_max) ||
          (b.is_open_high && tv >= b.range_min) ||
          (isLast ? tv >= b.range_min && tv <= b.range_max : tv >= b.range_min && tv < b.range_max)
        ) {
          const frac = b.range_max > b.range_min ? Math.max(0, Math.min(1, (tv - b.range_min) / (b.range_max - b.range_min))) : 0.5;
          xSplit = pad + ((i + frac) / bins.length) * plotW;
          break;
        }
      }
    }
    const leftSafe = !dist.higher_is_better;
    ctx.fillStyle = leftSafe ? 'rgba(34,197,94,0.08)' : 'rgba(239,68,68,0.08)';
    ctx.fillRect(pad, pad, Math.max(0, xSplit - pad), plotH);
    ctx.fillStyle = leftSafe ? 'rgba(239,68,68,0.08)' : 'rgba(34,197,94,0.08)';
    ctx.fillRect(xSplit, pad, Math.max(0, w - pad - xSplit), plotH);
    ctx.fillStyle = leftSafe ? 'rgba(34,197,94,0.85)' : 'rgba(239,68,68,0.85)';
    ctx.fillRect(pad, h - pad, Math.max(0, xSplit - pad), 8);
    ctx.fillStyle = leftSafe ? 'rgba(239,68,68,0.85)' : 'rgba(34,197,94,0.85)';
    ctx.fillRect(xSplit, h - pad, Math.max(0, w - pad - xSplit), 8);
  }

  bins.forEach((b, i) => {
    const bh = (b.count / maxC) * (h - 2 * pad);
    const x = pad + i * (bw + 4);
    const y = h - pad - bh;
    ctx.fillStyle = b.has_company ? '#f97316' : 'rgba(148,163,184,0.28)';
    ctx.fillRect(x, y, bw, bh);
  });
}

function renderDistributionBenchmarkTrack(key, dist, compFallback, meanFallback, medianFallback, unit, higherIsBetter = true, decimals = 1, thresholdFallback = null, thresholdShortLabel = null) {
  const rowEl = document.getElementById(`bm-dist-${key}`);
  const headEl = rowEl ? rowEl.querySelector('.benchmark-dist-head') : null;
  const numsEl = document.getElementById(`bm-nums-${key}`);
  const trackEl = document.getElementById(`bm-track-${key}`);
  const tstatEl = document.getElementById(`bm-tstat-${key}`);
  if (!trackEl) return;

  const fmt = (v) => {
    const num = Number(v);
    if (unit === '億' && Math.abs(num) >= 10000) {
      return `${(num / 10000).toFixed(1)}兆`;
    }
    return `${num.toFixed(decimals)}${unit || ''}`;
  };
  const fmtSignedUnit = (v) => {
    const num = Number(v);
    if (unit === '億' && Math.abs(num) >= 10000) {
      return `${(num / 10000).toFixed(1)}兆`;
    }
    return `${num.toFixed(decimals)}${unit || ''}`;
  };

  const rawComp = dist?.company_value ?? compFallback;
  const hasComp = rawComp != null && Number.isFinite(Number(rawComp));
  const cVal = hasComp ? Number(rawComp) : null;
  const meanVal = Number(dist?.mean ?? meanFallback ?? 0);
  const medVal = Number(dist?.median ?? medianFallback ?? 0);
  const q1 = Number(dist?.q1 ?? Math.min(meanVal, medVal));
  const q3 = Number(dist?.q3 ?? Math.max(meanVal, medVal));
  const rawMin = dist?.min != null && Number.isFinite(Number(dist.min)) ? Number(dist.min) : null;
  const rawMax = dist?.max != null && Number.isFinite(Number(dist.max)) ? Number(dist.max) : null;

  const rawThresh = dist?.threshold_value != null && Number.isFinite(Number(dist.threshold_value))
    ? Number(dist.threshold_value)
    : thresholdFallback != null && Number.isFinite(Number(thresholdFallback))
      ? Number(thresholdFallback)
      : null;

  if (rowEl) rowEl.classList.toggle('has-threshold', rawThresh != null);

  let loBound = rawMin != null ? Math.min(rawMin, q1, meanVal, medVal) : Math.min(q1, meanVal, medVal);
  let hiBound = rawMax != null ? Math.max(rawMax, q3, meanVal, medVal) : Math.max(q3, meanVal, medVal);
  if (cVal != null) {
    loBound = Math.min(loBound, cVal);
    hiBound = Math.max(hiBound, cVal);
  }
  if (rawThresh != null) {
    loBound = Math.min(loBound, rawThresh);
    hiBound = Math.max(hiBound, rawThresh);
  }

  const rawCompName = (currentValuationData?.company_history?.company_name || dist?.company_name || '').trim();
  const shortCompName = rawCompName ? (rawCompName.length > 6 ? rawCompName.slice(0, 6) : rawCompName) : '本企業';
  const rawLoShow = rawMin != null ? rawMin : loBound;
  const rawHiShow = rawMax != null ? rawMax : hiBound;

  if (tstatEl) {
    if (rawThresh != null && cVal != null) {
      const threshPassed = higherIsBetter ? cVal >= rawThresh : cVal <= rawThresh;
      tstatEl.className = `bm-thresh-status ${threshPassed ? 'pass' : 'fail'}`;
      tstatEl.textContent = threshPassed ? '達標' : '未達標';
    } else {
      tstatEl.className = 'bm-thresh-status';
      tstatEl.textContent = '';
    }
  }

  // 上方標題列精簡：不重複打本企業 / 均 / 中位 / 全距數字，僅保留軸上無法表達的名次與 PR 位階
  if (numsEl) {
    const parts = [];
    if (cVal == null) {
      parts.push(`<span class="dist-na-badge">${escapeHtml(shortCompName)} N/A</span>`);
    }
    if (dist?.company_rank != null) {
      parts.push(`第 ${dist.company_rank}/${dist.sample_count} 名 <span class="dist-pr-pill">PR ${dist.company_percentile}</span>`);
    }
    numsEl.innerHTML = parts.join(' ');
    numsEl.classList.toggle('hidden', parts.length === 0);
  }

  const isVertical = Boolean(trackEl.closest('#card-peer-benchmarks'));
  trackEl.classList.toggle('dist-track-v', isVertical);

  // 採用該產業實際全距 [min, max]；僅當全距為零時依數值比例微調
  if (hiBound - loBound <= 1e-6) {
    const halfSpan = Math.max(0.5, Math.abs(loBound) * 0.08);
    loBound -= halfSpan;
    hiBound += halfSpan;
  }
  const span = hiBound - loBound || 1;
  const minText = fmt(rawLoShow);
  const maxText = fmt(rawHiShow);

  // 繪製產業內全部同業樣本點（無 5 筆截斷，亦不被 IQR 上下限裁切）
  const peerSource =
    Array.isArray(dist?.peer_points) && dist.peer_points.length
      ? dist.peer_points
      : (dist?.bins || []).flatMap((b) => (Array.isArray(b.peers_sample) ? b.peers_sample : []));

  if (isVertical) {
    if (headEl) headEl.style.marginBottom = '';
    if (rowEl) rowEl.style.marginBottom = '';

    const toPctV = (v) => Math.max(4, Math.min(96, 4 + ((v - loBound) / span) * 92));
    const q1Pct = toPctV(q1);
    const q3Pct = toPctV(q3);
    const meanPct = toPctV(meanVal);
    const medPct = toPctV(medVal);
    const cPct = cVal != null ? toPctV(cVal) : null;
    const vPeerTicks = peerSource.map((p) => ({
      pct: toPctV(Number(p.value)),
      title: `${p.stock_id} ${p.name}: ${fmt(p.value)}`,
    }));

    const compPinHtml =
      cPct != null
        ? `<div class="dist-v-pin-wrap" style="bottom:${cPct.toFixed(1)}%;" title="${escapeHtml(rawCompName || '本企業')}: ${fmtSignedUnit(cVal)}">
             <div class="dist-v-pin"></div>
           </div>`
        : '';

    const compDisplayVal = cVal != null ? fmtSignedUnit(cVal) : 'N/A';
    const statRows = [
      {
        val: rawHiShow,
        tie: 0,
        cls: 'is-edge',
        swatch: 'tick-edge',
        label: '最高',
        valueText: maxText,
        title: `同業最高: ${maxText}`,
      },
      {
        val: q3,
        tie: 1,
        cls: 'is-iqr',
        swatch: 'box-iqr',
        label: 'P75',
        valueText: fmt(q3),
        title: `P75 上四分位: ${fmt(q3)}`,
      },
      {
        val: medVal,
        tie: 2,
        cls: 'is-median',
        swatch: 'line-median',
        label: '中位',
        valueText: fmt(medVal),
        title: `產業中位數: ${fmt(medVal)}`,
      },
      {
        val: meanVal,
        tie: 3,
        cls: 'is-mean',
        swatch: 'line-mean',
        label: '平均',
        valueText: fmt(meanVal),
        title: `產業平均: ${fmt(meanVal)}`,
      },
      {
        val: q1,
        tie: 5,
        cls: 'is-iqr',
        swatch: 'box-iqr',
        label: 'P25',
        valueText: fmt(q1),
        title: `P25 下四分位: ${fmt(q1)}`,
      },
      {
        val: rawLoShow,
        tie: 6,
        cls: 'is-edge',
        swatch: 'tick-edge',
        label: '最低',
        valueText: minText,
        title: `同業最低: ${minText}`,
      },
    ];

    if (cVal != null) {
      statRows.push({
        val: cVal,
        tie: 4,
        cls: 'is-company',
        swatch: 'dot',
        label: shortCompName,
        valueText: compDisplayVal,
        title: `${rawCompName || '本企業'}: ${compDisplayVal}`,
      });
    }

    statRows.sort((a, b) => (Math.abs(b.val - a.val) > 1e-9 ? b.val - a.val : a.tie - b.tie));

    if (cVal == null) {
      statRows.push({
        val: null,
        tie: 7,
        cls: 'is-company is-na',
        swatch: 'dot',
        label: shortCompName,
        valueText: 'N/A',
        title: `${rawCompName || '本企業'}: N/A`,
      });
    }

    const statRowsHtml = statRows
      .map(
        (r) => `
        <div class="dist-v-stat-row ${r.cls}" title="${escapeHtml(r.title)}">
          <span class="dist-v-stat-lbl"><span class="dist-v-swatch ${r.swatch}"></span>${escapeHtml(r.label)}</span>
          <span class="dist-v-stat-val">${escapeHtml(r.valueText)}</span>
        </div>`
      )
      .join('');

    trackEl.title = `產業全距 ${minText} ~ ${maxText}`;
    trackEl.innerHTML = `
      <div class="dist-v-rail-col">
        <div class="dist-v-rail">
          <div class="dist-v-iqr" style="bottom:${q1Pct.toFixed(1)}%;height:${Math.max(2, q3Pct - q1Pct).toFixed(1)}%;" title="同業 P25~P75: ${fmt(q1)}~${fmt(q3)}"></div>
          ${vPeerTicks.map((pt) => `<span class="dist-v-peer" style="bottom:${pt.pct.toFixed(1)}%;" title="${escapeHtml(pt.title)}"></span>`).join('')}
          <div class="dist-v-line mean" style="bottom:${meanPct.toFixed(1)}%;" title="產業平均: ${fmt(meanVal)}"></div>
          <div class="dist-v-line median" style="bottom:${medPct.toFixed(1)}%;" title="產業中位數: ${fmt(medVal)}"></div>
          ${compPinHtml}
        </div>
      </div>
      <div class="dist-v-stats-panel">
        ${statRowsHtml}
      </div>
    `;
    return;
  }

  const toPct = (v) => Math.max(2, Math.min(98, 2 + ((v - loBound) / span) * 96));

  const q1Pct = toPct(q1);
  const q3Pct = toPct(q3);
  const meanPct = toPct(meanVal);
  const medPct = toPct(medVal);
  const threshPct = rawThresh != null ? toPct(rawThresh) : null;
  const cPct = cVal != null ? toPct(cVal) : null;
  const tagAlignClass = (pct) => (pct < 12 ? ' edge-left' : pct > 88 ? ' edge-right' : '');

  // Collision-aware lane assignment in percentage coordinates based on rendered track width
  const trackPx = Math.max(240, trackEl.clientWidth || 440);
  const estPctWidth = (txt) => {
    const s = String(txt || '');
    let cjk = 0;
    for (let i = 0; i < s.length; i++) {
      if (s.charCodeAt(i) > 0x2e80) cjk += 1;
    }
    const ascii = s.length - cjk;
    const px = cjk * 10.5 + ascii * 6.5 + 16;
    return Math.min(62, Math.max(10, (px / trackPx) * 100));
  };
  const spanBox = (pct, txt) => {
    const w = estPctWidth(txt);
    if (pct < 12) return [pct, Math.min(100, pct + w)];
    if (pct > 88) return [Math.max(0, pct - w), pct];
    return [Math.max(0, pct - w / 2), Math.min(100, pct + w / 2)];
  };

  const threshLineLabel = thresholdShortLabel || fmt(rawThresh);
  const topCandidates = [];
  if (cPct != null) {
    topCandidates.push({
      kind: 'company',
      pct: cPct,
      text: `${shortCompName} ${fmtSignedUnit(cVal)}`,
      priority: 0,
    });
  }
  topCandidates.push({
    kind: 'mean',
    pct: meanPct,
    text: `均 ${fmt(meanVal)}`,
    priority: 1,
  });
  if (threshPct != null) {
    topCandidates.push({
      kind: 'threshold',
      pct: threshPct,
      text: `門檻 ${threshLineLabel}`,
      priority: 2,
    });
  }

  // Assign lanes on top (higher priority stays closer to track when overlapping)
  const topBoxes = topCandidates.map((item) => ({ ...item, box: spanBox(item.pct, item.text), lane: 0 }));
  topBoxes.sort((a, b) => a.priority - b.priority);
  const topPlaced = [];
  let maxTopLane = 0;
  for (const item of topBoxes) {
    let lane = 0;
    while (lane < 3) {
      const conflicts = topPlaced.some(
        (p) => p.lane === lane && !(item.box[1] + 2 <= p.box[0] || p.box[1] + 2 <= item.box[0])
      );
      if (!conflicts) break;
      lane += 1;
    }
    item.lane = lane;
    maxTopLane = Math.max(maxTopLane, lane);
    topPlaced.push(item);
  }
  const topLaneOf = (kind) => topPlaced.find((p) => p.kind === kind)?.lane ?? 0;
  const meanLane = topLaneOf('mean');
  const threshLane = topLaneOf('threshold');
  const compLane = topLaneOf('company');

  // Bottom zone: min edge at left, max edge at right, median at medPct
  const medText = `中位 ${fmt(medVal)}`;
  const minRight = estPctWidth(minText);
  const maxLeft = 100 - estPctWidth(maxText);
  const medBox = spanBox(medPct, medText);
  const medOverlapsEdges = medBox[0] < minRight + 2 || medBox[1] > maxLeft - 2;
  const medLane = medOverlapsEdges ? 1 : 0;
  const maxBottomLane = medLane;

  if (headEl) {
    headEl.style.marginBottom = `${24 + maxTopLane * 19}px`;
  }
  if (rowEl) {
    rowEl.style.marginBottom = `${24 + maxBottomLane * 17}px`;
  }

  const threshZoneHtml =
    threshPct != null
      ? `<div class="dist-thresh-band fail" style="${higherIsBetter ? `left:0%;width:${threshPct.toFixed(1)}%;` : `left:${threshPct.toFixed(1)}%;width:${Math.max(0, 100 - threshPct).toFixed(1)}%;`}" aria-hidden="true"></div>`
      : '';
  const threshLineHtml =
    threshPct != null
      ? `<div class="dist-ref-line threshold" style="left:${threshPct.toFixed(1)}%;" title="檢測門檻: ${higherIsBetter ? '≥' : '≤'} ${fmt(rawThresh)}">
           <span class="dist-ref-tag threshold${tagAlignClass(threshPct)}" style="margin-bottom:${4 + threshLane * 19}px;">門檻 ${escapeHtml(threshLineLabel)}</span>
         </div>`
      : '';

  const peerTicks = peerSource.map((p) => ({
    pct: toPct(Number(p.value)),
    title: `${p.stock_id} ${p.name}: ${fmt(p.value)}`,
  }));

  const compPinHtml =
    cPct != null
      ? `<div class="dist-company-wrap" style="left:${cPct.toFixed(1)}%;" title="${escapeHtml(shortCompName)}: ${fmtSignedUnit(cVal)}">
           <span class="dist-comp-stem" style="height:${compLane > 0 ? compLane * 19 + 7 : 0}px;${compLane > 0 ? '' : 'display:none;'}"></span>
           <span class="dist-comp-tag${tagAlignClass(cPct)}" style="margin-bottom:${12 + compLane * 19}px;">${escapeHtml(shortCompName)} ${escapeHtml(fmtSignedUnit(cVal))}</span>
           <div class="dist-company-pin"></div>
         </div>`
      : '';

  trackEl.title = `產業全距 ${fmt(rawLoShow)} ~ ${fmt(rawHiShow)}${rawThresh != null ? ` · 檢測門檻 ${higherIsBetter ? '≥' : '≤'}${fmt(rawThresh)}` : ''}`;
  trackEl.innerHTML = `
    ${threshZoneHtml}
    <div class="dist-iqr-band" style="left:${q1Pct.toFixed(1)}%;width:${Math.max(2, q3Pct - q1Pct).toFixed(1)}%;" title="同業 P25~P75: ${fmt(q1)}~${fmt(q3)}"></div>
    ${peerTicks.map((pt) => `<span class="dist-peer-dot" style="left:${pt.pct.toFixed(1)}%;" title="${escapeHtml(pt.title)}"></span>`).join('')}
    ${threshLineHtml}
    <div class="dist-ref-line mean" style="left:${meanPct.toFixed(1)}%;" title="產業平均: ${fmt(meanVal)}">
      <span class="dist-ref-tag mean${tagAlignClass(meanPct)}" style="margin-bottom:${4 + meanLane * 19}px;">均 ${escapeHtml(fmt(meanVal))}</span>
    </div>
    <div class="dist-ref-line median" style="left:${medPct.toFixed(1)}%;" title="產業中位數: ${fmt(medVal)}">
      <span class="dist-ref-tag median${tagAlignClass(medPct)}" style="margin-top:${4 + medLane * 17}px;">中位 ${escapeHtml(fmt(medVal))}</span>
    </div>
    <span class="dist-edge-tag min" title="同業最低: ${escapeHtml(minText)}">${escapeHtml(minText)}</span>
    <span class="dist-edge-tag max" title="同業最高: ${escapeHtml(maxText)}">${escapeHtml(maxText)}</span>
    ${compPinHtml}
  `;

  // Post-render exact DOM pixel collision pass (guarantees 0 tag overlaps across all fonts/viewports)
  if (trackEl.clientWidth > 0) {
    const compTag = trackEl.querySelector('.dist-comp-tag');
    const compStem = trackEl.querySelector('.dist-comp-stem');
    const meanTag = trackEl.querySelector('.dist-ref-tag.mean');
    const threshTag = trackEl.querySelector('.dist-ref-tag.threshold');
    const topNodes = [
      compTag && { kind: 'company', el: compTag },
      meanTag && { kind: 'mean', el: meanTag },
      threshTag && { kind: 'threshold', el: threshTag },
    ].filter(Boolean);

    const placedRects = [];
    let domMaxTopLane = 0;
    for (const node of topNodes) {
      const r = node.el.getBoundingClientRect();
      if (r.width <= 0) continue;
      let lane = 0;
      while (lane < 3) {
        const hits = placedRects.some((p) => p.lane === lane && !(r.right + 4 <= p.left || p.right + 4 <= r.left));
        if (!hits) break;
        lane += 1;
      }
      if (node.kind === 'company') {
        node.el.style.marginBottom = `${12 + lane * 19}px`;
        if (compStem) {
          compStem.style.height = `${lane > 0 ? lane * 19 + 7 : 0}px`;
          compStem.style.display = lane > 0 ? '' : 'none';
        }
      } else {
        node.el.style.marginBottom = `${4 + lane * 19}px`;
      }
      placedRects.push({ lane, left: r.left, right: r.right });
      domMaxTopLane = Math.max(domMaxTopLane, lane);
    }
    if (headEl) {
      headEl.style.marginBottom = `${24 + domMaxTopLane * 19}px`;
    }

    const medTag = trackEl.querySelector('.dist-ref-tag.median');
    const minTag = trackEl.querySelector('.dist-edge-tag.min');
    const maxTag = trackEl.querySelector('.dist-edge-tag.max');
    if (medTag && minTag && maxTag) {
      const mr = medTag.getBoundingClientRect();
      const lMin = minTag.getBoundingClientRect();
      const rMax = maxTag.getBoundingClientRect();
      const hitsBottom =
        (mr.width > 0 && lMin.width > 0 && !(mr.right + 4 <= lMin.left || lMin.right + 4 <= mr.left)) ||
        (mr.width > 0 && rMax.width > 0 && !(mr.right + 4 <= rMax.left || rMax.right + 4 <= mr.left));
      const domMedLane = hitsBottom ? 1 : 0;
      medTag.style.marginTop = `${4 + domMedLane * 17}px`;
      if (rowEl) {
        rowEl.style.marginBottom = `${24 + domMedLane * 17}px`;
      }
    }
  }
}

function renderPriceBar(key, lo, hi, cur, sharedBounds = null) {
  const fmt = (v) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(1));
  const rangeTxtEl = document.getElementById(`lbl-${key}-range`);
  if (rangeTxtEl) rangeTxtEl.textContent = `${fmt(lo)} ~ ${fmt(hi)} 元`;

  if (!lo || !hi || !cur) return;

  const loAll = sharedBounds ? Math.min(sharedBounds.min, lo, cur) : Math.min(lo, cur);
  const hiAll = sharedBounds ? Math.max(sharedBounds.max, hi, cur) : Math.max(hi, cur);
  const dataSpan = hiAll - loAll;
  const margin = dataSpan > 0 ? dataSpan * 0.12 : Math.max(1, hiAll * 0.1);
  const vizMin = Math.max(0, loAll - margin);
  const vizMax = hiAll + margin;
  const range = vizMax - vizMin || 1;

  const leftNum = Math.max(2, Math.min(96, ((lo - vizMin) / range) * 100));
  const rightNum = Math.max(leftNum + 3, Math.min(98, ((hi - vizMin) / range) * 100));
  const leftPct = leftNum.toFixed(1);
  const widthPct = Math.max(3, rightNum - leftNum).toFixed(1);
  const curPct = Math.max(2, Math.min(98, ((cur - vizMin) / range) * 100)).toFixed(1);

  const fillEl = document.getElementById(`fill-${key}`);
  if (fillEl) {
    fillEl.style.left = `${leftPct}%`;
    fillEl.style.width = `${widthPct}%`;
  }

  const fillTxtEl = document.getElementById(`txt-fill-${key}`);
  if (fillTxtEl) {
    fillTxtEl.textContent = `$${fmt(lo)} ~ $${fmt(hi)} 元`;
  }

  const curEl = document.getElementById(`cur-${key}`);
  if (curEl) {
    curEl.style.left = `${curPct}%`;
  }

  const curTxtEl = document.getElementById(`txt-cur-${key}`);
  if (curTxtEl) {
    curTxtEl.textContent = `目前 $${fmt(cur)} 元`;
  }
}

function renderGauge(rr) {
  const safe = (v) => (v == null || isNaN(v) || !isFinite(v) ? 0 : Number(v));
  const rawVal = Math.max(0, safe(rr));
  const val = Math.min(rawVal, 6);
  const ratio = val / 6;
  const arcLen = 238.8;
  const arc = document.getElementById('gauge-arc');
  if (arc) arc.style.strokeDashoffset = (arcLen * (1 - ratio)).toFixed(1);

  const angleDeg = -90 + ratio * 180;
  const needle = document.getElementById('gauge-needle');
  if (needle) {
    needle.style.transform = `rotate(${angleDeg.toFixed(1)}deg)`;
  }

  const tierColor = val >= 3 ? 'var(--emerald)' : val >= 1.5 ? 'var(--orange-lite)' : 'var(--rose)';
  const pivotDot = document.getElementById('gauge-pivot-dot');
  if (pivotDot) pivotDot.style.fill = tierColor;

  const rrEl = document.getElementById('g-rr-value');
  if (rrEl) {
    rrEl.textContent = rr == null || !isFinite(rr) ? '99.0' : Number(rr).toFixed(2);
    rrEl.style.color = tierColor;
  }
}

function renderExitDecisionPanel(fullData) {
  const panelEl = document.getElementById('rr-exit-decision-panel');
  if (!panelEl) return;
  const s5 = fullData?.spec_evaluation?.section5_exit_rules;
  if (!s5) {
    panelEl.innerHTML = '';
    panelEl.classList.add('hidden');
    return;
  }

  const rules = Array.isArray(s5.rules) ? s5.rules : [];
  const activeRules = rules.filter((r) => r.id === 'drawdown_20' || r.id === 'upside_under_5');
  const hr = resolveHistoricalRangeSummary(fullData);

  panelEl.className = 'rr-exit-panel';
  panelEl.innerHTML = `
    <div class="cm-list">
      ${activeRules
        .map((r) => {
          const cls =
            r.status === 'triggered_stoploss'
              ? 'stoploss'
              : r.status === 'triggered_sell'
              ? 'fail'
              : r.status === 'safe'
              ? 'pass'
              : 'na';
          const tag = r.triggered ? r.recommended_action : r.status === 'safe' ? '正常' : '資訊';

          if (r.id === 'drawdown_20') {
            const m = r.metrics || {};
            const ovLow = Number(m.all_time_low || hr?.overall_low || 0);
            const ovHigh = Number(m.all_time_high || hr?.overall_high || 0);
            const curP = Number(m.price_current || hr?.price_current || 0);
            const lowYr = m.hist_low_year || hr?.hist_low_year;
            const highYr = m.hist_high_year || hr?.hist_high_year;
            const yrsCnt = Number(m.years_checked || hr?.years_count || 0);
            const posPct =
              m.range_position_pct != null
                ? Number(m.range_position_pct)
                : hr?.position_pct != null
                ? Number(hr.position_pct)
                : ovHigh > ovLow && curP > 0
                ? Math.round(Math.max(0, Math.min(100, ((curP - ovLow) / (ovHigh - ovLow)) * 100)) * 10) / 10
                : null;
            const stopP = Number(m.stop_loss_price || 0);
            const stopPosPct =
              ovHigh > ovLow && stopP >= ovLow
                ? Math.max(0, Math.min(100, ((stopP - ovLow) / (ovHigh - ovLow)) * 100))
                : null;
            const hasRange = ovHigh > 0 && ovLow > 0;
            const fmtP = (v) =>
              Number(v).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

            return `
              <div class="cm-list-row cm-list-row-with-range" title="${escapeHtml(r.detail || '')}">
                <div class="cm-row-main">
                  <span class="cm-row-lbl">${escapeHtml(r.title)}</span>
                  <span class="cm-row-right">
                    <span class="cm-row-num">${escapeHtml(r.current_value_label)}</span>
                    <span class="cm-chip ${cls}">${escapeHtml(tag)}</span>
                  </span>
                </div>
                ${
                  hasRange
                    ? `<div class="cm-hist-range-sub">
                        <div class="cm-hist-range-meta">
                          <span>歷史區間${yrsCnt > 0 ? `(${yrsCnt}年)` : ''} $${fmtP(ovLow)}${lowYr ? `<small> (${lowYr})</small>` : ''} ~ $${fmtP(ovHigh)}${highYr ? `<small> (${highYr})</small>` : ''}</span>
                          <span class="cm-hist-pos">位階 ${posPct != null ? `${posPct.toFixed(1)}%` : '—'}</span>
                        </div>
                        <div class="cm-hist-mini-track">
                          <div class="cm-hist-mini-fill" style="width:${posPct != null ? posPct.toFixed(1) : 50}%;"></div>
                          ${stopPosPct !== null ? `<div class="cm-hist-mini-stop" style="left:${stopPosPct.toFixed(1)}%;" title="停損線 $${fmtP(stopP)}"></div>` : ''}
                          <div class="cm-hist-mini-dot" style="left:${posPct != null ? posPct.toFixed(1) : 50}%;"></div>
                        </div>
                      </div>`
                    : ''
                }
              </div>
            `;
          }

          return `
            <div class="cm-list-row" title="${escapeHtml(r.detail || '')}">
              <span class="cm-row-lbl">${escapeHtml(r.title)}</span>
              <span class="cm-row-right">
                <span class="cm-row-num">${escapeHtml(r.current_value_label)}</span>
                <span class="cm-chip ${cls}">${escapeHtml(tag)}</span>
              </span>
            </div>
          `;
        })
        .join('')}
      <div class="cm-list-row cm-list-row-link" role="button" tabindex="0" onclick="switchTab('shareholding'); window.scrollTo({ top: 0, behavior: 'smooth' });" onkeydown="if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); switchTab('shareholding'); window.scrollTo({ top: 0, behavior: 'smooth' }); }">
        <span class="cm-row-lbl">大股東出貨</span>
        <span class="cm-row-right">
          <span class="cm-chip notice">注意</span>
          <span class="cm-row-arrow" aria-hidden="true">›</span>
        </span>
      </div>
    </div>
  `;
}

function renderValuationStages(d) {
  const container = document.getElementById('valuation-stages-grid');
  const badge = document.getElementById('v-stages-stock-badge');
  const titleEl = document.getElementById('v-stages-title');
  if (!container) return;

  const sid = d.stock_id || '';
  const cName = (d.company_history && d.company_history.company_name) || '';
  const isPbMode = d.valuation_mode === 'PB';
  if (titleEl) {
    titleEl.textContent = isPbMode
      ? 'P/B 淨值比估值推導'
      : 'P/E 本益比估值推導';
  }
  if (badge) badge.textContent = `${sid} ${cName}${isPbMode ? ' · P/B' : ' · P/E'}`;

  const fmt = (v, dp = 2) =>
    v == null || isNaN(v)
      ? '—'
      : Number(v).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });
  const pct = (v, dp = 2) => (v == null || isNaN(v) ? '—' : `${(Number(v) * 100).toFixed(dp)}%`);
  const cur = (v, dp = 1) => (v == null || isNaN(v) ? '—' : `$${Number(v).toFixed(dp)}`);

  if (isPbMode) {
    const pbTable = d.pb_table || [];
    const con = d.price_range_conservative || {};
    const sta = d.price_range_static_pe || {};
    const rrCon = d.rr_conservative || {};
    const rrSta = d.rr_static_pe || {};
    const winScenario = d.winning_scenario === 'static_pe' ? 'static_pe' : 'conservative';
    const winRr = d.rr_winning || (winScenario === 'static_pe' ? rrSta : rrCon);
    const winLabel = winScenario === 'static_pe' ? '近一年不動' : '保守均值';
    const curPrice = d.price_current || 0;
    const cashDiv = d.cash_div || 0;
    const refPrice = winRr.ref_price != null ? winRr.ref_price : curPrice - cashDiv;
    const navCur = d.nav_per_share || 0;
    const navNext = d.nav_next_year || navCur;
    const bvpsGrowth = d.bvps_growth_rate || 0;
    const cls = d.classification || {};
    const navSrcLabel =
      d.nav_source === 'balance_sheet'
        ? 'TWSE 資產負債表淨值'
        : d.nav_source === 'mops_equity'
        ? 'MOPS 季報權益換算'
        : '市場淨值比推估';
    const divNote = d.dividend_status_label || '';

    container.innerHTML = `
      <div class="stage-card">
        <div class="stage-card-header"><span class="stage-badge">PB 1</span><span class="stage-target-var">BVPS_0</span></div>
        <div class="stage-title">每股淨值與目前 P/B</div>
        <div class="formula-box">PB_cur = P_cur / BVPS_0</div>
        <div class="var-grid">
          <div class="var-row"><span class="var-name"><span class="var-symbol">Source</span>淨值來源</span><span class="var-val">${navSrcLabel}</span></div>
          <div class="var-row"><span class="var-name"><span class="var-symbol">BVPS_0</span>最新每股淨值</span><span class="var-val highlight">${fmt(navCur)} 元</span></div>
          <div class="var-row"><span class="var-name"><span class="var-symbol">PB_cur</span>目前 P/B</span><span class="var-val">${fmt(d.pb_current)} 倍</span></div>
        </div>
      </div>
      <div class="stage-card">
        <div class="stage-card-header"><span class="stage-badge">PB 2</span><span class="stage-target-var">BVPS_ny</span></div>
        <div class="stage-title">保留盈餘淨值推估</div>
        <div class="formula-box">g = ROE × (1 - Payout), BVPS_ny = BVPS_0 × (1 + g)</div>
        <div class="var-grid">
          <div class="var-row"><span class="var-name"><span class="var-symbol">g_bvps</span>預估淨值年增率</span><span class="var-val">${pct(bvpsGrowth)}</span></div>
          <div class="var-row"><span class="var-name"><span class="var-symbol">BVPS_ny</span>明年預估淨值</span><span class="var-val highlight">${fmt(navNext)} 元</span></div>
          <div class="var-row"><span class="var-name"><span class="var-symbol">EPS_cy</span>今年預估 EPS</span><span class="var-val">${fmt(d.eps_this_year)} 元</span></div>
        </div>
      </div>
      <div class="stage-card">
        <div class="stage-card-header"><span class="stage-badge">PB 3</span><span class="stage-target-var">PB_range</span></div>
        <div class="stage-title">歷史 P/B 合理價位</div>
        <div class="formula-box">P_range = [PB_low_ref, PB_high_ref] × BVPS_ny</div>
        <div class="var-grid">
          <div class="var-row"><span class="var-name"><span class="var-symbol">PB_avg</span>歷史 P/B 區間</span><span class="var-val">${fmt(con.pb_low_ref)} ~ ${fmt(con.pb_high_ref)} 倍 (${pbTable.length} 年)</span></div>
          <div class="var-row"><span class="var-name"><span class="var-symbol">保守區間</span>歷史均值股價</span><span class="var-val highlight">${cur(con.price_lower)} ~ ${cur(con.price_upper)}</span></div>
          <div class="var-row"><span class="var-name"><span class="var-symbol">不動區間</span>近一年 P/B 股價</span><span class="var-val highlight">${cur(sta.price_lower)} ~ ${cur(sta.price_upper)}</span></div>
        </div>
      </div>
      <div class="stage-card">
        <div class="stage-card-header"><span class="stage-badge">PB 4</span><span class="stage-target-var">RR</span></div>
        <div class="stage-title">盈虧比與買進邊際</div>
        <div class="formula-box">P_ref = P_cur - CashDiv, RR = Upside / Downside</div>
        <div class="var-grid">
          <div class="var-row"><span class="var-name"><span class="var-symbol">P_ref</span>參考價 (扣息 $${fmt(cashDiv)})</span><span class="var-val">${cur(refPrice)}</span></div>
          <div class="var-row"><span class="var-name"><span class="var-symbol">Up / Down</span>上行空間 / 下行空間 (${winLabel})</span><span class="var-val">${pct(winRr.upside)} / ${pct(winRr.downside)}</span></div>
          <div class="var-row"><span class="var-name"><span class="var-symbol">RR</span>最佳盈虧比</span><span class="var-val highlight">${fmt(d.best_risk_reward)} (${cls.label || '—'})</span></div>
        </div>
        ${divNote ? `<div class="stage-note-row">${escapeHtml(divNote)}</div>` : ''}
      </div>
    `;
    return;
  }

  const mTrend = d.monthly_trend || [];
  const currentMonth =
    d.revenue_latest_month || (mTrend.length ? parseInt(String(mTrend[0].data_ym || '').slice(-2), 10) || 6 : 6);
  const revYearLabel = d.revenue_latest_year ? `${d.revenue_latest_year} 年 · ` : '';
  const estRev = d.est_annual_revenue || 0;
  const ytdRev = d.revenue_ytd || (currentMonth > 0 ? (estRev / 12) * currentMonth : estRev);
  const estMethodMap = {
    full_year_actual: '全年度實績 (已達 12 月)',
    seasonal_adjusted: d.seasonal_ytd_share
      ? `季節性加權 (去年同期累計佔 ${(d.seasonal_ytd_share * 100).toFixed(1)}%)`
      : '季節性加權',
    linear_run_rate: '線性年化推估',
  };
  const estMethodText = estMethodMap[d.revenue_est_method] || '線性年化推估';

  const avgMargin = d.avg_net_margin || 0;
  const estAnnualNi = d.est_annual_net_income || 0;
  const estAnnualNiAdj = d.est_annual_net_income_adjusted ?? estAnnualNi;
  const estQuarterlyNi = estAnnualNi / 4;
  const quartersUsed = d.quarters_used || 4;
  const marginSource = d.margin_source || 'income_statement';

  const shares = d.shares_outstanding || 0;
  const knownQuarters = d.known_quarters || 0;
  const knownSourceLabel =
    d.known_quarters_source === 'manual'
      ? '手動指定'
      : d.known_quarters_source === 'auto_income'
      ? '自動帶入損益表'
      : '';
  const knownEpsSum = Array.isArray(d.known_quarters_eps)
    ? d.known_quarters_eps.reduce((acc, v) => acc + (Number(v) || 0), 0)
    : null;
  const prefShares = Number(d.company_history?.preferred_shares || 0);
  const epsCY = d.eps_this_year || 0;

  const growthRate = d.revenue_growth_rate || 0;
  const geoMeanGrowth = d.geo_mean_growth ?? growthRate;
  const latestMonthYoyDec =
    d.latest_month_yoy != null
      ? Number(d.latest_month_yoy)
      : mTrend.length
      ? (parseFloat(mTrend[0].rev_yoy_pct) || 0) / 100
      : 0;
  const growthWindowLabel =
    d.growth_window_label || `近 ${d.growth_months_used || Math.min(6, mTrend.length) || 6} 個月`;

  const estNextNi = d.est_next_net_income || estAnnualNiAdj * (1 + growthRate);
  const epsNY = d.eps_next_year || 0;

  const peTable = d.pe_table || [];
  const peHighs = peTable.map((r) => r.pe_high || 0).filter((v) => v > 0);
  const peLows = peTable.map((r) => r.pe_low || 0).filter((v) => v > 0);
  const peHighAvg = peHighs.length ? peHighs.reduce((a, b) => a + b, 0) / peHighs.length : 0;
  const peLowAvg = peLows.length ? peLows.reduce((a, b) => a + b, 0) / peLows.length : 0;
  const peHighLast = peHighs.length ? peHighs[peHighs.length - 1] : 0;
  const peLowLast = peLows.length ? peLows[peLows.length - 1] : 0;
  const peGrowth = d.pe_growth || 0;
  const epsGrowth = d.eps_growth || 0;
  const step61Note = d.pe_eps_growth_note || '';
  const step61IsWarn = d.pe_eps_growth_status === 'warning';

  const con = d.price_range_conservative || {};
  const sta = d.price_range_static_pe || {};

  const curPrice = d.price_current || 0;
  const cashDiv = d.cash_div || 0;
  const rrCon = d.rr_conservative || {};
  const rrSta = d.rr_static_pe || {};
  const winScenario = d.winning_scenario === 'static_pe' ? 'static_pe' : 'conservative';
  const winRr = d.rr_winning || (winScenario === 'static_pe' ? rrSta : rrCon);
  const winScenarioLabel = winScenario === 'static_pe' ? '近一年不動' : '保守均值';
  const refPrice = winRr.ref_price != null ? winRr.ref_price : curPrice - cashDiv;
  const upside = winRr.upside != null ? winRr.upside : 0;
  const downside = winRr.downside != null ? winRr.downside : 0;
  const bestRR = d.best_risk_reward || 0;
  const cls = d.classification || {};
  const divNote = d.dividend_status_label || (d.is_already_ex_div ? '已除息年度，參考價不重複扣息' : '');

  container.innerHTML = `
    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">01</span>
        <span class="stage-target-var">R̂_cy</span>
      </div>
      <div class="stage-title">預估全年營收</div>
      <div class="formula-box">${
        d.revenue_est_method === 'seasonal_adjusted' ? 'R̂_cy = 0.7×(R_ytd / w_hist) + 0.3×(R_ytd/M×12)' : 'R̂_cy = (R_ytd / M) × 12'
      }</div>
      <div class="var-grid">
        <div class="var-row">
          <span class="var-name"><span class="var-symbol">R_ytd</span>累計營收 (${revYearLabel}${d.revenue_latest_ym || ''})</span>
          <span class="var-val">${(ytdRev / 1e5).toFixed(2)} 億元</span>
        </div>
        <div class="var-row">
          <span class="var-name"><span class="var-symbol">M</span>累計月數</span>
          <span class="var-val">${currentMonth} 個月 · ${estMethodText}</span>
        </div>
        <div class="var-row">
          <span class="var-name"><span class="var-symbol">R̂_cy</span>預估全年營收</span>
          <span class="var-val highlight">${(estRev / 1e5).toFixed(2)} 億元</span>
        </div>
      </div>
    </div>

    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">02</span>
        <span class="stage-target-var">NÎ_cy</span>
      </div>
      <div class="stage-title">預估年度稅後淨利</div>
      <div class="formula-box">NÎ_cy = R̂_cy × NM̄ (NM̄ = 1/N ∑(NI_i / R_i))</div>
      <div class="var-grid">
        <div class="var-row"><span class="var-name"><span class="var-symbol">N</span>採計季數</span><span class="var-val">近 ${quartersUsed} 季</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">NM̄</span>平均稅後淨利率</span><span class="var-val">${pct(avgMargin)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">NÎ_cy</span>預估年度淨利</span><span class="var-val highlight">${(estAnnualNi / 1e5).toFixed(2)} 億元</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">NÎ_q</span>預估單季淨利</span><span class="var-val">${(estQuarterlyNi / 1e5).toFixed(2)} 億元</span></div>
      </div>
    </div>

    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">03</span>
        <span class="stage-target-var">ÊPS_cy</span>
      </div>
      <div class="stage-title">預估今年每股盈餘</div>
      <div class="formula-box">${knownQuarters > 0 ? 'ÊPS_cy = ∑EPS_k + (NÎ_q × 1000 / S) × (4 - k)' : 'ÊPS_cy = (NÎ_cy × 1000) / S'}</div>
      <div class="var-grid">
        <div class="var-row"><span class="var-name"><span class="var-symbol">S</span>流通股數</span><span class="var-val">${(shares / 1e8).toFixed(2)} 億股</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">k</span>已公告季數</span><span class="var-val">${knownQuarters} 季${knownSourceLabel ? ` (${knownSourceLabel})` : ''}</span></div>
        ${
          knownQuarters > 0 && knownEpsSum != null
            ? `<div class="var-row"><span class="var-name"><span class="var-symbol">∑EPS_k</span>已公告累計 EPS</span><span class="var-val">${fmt(knownEpsSum)} 元</span></div>`
            : `<div class="var-row"><span class="var-name"><span class="var-symbol">Mode</span>推算模式</span><span class="var-val">${marginSource === 'income_statement' ? '損益表推估' : marginSource === 'scenario_override' ? '情境參數覆寫' : '市場倍數推估'}</span></div>`
        }
        <div class="var-row"><span class="var-name"><span class="var-symbol">ÊPS_cy</span>今年預估 EPS</span><span class="var-val highlight">${fmt(epsCY)} 元</span></div>
      </div>
      ${
        prefShares > 0
          ? `<div class="stage-note-row warn">注意：流通在外含特別股 ${(prefShares / 1e4).toFixed(0)} 萬股，普通股盈餘須考量特別股股利分配</div>`
          : ''
      }
    </div>

    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">04</span>
        <span class="stage-target-var">g</span>
      </div>
      <div class="stage-title">預估明年營收成長率</div>
      <div class="formula-box">g = min( ∏(1 + g_j)^(1/m) - 1, g_latest )</div>
      <div class="var-grid">
        <div class="var-row"><span class="var-name"><span class="var-symbol">區間</span>採計窗口</span><span class="var-val">${escapeHtml(growthWindowLabel)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">g_geo</span>幾何平均年增率</span><span class="var-val">${pct(geoMeanGrowth)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">g_latest</span>最新單月 YoY</span><span class="var-val">${pct(latestMonthYoyDec)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">g</span>保守成長率</span><span class="var-val highlight">${pct(growthRate)}</span></div>
      </div>
    </div>

    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">05</span>
        <span class="stage-target-var">ÊPS_ny</span>
      </div>
      <div class="stage-title">預估明年淨利與 EPS</div>
      <div class="formula-box">NÎ_ny = NÎ_cy_adj × (1 + g), ÊPS_ny = (NÎ_ny × 1000) / S</div>
      <div class="var-grid">
        <div class="var-row"><span class="var-name"><span class="var-symbol">NÎ_cy_adj</span>銜接今年稅後淨利</span><span class="var-val">${(estAnnualNiAdj / 1e5).toFixed(2)} 億元</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">1 + g</span>成長乘數</span><span class="var-val">${(1 + growthRate).toFixed(4)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">NÎ_ny</span>預估明年淨利</span><span class="var-val">${(estNextNi / 1e5).toFixed(2)} 億元</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">ÊPS_ny</span>明年預估 EPS</span><span class="var-val highlight">${fmt(epsNY)} 元</span></div>
      </div>
    </div>

    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">06</span>
        <span class="stage-target-var">PE_range</span>
      </div>
      <div class="stage-title">歷史本益比區間統計</div>
      <div class="formula-box">PE_high = P_high / EPS, PE_low = P_low / EPS</div>
      <div class="var-grid">
        <div class="var-row"><span class="var-name"><span class="var-symbol">PĒ_high</span>歷史平均最高 PE</span><span class="var-val">${fmt(peHighAvg)} 倍</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">PĒ_low</span>歷史平均最低 PE</span><span class="var-val">${fmt(peLowAvg)} 倍</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">PE_last</span>近一年 PE 區間</span><span class="var-val">${fmt(peLowLast)} ~ ${fmt(peHighLast)} 倍</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">Δ_pe / Δ_eps</span>PE / EPS 動能</span><span class="var-val">${pct(peGrowth)} / ${pct(epsGrowth)}</span></div>
      </div>
      ${step61Note ? `<div class="stage-note-row${step61IsWarn ? ' warn' : ''}">${escapeHtml(step61Note)}</div>` : ''}
    </div>

    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">07</span>
        <span class="stage-target-var">[P_lower, P_upper]</span>
      </div>
      <div class="stage-title">預估明年合理股價區間</div>
      <div class="formula-box">P_upper = PE_high_ref × ÊPS_ny, P_lower = PE_low_ref × ÊPS_ny</div>
      <div class="var-grid">
        <div class="var-row"><span class="var-name"><span class="var-symbol">假設 A</span>保守均值區間</span><span class="var-val highlight">${cur(con.price_lower)} ~ ${cur(con.price_upper)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">假設 B</span>近一年基準區間</span><span class="var-val highlight">${cur(sta.price_lower)} ~ ${cur(sta.price_upper)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">ÊPS_ny</span>計算基礎</span><span class="var-val">${fmt(epsNY)} 元</span></div>
      </div>
    </div>

    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">08</span>
        <span class="stage-target-var">RR</span>
      </div>
      <div class="stage-title">盈虧比與評級分類</div>
      <div class="formula-box">P_ref = P_cur - CashDiv, RR = Upside / Downside</div>
      <div class="var-grid">
        <div class="var-row"><span class="var-name"><span class="var-symbol">P_cur (Div)</span>目前股價 (現金股利)</span><span class="var-val">${cur(curPrice)} (${cur(cashDiv)})</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">P_ref</span>扣除股利參考價</span><span class="var-val">${cur(refPrice)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">Up / Down</span>上行空間 / 下行空間 (${winScenarioLabel})</span><span class="var-val">${pct(upside)} / ${pct(downside)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">RR</span>最佳盈虧比</span><span class="var-val highlight">${fmt(bestRR)} (${cls.label || '—'})</span></div>
      </div>
      ${divNote ? `<div class="stage-note-row">${escapeHtml(divNote)}</div>` : ''}
    </div>
  `;
}

function renderLeverageBreakdownSection(levObj, ind) {
  const lev = levObj || {};
  const ctx = lev.context_changes || {};
  const setHtml = (id, html) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
  };
  const setText = (id, txt) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };

  const dol = lev.dol != null && Number.isFinite(Number(lev.dol)) ? Number(lev.dol) : (ind?.company_dol != null ? Number(ind.company_dol) : null);
  const dfl = lev.dfl != null && Number.isFinite(Number(lev.dfl)) ? Number(lev.dfl) : (ind?.company_dfl != null ? Number(ind.company_dfl) : null);
  const dtl = lev.dtl != null && Number.isFinite(Number(lev.dtl)) ? Number(lev.dtl) : (ind?.company_dtl != null ? Number(ind.company_dtl) : null);

  const dolMed = lev.dol_peer_median ?? ind?.industry_dol_median;
  const dolMean = lev.dol_peer_mean ?? ind?.industry_dol_mean;
  const dflMed = lev.dfl_peer_median ?? ind?.industry_dfl_median;
  const dflMean = lev.dfl_peer_mean ?? ind?.industry_dfl_mean;
  const dtlMed = lev.dtl_peer_median ?? ind?.industry_dtl_median;
  const dtlMean = lev.dtl_peer_mean ?? ind?.industry_dtl_mean;

  const fmtLevNode = (val, naLbl) => {
    if (val != null) return `${Number(val).toFixed(2)}x`;
    const reason = naLbl || '資料不足或基期為負，不適用彈性計算';
    return `<span class="cm-na-sm" title="${escapeHtml(reason)}">N/A</span>`;
  };
  const fmtPeerStats = (med, mean) => {
    if (med == null || !Number.isFinite(Number(med))) return '同業中位 —';
    const meanPart = mean != null && Number.isFinite(Number(mean)) ? ` · 均 ${Number(mean).toFixed(2)}x` : '';
    return `同業中位 ${Number(med).toFixed(2)}x${meanPart}`;
  };

  setHtml('lv-dtl', fmtLevNode(dtl, lev.dtl_na_label));
  setHtml('lv-dol', fmtLevNode(dol, lev.dol_na_label));
  setHtml('lv-dfl', fmtLevNode(dfl, lev.dfl_na_label));
  setText('lv-peer-dtl', fmtPeerStats(dtlMed, dtlMean));
  setText('lv-peer-dol', fmtPeerStats(dolMed, dolMean));
  setText('lv-peer-dfl', fmtPeerStats(dflMed, dflMean));

  const fmtDiffBillion = (kVal) => {
    if (kVal == null || !Number.isFinite(Number(kVal))) return '—';
    const b = Number(kVal) / 1e5;
    return `${b > 0 ? '+' : ''}${b.toFixed(2)} 億`;
  };
  const fmtPctChange = (curr, prev, label) => {
    if (curr == null || prev == null || !Number.isFinite(Number(curr)) || !Number.isFinite(Number(prev)) || Number(prev) <= 0) {
      return `${label}：基期不適用`;
    }
    const pct = ((Number(curr) - Number(prev)) / Number(prev)) * 100;
    return `${label} ${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;
  };

  const setDiffNode = (id, kVal) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = fmtDiffBillion(kVal);
    el.classList.toggle('lv-pos', kVal != null && Number(kVal) > 0);
    el.classList.toggle('lv-neg', kVal != null && Number(kVal) < 0);
  };

  setDiffNode('lv-drev', ctx.rev_diff);
  setDiffNode('lv-debit', ctx.ebit_diff);
  setDiffNode('lv-debt', ctx.ebt_diff);
  setText('lv-rev-pct', fmtPctChange(ctx.rev_curr, ctx.rev_prev, '年增變動'));
  setText('lv-ebit-pct', fmtPctChange(ctx.ebit_curr, ctx.ebit_prev, '年增變動'));
  setText('lv-ebt-pct', fmtPctChange(ctx.ebt_curr, ctx.ebt_prev, '年增變動'));

  let driverText = '無法判定';
  let driverSub = '需同時具備有效 DOL 與 DFL';
  let badgeText = '4Q vs 前4Q · 資料不足';
  let summaryText = lev.dtl_na_label || lev.dol_na_label || lev.dfl_na_label || '目前財報季數或基期盈餘條件不足，無法拆解總槓桿倍數。';

  if (dol != null && dfl != null) {
    const absDol = Math.abs(dol);
    const absDfl = Math.abs(dfl);
    const diffRatio = Math.abs(absDol - absDfl);
    if (diffRatio < 0.25) {
      driverText = '均衡放大';
      driverSub = '營運與財務端接近';
      badgeText = '均衡型槓桿 · 4Q vs 前4Q';
    } else if (absDol > absDfl) {
      driverText = '營運槓桿主導';
      driverSub = `|DOL| ${absDol.toFixed(2)}x > |DFL| ${absDfl.toFixed(2)}x`;
      badgeText = '營運端主導 · 4Q vs 前4Q';
    } else {
      driverText = '財務槓桿主導';
      driverSub = `|DFL| ${absDfl.toFixed(2)}x > |DOL| ${absDol.toFixed(2)}x`;
      badgeText = '財務端主導 · 4Q vs 前4Q';
    }

    const dtlCmp =
      dtl != null && dtlMed != null
        ? `（${dtl <= Number(dtlMed) ? '低於或持平' : '高於'}同業中位 ${Number(dtlMed).toFixed(2)}x）`
        : '';
    const dtlValTxt = dtl != null ? `${dtl.toFixed(2)}x` : 'N/A';
    const dolCmp =
      dolMed != null ? `，DOL ${dol >= Number(dolMed) ? '高於' : '低於'}同業中位 ${Number(dolMed).toFixed(2)}x` : '';
    const dflCmp =
      dflMed != null ? `，DFL ${dfl <= Number(dflMed) ? '較同業穩健' : '高於同業中位'}（中位 ${Number(dflMed).toFixed(2)}x）` : '';

    summaryText = `營收每變動 1%，稅前淨利約變動 ${dtlValTxt}${dtlCmp}；本企業屬「${driverText}」${dolCmp}${dflCmp}。`;
  }

  setText('lv-driver', driverText);
  setText('lv-driver-sub', driverSub);
  setText('lv-driver-badge', badgeText);

  const sumEl = document.getElementById('lv-compare-summary');
  if (sumEl) {
    sumEl.textContent = summaryText;
    sumEl.classList.toggle('hidden', !summaryText);
  }
}

let lastDistTrackContainerW = 0;
let distTrackResizeTimer = null;
function scheduleDistTrackRelayout() {
  if (typeof currentValuationData === 'undefined' || !currentValuationData) return;
  const host = document.getElementById('card-peer-benchmarks');
  const w = host ? host.clientWidth : (typeof window !== 'undefined' ? window.innerWidth : 0);
  if (w <= 0 || Math.abs(w - lastDistTrackContainerW) < 12) return;
  clearTimeout(distTrackResizeTimer);
  distTrackResizeTimer = setTimeout(() => {
    const hostNow = document.getElementById('card-peer-benchmarks');
    lastDistTrackContainerW = hostNow ? hostNow.clientWidth : (typeof window !== 'undefined' ? window.innerWidth : 0);
    if (currentValuationData && typeof renderResult === 'function') {
      renderResult(currentValuationData);
    }
  }, 80);
}
if (typeof window !== 'undefined') {
  window.addEventListener('resize', scheduleDistTrackRelayout);
  if (typeof ResizeObserver === 'function') {
    const bmHost = document.getElementById('card-peer-benchmarks');
    if (bmHost) {
      lastDistTrackContainerW = bmHost.clientWidth || 0;
      const ro = new ResizeObserver(() => scheduleDistTrackRelayout());
      ro.observe(bmHost);
    }
  }
}


