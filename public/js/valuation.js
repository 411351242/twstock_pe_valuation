/* ─── 估值主結果渲染、圖表引擎、階段公式與情境敏感度試算 ─── */

function renderResult(d) {
  currentValuationData = d;
  if (typeof updateWatchlistButtonState === 'function') {
    updateWatchlistButtonState();
  }

  const fmt = (v, dp = 2) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(dp));
  const cur = (v) => (v == null || isNaN(v) ? '—' : `$${Number(v).toFixed(1)}`);

  document.getElementById('m-eps-cy').textContent = fmt(d.eps_this_year);
  document.getElementById('m-eps-ny').textContent = fmt(d.eps_next_year);
  document.getElementById('m-price-cur').textContent = cur(d.price_current);
  document.getElementById('m-rr-best').textContent = fmt(d.best_risk_reward);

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
  const specSec4 = d.spec_evaluation?.section4_industry_comparison || {};
  renderDistributionBenchmarkTrack('gross_margin', dists.gross_margin, ind.company_gross_margin, ind.industry_gross_margin_mean, ind.industry_gross_margin_median, '%', true);
  renderDistributionBenchmarkTrack('op_expense_ratio', dists.op_expense_ratio, ind.company_op_expense_ratio, ind.industry_op_expense_ratio_mean, ind.industry_op_expense_ratio_median, '%', false);
  renderDistributionBenchmarkTrack('op_conversion_rate', dists.op_conversion_rate, ind.company_op_conversion_rate, ind.industry_op_conversion_rate_mean, ind.industry_op_conversion_rate_median, '%', true);
  renderDistributionBenchmarkTrack('net_margin', dists.net_margin, ind.company_net_margin, ind.industry_net_margin_mean ?? ind.industry_net_margin, ind.industry_net_margin_median ?? ind.industry_net_margin, '%', true);
  renderDistributionBenchmarkTrack('roe', dists.roe, ind.company_roe, ind.industry_roe_mean ?? ind.industry_roe, ind.industry_roe_median ?? ind.industry_roe, '%', true);
  renderDistributionBenchmarkTrack('cfo_ratio', dists.cfo_ratio, ind.company_cfo_ratio, ind.industry_cfo_ratio_mean ?? ind.industry_cfo_ratio, ind.industry_cfo_ratio_median ?? ind.industry_cfo_ratio, '%', true);

  const bmRdNoteEl = document.getElementById('bm-rd-note');
  if (bmRdNoteEl) {
    const rdComp = specSec4.rd_delta_comparison;
    const profitRows = specSec4.profitability_and_expense || [];
    const nonOpRow = profitRows.find((r) => r.key === 'non_op_ratio');
    const parts = [];
    if (rdComp) {
      const coRd = rdComp.company_rd_ratio_curr != null ? `${Number(rdComp.company_rd_ratio_curr).toFixed(2)}%` : 'N/A';
      const peerRd = rdComp.peer_rd_ratio_median != null ? `${Number(rdComp.peer_rd_ratio_median).toFixed(2)}%` : '—';
      const rdDelta = rdComp.company_rd_ratio_delta_pct != null ? `${rdComp.company_rd_ratio_delta_pct >= 0 ? '+' : ''}${Number(rdComp.company_rd_ratio_delta_pct).toFixed(1)}%` : (rdComp.company_na_label || 'N/A');
      parts.push(`<span>研發率 <b>${coRd}</b> (同業中位 ${peerRd}) · 增量 <b>${rdDelta}</b></span>`);
    }
    if (nonOpRow) {
      parts.push(`<span>業外佔比 <b>${nonOpRow.company_display}</b> (同業中位 ${Number(nonOpRow.peer_median).toFixed(2)}%)</span>`);
    }
    bmRdNoteEl.innerHTML = parts.join('<span class="bm-rd-sep" aria-hidden="true"> · </span>');
    bmRdNoteEl.classList.toggle('hidden', parts.length === 0);
  }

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

  const isPbMode = d.valuation_mode === 'PB';
  const riverRows = (isPbMode && d.pb_table ? d.pb_table : d.pe_table) || [];
  const riverTitle = document.getElementById('chart-river-title');
  if (riverTitle) {
    const baseRiver = isPbMode ? '歷史淨值比 (P/B) 河流圖' : '歷史本益比河流圖';
    if (riverRows.length >= 2) {
      const yFirst = riverRows[0].year;
      const yLast = riverRows[riverRows.length - 1].year;
      riverTitle.textContent = `${baseRiver} (${yFirst}–${yLast} · ${riverRows.length} 年)`;
    } else if (riverRows.length === 1) {
      riverTitle.textContent = `${baseRiver} (${riverRows[0].year})`;
    } else {
      riverTitle.textContent = baseRiver;
    }
  }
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
  renderPriceBar('con', con.price_lower, con.price_upper, pc);
  renderPriceBar('sta', sta.price_lower, sta.price_upper, pc);

  renderGauge(d.best_risk_reward);

  const cls = d.classification || {};
  const badge = document.getElementById('classification-badge');
  badge.className = `badge tier-${cls.tier || 0}`;
  badge.textContent = isPbMode
    ? `P/B 淨值模式 · 淨值 $${fmt(d.nav_per_share)} · PB ${fmt(d.pb_current)}x · ${cls.label || '—'}`
    : cls.label || '—';

  const mopsBadge = document.getElementById('mops-source-badge');
  if (mopsBadge) {
    if (fe.mops_data_status === 'real_mops') {
      mopsBadge.innerHTML = `<span style="color:var(--emerald); font-weight:600;">MOPS iXBRL 季報 (${fe.mops_quarters_count || 0} 季)</span>`;
    } else {
      mopsBadge.innerHTML = `<span style="color:var(--orange-lite); font-weight:600;">TWSE 推估補值</span> <button type="button" class="btn-secondary btn-compact" onclick="syncActiveStockData()" style="margin-left:8px;">抓取 MOPS 財報</button>`;
    }
  }

  renderChecklist(fe.checklist || [], d);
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
  if (downside > 0.001) {
    rr = upside > 0 ? upside / downside : 0;
  } else {
    rr = upside > 0 ? Math.max(1.0, upside * 15.0) : 0;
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
                      cell.riskReward >= 2 ? 'var(--emerald)' : 'var(--text-soft)'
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
                      cell.riskReward >= 2 ? 'var(--emerald)' : 'var(--text-soft)'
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
  if (!scenarioState) return;
  const verifyBox = document.getElementById('scenario-server-verify');
  if (verifyBox) {
    verifyBox.classList.remove('hidden');
    verifyBox.textContent = '複驗計算中...';
  }

  const c = scenarioState.current;
  if (typeof isOfflineSnapshotMode === 'function' && isOfflineSnapshotMode()) {
    const outcome =
      scenarioState.mode === 'PB'
        ? calcScenarioOutcome(scenarioState, c.roePct, c.payoutPct)
        : calcScenarioOutcome(scenarioState, c.growthPct, c.marginPct);
    if (verifyBox) {
      verifyBox.innerHTML = `離線快照試算：保守區間 <strong>$${Number(outcome.priceLower || 0).toFixed(1)} ~ $${Number(
        outcome.priceUpper || 0
      ).toFixed(1)}</strong> · 盈虧比 <strong>${Number(outcome.riskReward || 0).toFixed(2)}x</strong>（連線自架後端可執行完整重算複驗）`;
    }
    return;
  }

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
    const con = vd.price_range_conservative || {};
    const cls = vd.classification || {};
    if (verifyBox) {
      verifyBox.innerHTML = `後端複驗：保守區間 <strong>$${Number(con.price_lower || 0).toFixed(1)} ~ $${Number(
        con.price_upper || 0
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
  if (metricKey === 'rd_ratio' || metricKey === 'dol') {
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
  const sparseEl = document.getElementById('dist-sparse-note');

  if (!dist || !dist.bins || !dist.bins.length) {
    if (titleEl) titleEl.textContent = `${ind.industry_name || '同業'} · 指標分布`;
    if (compEl) compEl.textContent = '—';
    if (meanEl) meanEl.textContent = '—';
    if (medEl) medEl.textContent = '—';
    if (rankEl) rankEl.textContent = '—';
    if (sparseEl) sparseEl.classList.add('hidden');
    return;
  }

  const indName = ind.industry_name || '同產業';
  if (titleEl) titleEl.textContent = `${indName} · ${dist.label}分布`;

  const isSuperior =
    dist.company_value != null
      ? dist.higher_is_better
        ? dist.company_value >= dist.median
        : dist.company_value <= dist.median
      : null;

  if (compEl) {
    compEl.textContent =
      dist.company_value != null
        ? `${d.stock_id || '本企業'} ${formatDistMetricVal(dist.company_value, key, dist.unit)}`
        : '—';
    compEl.style.color =
      isSuperior === true ? 'var(--emerald)' : isSuperior === false ? 'var(--rose)' : 'var(--orange-lite)';
  }
  if (meanEl) meanEl.textContent = formatDistMetricVal(dist.mean, key, dist.unit);
  if (medEl) medEl.textContent = formatDistMetricVal(dist.median, key, dist.unit);
  if (rankEl) {
    rankEl.textContent =
      dist.company_rank != null
        ? `${dist.company_rank}/${dist.sample_count}名 · PR${dist.company_percentile}`
        : `${dist.sample_count} 檔`;
  }

  if (sparseEl) {
    if (dist.is_sparse) {
      sparseEl.textContent = `註：目前僅 ${dist.sample_count} / ${dist.total_peers} 檔同業完成 MOPS 季報同步，執行全市場同步後將補齊完整同業分布。`;
      sparseEl.classList.remove('hidden');
    } else {
      sparseEl.textContent = '';
      sparseEl.classList.add('hidden');
    }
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
  const bgColors = bins.map((b) => {
    if (b.has_company) {
      return isSuperior === false ? 'rgba(239, 68, 68, 0.84)' : 'rgba(249, 115, 22, 0.9)';
    }
    return 'rgba(249, 115, 22, 0.24)';
  });
  const borderColors = bins.map((b) => {
    if (b.has_company) {
      return isSuperior === false ? '#ef4444' : '#fb923c';
    }
    return 'rgba(249, 115, 22, 0.52)';
  });

  const markers = [];
  if (dist.threshold_bin_index != null) {
    markers.push({
      binIndex: dist.threshold_bin_index,
      label: dist.threshold_label || '門檻',
      color: '#a1a1aa',
      dash: [3, 3],
      lineWidth: 1.2,
    });
  }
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
      color: '#f4f4f5',
      dash: [2, 2],
      lineWidth: 1.6,
    });
  }
  if (dist.company_marker_index != null && dist.company_value != null) {
    markers.push({
      binIndex: dist.company_marker_index,
      label: `${d.stock_id || '本企業'} ${formatDistMetricVal(dist.company_value, key, dist.unit)}`,
      color: isSuperior === false ? '#f87171' : '#22c55e',
      dash: [],
      lineWidth: 2,
      isPin: true,
    });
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
    plugins: [createDistMarkersPlugin(markers)],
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
          ticks: { color: '#a1a1aa', font: { size: 10 }, maxRotation: 25, minRotation: 0 },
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

  const isPbMode = d.valuation_mode === 'PB';
  const peTable = (isPbMode && d.pb_table ? d.pb_table : d.pe_table) || [];
  const years = peTable.map((r) => String(r.year));
  const priceHighs = peTable.map((r) => r.price_high || 0);
  const priceLows = peTable.map((r) => r.price_low || 0);
  const currentPrice = d.price_current || 0;

  if (chartPERiver) {
    try {
      chartPERiver.destroy();
    } catch (e) {}
  }
  const ctxPE = document.getElementById('chart-pe-river').getContext('2d');
  chartPERiver = new Chart(ctxPE, {
    type: 'line',
    data: {
      labels: years.length ? years : ['年度'],
      datasets: [
        {
          label: isPbMode ? '昂貴 P/B 通道' : '昂貴本益比通道',
          data: priceHighs.length ? priceHighs : [currentPrice * 1.1],
          borderColor: '#ef4444',
          backgroundColor: 'rgba(239,68,68,0.1)',
          fill: false,
          tension: 0.3,
        },
        {
          label: isPbMode ? '便宜 P/B 通道' : '便宜本益比通道',
          data: priceLows.length ? priceLows : [currentPrice * 0.8],
          borderColor: '#22c55e',
          backgroundColor: 'rgba(34,197,94,0.1)',
          fill: false,
          tension: 0.3,
        },
        {
          label: '目前股價',
          data: (years.length ? years : ['年度']).map(() => currentPrice),
          borderColor: '#f97316',
          borderDash: [6, 6],
          pointStyle: 'circle',
          pointRadius: 5,
          fill: false,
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
            label: (ctx) => `${ctx.dataset.label}: $${numFmt(ctx.raw, 1)} 元`,
          },
        },
      },
      scales: {
        y: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          title: { display: true, text: '股價 (元)', color: '#a1a1aa' },
          ticks: { color: '#a1a1aa', callback: (v) => `$${numFmt(v, 0)}` },
        },
        x: { grid: { display: false }, ticks: { color: '#a1a1aa' } },
      },
    },
  });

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
          backgroundColor: 'rgba(249,115,22,0.72)',
          borderRadius: 4,
          yAxisID: 'y',
        },
        {
          type: 'line',
          label: '營收年增率 (%)',
          data: mYoYs.length ? mYoYs : [0],
          borderColor: '#22c55e',
          backgroundColor: '#22c55e',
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

  // EPS 歷史與預估（排除與「今年預估」重複的當年度列；PB 模式亦僅取真實 EPS，不以淨值充當 EPS）
  const currentYear = new Date().getFullYear();
  const epsSourceRows = isPbMode && d.pb_table ? d.pb_table : (d.pe_table || []);
  const peRawForEps = epsSourceRows.filter(
    (r) => Number(r.year) < currentYear && r.eps != null && Number.isFinite(Number(r.eps))
  );
  const epsYears = peRawForEps.map((r) => String(r.year));
  const epsVals = peRawForEps.map((r) => Number(r.eps));
  if (d.eps_this_year != null && Number.isFinite(Number(d.eps_this_year))) {
    epsYears.push(`${currentYear} (預估)`);
    epsVals.push(Number(d.eps_this_year));
  }
  if (d.eps_next_year != null && Number.isFinite(Number(d.eps_next_year))) {
    epsYears.push(`${currentYear + 1} (預估)`);
    epsVals.push(Number(d.eps_next_year));
  }

  const epsTitleEl = document.getElementById('chart-eps-title');
  if (epsTitleEl) {
    if (peRawForEps.length) {
      epsTitleEl.textContent = `EPS 歷史與預估 (${peRawForEps[0].year}–${currentYear + 1})`;
    } else {
      epsTitleEl.textContent = `EPS 預估 (${currentYear}–${currentYear + 1})`;
    }
  }

  if (chartEPSTrend) {
    try {
      chartEPSTrend.destroy();
    } catch (e) {}
  }
  const ctxEPS = document.getElementById('chart-eps-trend').getContext('2d');
  chartEPSTrend = new Chart(ctxEPS, {
    type: 'bar',
    data: {
      labels: epsYears.length ? epsYears : ['今年 (預估)', '明年 (預估)'],
      datasets: [
        {
          label: '每股盈餘 EPS (元/股)',
          data: epsVals.length ? epsVals : [0, 0],
          backgroundColor: epsYears.map((y) =>
            String(y).includes('預') ? 'rgba(249,115,22,0.88)' : 'rgba(161,161,170,0.65)'
          ),
          borderRadius: 6,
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
              const labelText = String(ctx.label).includes('預') ? '預估 EPS' : '歷史 EPS';
              return `${labelText}: $${numFmt(ctx.raw, 2)} 元/股`;
            },
          },
        },
      },
      scales: {
        y: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          title: { display: true, text: 'EPS (元/股)', color: '#a1a1aa' },
          ticks: { color: '#a1a1aa', callback: (v) => `$${numFmt(v, 1)}` },
        },
        x: { grid: { display: false }, ticks: { color: '#a1a1aa' } },
      },
    },
  });

  // 同業關鍵指標完整分布直方圖
  renderIndustryDistributionChart(d, activeDistMetric);
}

function drawCanvasPERiver(d) {
  const cvs = document.getElementById('chart-pe-river');
  if (!cvs) return;
  const ctx = cvs.getContext('2d');
  cvs.width = cvs.parentElement.clientWidth || 400;
  cvs.height = 200;
  ctx.clearRect(0, 0, cvs.width, cvs.height);

  const peTable = (d.valuation_mode === 'PB' && d.pb_table ? d.pb_table : d.pe_table) || [];
  const highs = peTable.map((r) => r.price_high || d.price_current * 1.2);
  const lows = peTable.map((r) => r.price_low || d.price_current * 0.8);
  const cur = d.price_current || 100;
  const maxV = Math.max(...highs, cur) * 1.1;
  const minV = Math.min(...lows, cur) * 0.9;

  const w = cvs.width,
    h = cvs.height,
    padding = 40;
  const getY = (v) => h - padding - ((v - minV) / (maxV - minV || 1)) * (h - 2 * padding);
  const getX = (i) => padding + (i / Math.max(1, highs.length - 1)) * (w - 2 * padding);

  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 3;
  ctx.beginPath();
  highs.forEach((v, i) => {
    const x = getX(i),
      y = getY(v);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.strokeStyle = '#22c55e';
  ctx.lineWidth = 3;
  ctx.beginPath();
  lows.forEach((v, i) => {
    const x = getX(i),
      y = getY(v);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.strokeStyle = '#f97316';
  ctx.setLineDash([5, 5]);
  ctx.lineWidth = 2;
  ctx.beginPath();
  const curY = getY(cur);
  ctx.moveTo(padding, curY);
  ctx.lineTo(w - padding, curY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = '#fb923c';
  ctx.font = '12px Plus Jakarta Sans, sans-serif';
  ctx.fillText(`目前 $${cur.toFixed(1)}`, w - padding - 80, curY - 6);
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

  const curY = new Date().getFullYear();
  const labels = [`${curY}(預)`, `${curY + 1}(預)`];
  const vals = [d.eps_this_year || 0, d.eps_next_year || 0];
  const w = cvs.width,
    h = cvs.height,
    padding = 40;
  const maxE = Math.max(...vals, 10) * 1.2;
  const barW = 60;

  vals.forEach((v, i) => {
    const barH = (v / maxE) * (h - 2 * padding);
    const x = padding + 50 + i * 120;
    const y = h - padding - barH;
    ctx.fillStyle = i === 0 ? 'rgba(161,161,170,0.65)' : 'rgba(249,115,22,0.85)';
    ctx.fillRect(x, y, barW, barH);
    ctx.fillStyle = '#f4f4f5';
    ctx.font = '12px Plus Jakarta Sans, sans-serif';
    ctx.fillText(`$${v.toFixed(1)}`, x + 10, y - 6);
    ctx.fillText(labels[i], x + 5, h - padding + 16);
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
  bins.forEach((b, i) => {
    const bh = (b.count / maxC) * (h - 2 * pad);
    const x = pad + i * (bw + 4);
    const y = h - pad - bh;
    ctx.fillStyle = b.has_company ? '#f97316' : 'rgba(249,115,22,0.28)';
    ctx.fillRect(x, y, bw, bh);
  });
}

function renderDistributionBenchmarkTrack(key, dist, compFallback, meanFallback, medianFallback, unit, higherIsBetter = true) {
  const numsEl = document.getElementById(`bm-nums-${key}`);
  const trackEl = document.getElementById(`bm-track-${key}`);
  if (!trackEl) return;

  const rawComp = dist?.company_value ?? compFallback;
  const hasComp = rawComp != null && Number.isFinite(Number(rawComp));
  const cVal = hasComp ? Number(rawComp) : null;
  const meanVal = dist?.mean ?? meanFallback ?? 0;
  const medVal = dist?.median ?? medianFallback ?? 0;
  const q1 = dist?.q1 ?? Math.min(meanVal, medVal);
  const q3 = dist?.q3 ?? Math.max(meanVal, medVal);
  const minVal = dist?.min ?? Math.min(cVal ?? medVal, meanVal, medVal, q1);
  const maxVal = dist?.max ?? Math.max(cVal ?? medVal, meanVal, medVal, q3);

  const isSuperior = cVal == null ? null : higherIsBetter ? cVal >= medVal : cVal <= medVal;

  if (numsEl) {
    const rankStr =
      dist?.company_rank != null
        ? ` · 第 ${dist.company_rank}/${dist.sample_count} 名 <span class="dist-pr-pill ${isSuperior ? 'superior' : 'inferior'}">PR ${dist.company_percentile}</span>`
        : '';
    const compText =
      cVal != null
        ? `<span style="color:${isSuperior ? 'var(--emerald)' : 'var(--rose)'};font-weight:700;">本企業 ${cVal.toFixed(1)}${unit}</span>`
        : `<span style="color:var(--text-muted);font-weight:700;">本企業 N/A</span>`;
    numsEl.innerHTML = `${compText} · 均 ${Number(meanVal).toFixed(1)}${unit} · 中位 ${Number(medVal).toFixed(1)}${unit}${rankStr}`;
  }

  // 建立兼顧中位數區間與極端值的可視刻度
  const iqr = Math.max(2, q3 - q1);
  let loBound = Math.max(minVal, q1 - 1.8 * iqr);
  let hiBound = Math.min(maxVal, q3 + 1.8 * iqr);
  loBound = Math.min(loBound, q1, meanVal, medVal, cVal ?? medVal);
  hiBound = Math.max(hiBound, q3, meanVal, medVal, cVal ?? medVal);
  if (Math.abs(hiBound - loBound) < 1) {
    loBound -= 5;
    hiBound += 5;
  }
  const pad = (hiBound - loBound) * 0.08;
  loBound -= pad;
  hiBound += pad;
  const span = hiBound - loBound || 1;
  const toPct = (v) => Math.max(2, Math.min(98, ((v - loBound) / span) * 100));

  const q1Pct = toPct(q1);
  const q3Pct = toPct(q3);
  const meanPct = toPct(meanVal);
  const medPct = toPct(medVal);
  const cPct = cVal != null ? toPct(cVal) : null;

  // 同業樣本點位置（依據 bins 內代表樣本與 bin 分布）
  const peerTicks = [];
  if (dist?.bins) {
    dist.bins.forEach((b) => {
      if (b.peers_sample && b.peers_sample.length) {
        b.peers_sample.forEach((p) => {
          peerTicks.push({ pct: toPct(p.value), title: `${p.stock_id} ${p.name}: ${p.value}${unit}` });
        });
      }
    });
  }

  trackEl.innerHTML = `
    <div class="dist-iqr-band" style="left:${q1Pct.toFixed(1)}%;width:${Math.max(2, q3Pct - q1Pct).toFixed(1)}%;" title="同業 P25~P75: ${q1.toFixed(1)}~${q3.toFixed(1)}${unit}"></div>
    ${peerTicks.map((pt) => `<span class="dist-peer-dot" style="left:${pt.pct.toFixed(1)}%;" title="${escapeHtml(pt.title)}"></span>`).join('')}
    <div class="dist-ref-line mean" style="left:${meanPct.toFixed(1)}%;" title="產業平均: ${Number(meanVal).toFixed(1)}${unit}">
      <span class="dist-ref-tag mean">均 ${Number(meanVal).toFixed(1)}</span>
    </div>
    <div class="dist-ref-line median" style="left:${medPct.toFixed(1)}%;" title="產業中位數: ${Number(medVal).toFixed(1)}${unit}">
      <span class="dist-ref-tag median">中位 ${Number(medVal).toFixed(1)}</span>
    </div>
    ${cPct != null ? `<div class="dist-company-pin ${isSuperior ? 'superior' : 'inferior'}" style="left:${cPct.toFixed(1)}%;" title="本企業: ${cVal.toFixed(1)}${unit}"></div>` : ''}
  `;
}

function renderPriceBar(key, lo, hi, cur) {
  const fmt = (v) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(1));
  const rangeTxtEl = document.getElementById(`lbl-${key}-range`);
  if (rangeTxtEl) rangeTxtEl.textContent = `${fmt(lo)} ~ ${fmt(hi)} 元`;

  if (!lo || !hi || !cur) return;

  const margin = (hi - lo) * 0.25 || 10;
  const vizMin = Math.max(0, lo - margin);
  const vizMax = hi + margin;
  const range = vizMax - vizMin || 1;

  const leftPct = Math.max(0, ((lo - vizMin) / range) * 100).toFixed(1);
  const widthPct = Math.min(100 - leftPct, Math.max(12, ((hi - lo) / range) * 100)).toFixed(1);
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
  const safe = (v) => (v == null || isNaN(v) || !isFinite(v) ? 0 : v);
  const val = Math.min(safe(rr), 6);
  const ratio = val / 6;
  const arc = document.getElementById('gauge-arc');
  if (arc) arc.style.strokeDashoffset = (251.3 * (1 - ratio)).toFixed(1);
  const rrEl = document.getElementById('g-rr-value');
  if (rrEl) {
    rrEl.textContent = rr == null || !isFinite(rr) ? '99.0' : Number(rr).toFixed(2);
    rrEl.style.color = val >= 3 ? 'var(--emerald)' : val >= 2 ? 'var(--orange-lite)' : 'var(--rose)';
  }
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
    const curPrice = d.price_current || 0;
    const cashDiv = d.cash_div || 0;
    const refPrice = rrCon.ref_price != null ? rrCon.ref_price : curPrice - cashDiv;
    const navCur = d.nav_per_share || 0;
    const navNext = d.nav_next_year || navCur;
    const bvpsGrowth = d.bvps_growth_rate || 0;
    const cls = d.classification || {};
    const navSrcLabel =
      d.nav_source === 'balance_sheet'
        ? 'TWSE 資產負債表淨值'
        : d.nav_source === 'mops_equity'
        ? 'MOPS 季報權益換算'
        : 'BWIBBU PB 反推';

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
          <div class="var-row"><span class="var-name"><span class="var-symbol">Up / Down</span>上檔 / 下檔空間</span><span class="var-val">${pct(rrCon.upside)} / ${pct(rrCon.downside)}</span></div>
          <div class="var-row"><span class="var-name"><span class="var-symbol">RR</span>最佳盈虧比</span><span class="var-val highlight">${fmt(d.best_risk_reward)} (${cls.label || '—'})</span></div>
        </div>
      </div>
    `;
    return;
  }

  const mTrend = d.monthly_trend || [];
  const currentMonth =
    d.revenue_latest_month || (mTrend.length ? parseInt(String(mTrend[0].data_ym || '').slice(-2), 10) || 6 : 6);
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
  const estQuarterlyNi = estAnnualNi / 4;
  const quartersUsed = d.quarters_used || 4;
  const marginSource = d.margin_source || 'income_statement';

  const shares = d.shares_outstanding || 0;
  const knownQuarters = d.known_quarters || 0;
  const epsCY = d.eps_this_year || 0;

  const growthRate = d.revenue_growth_rate || 0;
  const latestYoY = mTrend.length ? parseFloat(mTrend[0].rev_yoy_pct) || 0 : 0;

  const estNextNi = d.est_next_net_income || estAnnualNi * (1 + growthRate);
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

  const con = d.price_range_conservative || {};
  const sta = d.price_range_static_pe || {};

  const curPrice = d.price_current || 0;
  const cashDiv = d.cash_div || 0;
  const refPrice = curPrice - cashDiv;
  const rrCon = d.rr_conservative || {};
  const upside = rrCon.upside != null ? rrCon.upside : con.price_upper ? con.price_upper / refPrice - 1 : 0;
  const downside = rrCon.downside != null ? rrCon.downside : con.price_lower ? 1 - con.price_lower / refPrice : 0;
  const bestRR = d.best_risk_reward || 0;
  const cls = d.classification || {};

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
          <span class="var-name"><span class="var-symbol">R_ytd</span>累計營收 (${d.revenue_latest_ym || ''})</span>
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
        <div class="var-row"><span class="var-name"><span class="var-symbol">k</span>已公告季數</span><span class="var-val">${knownQuarters} 季</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">Mode</span>推算模式</span><span class="var-val">${marginSource === 'income_statement' ? '損益表推估' : 'BWIBBU 推估'}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">ÊPS_cy</span>今年預估 EPS</span><span class="var-val highlight">${fmt(epsCY)} 元</span></div>
      </div>
    </div>

    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">04</span>
        <span class="stage-target-var">g</span>
      </div>
      <div class="stage-title">預估明年營收成長率</div>
      <div class="formula-box">g = min( ∏(1 + g_j)^(1/m) - 1, g_latest )</div>
      <div class="var-grid">
        <div class="var-row"><span class="var-name"><span class="var-symbol">m</span>採計月數</span><span class="var-val">近 ${d.growth_months_used || Math.min(6, mTrend.length) || 6} 個月</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">g_geo</span>幾何平均年增率</span><span class="var-val">${pct(growthRate)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">g_latest</span>最新單月 YoY</span><span class="var-val">${latestYoY ? (latestYoY > 0 ? '+' : '') + latestYoY.toFixed(2) + '%' : '—'}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">g</span>保守成長率</span><span class="var-val highlight">${pct(growthRate)}</span></div>
      </div>
    </div>

    <div class="stage-card">
      <div class="stage-card-header">
        <span class="stage-badge">05</span>
        <span class="stage-target-var">ÊPS_ny</span>
      </div>
      <div class="stage-title">預估明年淨利與 EPS</div>
      <div class="formula-box">NÎ_ny = NÎ_cy × (1 + g), ÊPS_ny = (NÎ_ny × 1000) / S</div>
      <div class="var-grid">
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
        <div class="var-row"><span class="var-name"><span class="var-symbol">Up / Down</span>上檔 / 下檔空間</span><span class="var-val">${pct(upside)} / ${pct(downside)}</span></div>
        <div class="var-row"><span class="var-name"><span class="var-symbol">RR</span>最佳盈虧比</span><span class="var-val highlight">${fmt(bestRR)} (${cls.label || '—'})</span></div>
      </div>
    </div>
  `;
}
