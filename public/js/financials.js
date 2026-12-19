let checkChartInstances = {};

function fmtMergedBillion(kVal) {
  if (kVal == null || isNaN(kVal)) return '—';
  const b = Number(kVal) / 1e5;
  return `${b > 0 ? '+' : ''}${b.toFixed(2)} 億`;
}

function buildCheckMergedPanelHtml(cardId, chartData, fullData) {
  const spec = fullData?.spec_evaluation;
  const fe = fullData?.financial_evaluation || {};
  const s1 = spec?.section1_methodology;
  const s2 = spec?.section2_thresholds;
  const s3 = spec?.section3_characteristics;
  const s4 = spec?.section4_industry_comparison;
  const s5 = spec?.section5_exit_rules;

  if (cardId === 1) {
    if (!s3) return '';
    const yrsTxt = s3.listed_years != null ? `上市 ${Number(s3.listed_years).toFixed(1)} 年` : '未提供上市日';
    const stageTxt = s3.lifecycle_stage === 'young' ? '成長期 (<5年)' : s3.lifecycle_stage === 'mature' ? '成熟期 (>5年)' : '一般企業';
    const peTxt = s3.pe_ratio != null ? `${Number(s3.pe_ratio).toFixed(2)}x` : 'N/A';
    const psTxt = s3.ps_ratio != null ? `${Number(s3.ps_ratio).toFixed(2)}x` : 'N/A';
    const isPePrimary = s3.primary_multiple === 'PE';
    const isPsPrimary = s3.primary_multiple === 'PS';
    return `
      <div class="check-merged-panel">
        <div class="cm-head">
          <span>生命週期與估值基準</span>
          <span class="cm-meta">${escapeHtml(yrsTxt)} · ${escapeHtml(stageTxt)}</span>
        </div>
        <div class="cm-pair-grid">
          <div class="cm-pair-box ${isPePrimary ? 'primary' : ''}">
            <div class="cm-pair-top"><span>P/E 本益比</span>${isPePrimary ? '<span class="cm-tag-primary">首選</span>' : ''}</div>
            <div class="cm-pair-val">${peTxt}</div>
          </div>
          <div class="cm-pair-box ${isPsPrimary ? 'primary' : ''}">
            <div class="cm-pair-top"><span>P/S 營收比</span>${isPsPrimary ? '<span class="cm-tag-primary">首選</span>' : ''}</div>
            <div class="cm-pair-val">${psTxt}</div>
          </div>
        </div>
      </div>
    `;
  }

  if (cardId === 2) {
    if (!s2) return '';
    const opChecks = s2.operational_checks || [];
    const profitRows = s4?.profitability_and_expense || [];
    const pickKeys = ['gross_margin', 'op_expense_ratio', 'op_conversion_rate', 'non_op_ratio'];
    const shortName = { gross_margin: '毛利率', op_expense_ratio: '營費率', op_conversion_rate: '營益轉化', non_op_ratio: '業外佔比' };
    const picked = pickKeys.map(k => profitRows.find(r => r.key === k)).filter(Boolean);
    const periodTag = s1?.periods_summary
      ? `${escapeHtml(s1.periods_summary.current_label)} vs 基期`
      : (spec?.has_3y_baseline ? '3年滾動比較' : `${spec?.quarters_available || 0}季`);

    return `
      <div class="check-merged-panel">
        <div class="cm-head">
          <span>3 年滾動增量品質 (${s2.operational_passed_count ?? 0}/${s2.operational_evaluable_count ?? 0})</span>
          <span class="cm-meta">${periodTag}</span>
        </div>
        <div class="cm-list">
          ${opChecks.map(r => {
            const p = r.primary_metric;
            const sec = r.secondary_metric;
            let valTxt = '';
            let chipCls = r.status === 'pass' ? 'pass' : r.status === 'fail' ? 'fail' : 'na';
            let chipTxt = r.status_label || (r.status === 'pass' ? '通過' : r.status === 'fail' ? '未通過' : 'N/A');
            if (r.status === 'na') {
              const diffTxt = sec?.abs_diff != null ? `變動 ${fmtMergedBillion(sec.abs_diff)}` : (r.na_label || '資料不足');
              valTxt = `${diffTxt}`;
            } else {
              const pPct = p?.pct != null ? `${p.pct >= 0 ? '+' : ''}${Number(p.pct).toFixed(1)}%` : '—';
              const sPct = sec?.pct != null ? `${sec.pct >= 0 ? '+' : ''}${Number(sec.pct).toFixed(1)}%` : '—';
              valTxt = `${pPct} vs ${sPct}`;
            }
            return `
              <div class="cm-list-row">
                <span class="cm-row-lbl" title="${escapeHtml(r.condition_text || '')}">${escapeHtml(r.title)}</span>
                <span class="cm-row-right">
                  <span class="cm-row-num">${escapeHtml(valTxt)}</span>
                  <span class="cm-chip ${chipCls}">${escapeHtml(chipTxt)}</span>
                </span>
              </div>
            `;
          }).join('')}
        </div>
        ${picked.length ? `
          <div class="cm-mini-grid-4">
            ${picked.map(row => `
              <div class="cm-mini-cell">
                <div class="cm-mini-lbl">${shortName[row.key] || escapeHtml(row.label)}</div>
                <div class="cm-mini-val ${row.status === 'pass' ? 'pos' : row.status === 'fail' ? 'neg' : ''}">${escapeHtml(row.company_display)}</div>
                <div class="cm-mini-sub">中位 ${Number(row.peer_median).toFixed(1)}%</div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }

  if (cardId === 3) {
    const cfos = chartData.cfo_values || [];
    const fcfs = chartData.fcf_values || [];
    const nis = chartData.net_incomes || [];
    const lastCfo = cfos.length ? Number(cfos[cfos.length - 1]) : null;
    const lastFcf = fcfs.length ? Number(fcfs[fcfs.length - 1]) : null;
    const lastNi = nis.length ? Number(nis[nis.length - 1]) : null;
    return `
      <div class="check-merged-panel">
        <div class="cm-head">
          <span>最新單季現金流體檢</span>
          <span class="cm-meta">億元</span>
        </div>
        <div class="cm-mini-grid-3">
          <div class="cm-mini-cell">
            <div class="cm-mini-lbl">營業現金流 CFO</div>
            <div class="cm-mini-val ${lastCfo != null && lastCfo > 0 ? 'pos' : 'neg'}">${lastCfo != null ? lastCfo.toFixed(2) : '—'}</div>
          </div>
          <div class="cm-mini-cell">
            <div class="cm-mini-lbl">自由現金流 FCF</div>
            <div class="cm-mini-val ${lastFcf != null && lastFcf > 0 ? 'pos' : 'neg'}">${lastFcf != null ? lastFcf.toFixed(2) : '—'}</div>
          </div>
          <div class="cm-mini-cell">
            <div class="cm-mini-lbl">稅後淨利 NI</div>
            <div class="cm-mini-val">${lastNi != null ? lastNi.toFixed(2) : '—'}</div>
          </div>
        </div>
      </div>
    `;
  }

  if (cardId === 4) {
    if (!s2) return '';
    const structs = s2.structure_checks || [];
    const cfoCheck = structs.find(c => c.id === 'cfo_to_ni');
    const cashCheck = structs.find(c => c.id === 'cash_ratio');
    const debtCheck = structs.find(c => c.id === 'debt_ratio');

    const cashVal = cashCheck?.value != null ? Number(cashCheck.value) : null;
    const cashScaleMax = Math.max(40, Math.ceil(Math.max(cashVal ?? 0, 25) * 1.15 / 5) * 5);
    const cashBandLeft = (10 / cashScaleMax) * 100;
    const cashBandWidth = (15 / cashScaleMax) * 100;
    const cashPinLeft = cashVal != null ? Math.max(2, Math.min(98, (cashVal / cashScaleMax) * 100)) : null;

    const debtVal = debtCheck?.value != null ? Number(debtCheck.value) : null;
    const debtScaleMax = Math.max(100, Math.ceil(Math.max(debtVal ?? 0, 60) * 1.05 / 10) * 10);
    const debtBandWidth = (60 / debtScaleMax) * 100;
    const debtPinLeft = debtVal != null ? Math.max(2, Math.min(98, (debtVal / debtScaleMax) * 100)) : null;

    const cfoGradeCls = cfoCheck?.grade === 'excellent' || cfoCheck?.grade === 'qualified' ? 'pass' : cfoCheck?.grade === 'fail' ? 'fail' : 'na';
    return `
      <div class="check-merged-panel">
        <div class="cm-head">
          <span>含金量分級與資產負債結構</span>
          ${cfoCheck ? `<span class="cm-chip ${cfoGradeCls}">${escapeHtml(cfoCheck.status_label)}${cfoCheck.value != null ? ' ' + Number(cfoCheck.value).toFixed(0) + '%' : ''}</span>` : ''}
        </div>
        ${cashCheck ? `
          <div class="cm-zone-row">
            <div class="cm-zone-head">
              <span>現金部位佔比 (目標 10%~25%)</span>
              <span class="cm-zone-val">${cashVal != null ? cashVal.toFixed(1) + '%' : 'N/A'}</span>
            </div>
            <div class="cm-zone-track rg-track" title="刻度 0% ~ ${cashScaleMax}%">
              <div class="cm-rg-seg danger cap-l" style="left:0%;width:${cashBandLeft.toFixed(1)}%;"></div>
              <div class="cm-rg-seg safe" style="left:${cashBandLeft.toFixed(1)}%;width:${cashBandWidth.toFixed(1)}%;"></div>
              <div class="cm-rg-seg danger cap-r" style="left:${(cashBandLeft + cashBandWidth).toFixed(1)}%;width:${Math.max(0, 100 - cashBandLeft - cashBandWidth).toFixed(1)}%;"></div>
              <div class="cm-zone-limit" style="left:${cashBandLeft.toFixed(1)}%;"></div>
              <div class="cm-zone-limit" style="left:${(cashBandLeft + cashBandWidth).toFixed(1)}%;"></div>
              ${cashPinLeft != null ? `<div class="cm-zone-pin focus" style="left:${cashPinLeft.toFixed(1)}%;"></div>` : ''}
            </div>
          </div>
        ` : ''}
        ${debtCheck ? `
          <div class="cm-zone-row">
            <div class="cm-zone-head">
              <span>負債比率 (門檻 &lt; 60%)</span>
              <span class="cm-zone-val">${debtVal != null ? debtVal.toFixed(1) + '%' : 'N/A'}</span>
            </div>
            <div class="cm-zone-track rg-track" title="刻度 0% ~ ${debtScaleMax}%">
              <div class="cm-rg-seg safe cap-l" style="left:0%;width:${debtBandWidth.toFixed(1)}%;"></div>
              <div class="cm-rg-seg danger cap-r" style="left:${debtBandWidth.toFixed(1)}%;width:${Math.max(0, 100 - debtBandWidth).toFixed(1)}%;"></div>
              <div class="cm-zone-limit" style="left:${debtBandWidth.toFixed(1)}%;"></div>
              ${debtPinLeft != null ? `<div class="cm-zone-pin focus" style="left:${debtPinLeft.toFixed(1)}%;"></div>` : ''}
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  if (cardId === 5) {
    const cf = fe.cash_flow_matrix || {};
    return `
      <div class="check-merged-panel">
        <div class="cm-head">
          <span>現金流品質指標彙整</span>
          <span class="cm-meta">${escapeHtml(cf.category || '—')}</span>
        </div>
        <div class="cm-mini-grid-3">
          <div class="cm-mini-cell">
            <div class="cm-mini-lbl">CFO / NI</div>
            <div class="cm-mini-val ${Number(cf.cfo_ratio) >= 50 ? 'pos' : 'neg'}">${cf.cfo_ratio != null ? Number(cf.cfo_ratio).toFixed(0) + '%' : '—'}</div>
          </div>
          <div class="cm-mini-cell">
            <div class="cm-mini-lbl">FCF / NI</div>
            <div class="cm-mini-val ${Number(cf.fcf_ratio) >= 30 ? 'pos' : ''}">${cf.fcf_ratio != null ? Number(cf.fcf_ratio).toFixed(0) + '%' : '—'}</div>
          </div>
          <div class="cm-mini-cell">
            <div class="cm-mini-lbl">GAP (NI-CFO)</div>
            <div class="cm-mini-val ${Number(cf.gap_value) <= 0 ? 'pos' : 'neg'}">${cf.gap_value != null ? Number(cf.gap_value).toFixed(2) + '億' : '—'}</div>
          </div>
        </div>
      </div>
    `;
  }

  if (cardId === 6) {
    const lev = s4?.leverage;
    if (!lev) return '';
    const ctx = lev.context_changes || {};
    const fmtLev = (v, naLbl) => v != null ? `${Number(v).toFixed(2)}x` : `<span class="cm-na-sm" title="${escapeHtml(naLbl || '')}">N/A</span>`;
    return `
      <div class="check-merged-panel">
        <div class="cm-head">
          <span>槓桿程度 (對照同業)</span>
          <span class="cm-meta">4Q vs 前4Q</span>
        </div>
        <div class="cm-mini-grid-3">
          <div class="cm-mini-cell">
            <div class="cm-mini-lbl">DOL 營運</div>
            <div class="cm-mini-val">${fmtLev(lev.dol, lev.dol_na_label)}</div>
            <div class="cm-mini-sub">中位 ${Number(lev.dol_peer_median).toFixed(2)}x</div>
          </div>
          <div class="cm-mini-cell">
            <div class="cm-mini-lbl">DFL 財務</div>
            <div class="cm-mini-val">${fmtLev(lev.dfl, lev.dfl_na_label)}</div>
            <div class="cm-mini-sub">中位 ${Number(lev.dfl_peer_median).toFixed(2)}x</div>
          </div>
          <div class="cm-mini-cell">
            <div class="cm-mini-lbl">DTL 總槓桿</div>
            <div class="cm-mini-val">${fmtLev(lev.dtl, lev.dtl_na_label)}</div>
            <div class="cm-mini-sub">中位 ${Number(lev.dtl_peer_median).toFixed(2)}x</div>
          </div>
        </div>
        <div class="cm-delta-strip">
          <span>Δ營收 <b>${fmtMergedBillion(ctx.rev_diff)}</b></span>
          <span>ΔEBIT <b>${fmtMergedBillion(ctx.ebit_diff)}</b></span>
          <span>ΔEBT <b>${fmtMergedBillion(ctx.ebt_diff)}</b></span>
        </div>
      </div>
    `;
  }

  if (cardId === 7) {
    if (!s3 && !s4) return '';
    const effRows = s4?.efficiency_and_turnover || [];
    const shortEff = {
      inventory_revenue_ratio: '存貨/營收',
      dpo: 'DPO',
      dio: 'DIO',
      dso: 'DSO',
      operating_cycle: '營業循環',
      ccc: 'CCC',
      ap_turnover: '應付週轉',
      inv_turnover: '存貨週轉',
      ar_turnover: '應收週轉',
    };
    const dsoChipCls = s3?.dso_status === 'pass' ? 'pass' : s3?.dso_status === 'warn' ? 'fail' : 'na';
    const dsoChipTxt = s3?.dso_status === 'pass' ? '達標' : s3?.dso_status === 'warn' ? '偏高' : 'N/A';
    return `
      <div class="check-merged-panel">
        <div class="cm-head">
          <span>商業模式 ${escapeHtml(s3?.business_model || 'B2B')} (近四季 TTM) · ${escapeHtml(s3?.dso_benchmark_label || '')}</span>
          <span class="cm-chip ${dsoChipCls}">${s3?.company_dso != null ? Number(s3.company_dso).toFixed(1) + '天 · ' : ''}${dsoChipTxt}</span>
        </div>
        ${effRows.length ? `
          <div class="cm-mini-grid-3">
            ${effRows.map(r => `
              <div class="cm-mini-cell">
                <div class="cm-mini-lbl">${shortEff[r.key] || escapeHtml(r.label)}</div>
                <div class="cm-mini-val">${escapeHtml(r.company_display)}</div>
                <div class="cm-mini-sub">中位 ${Number(r.peer_median).toFixed(r.unit === 'x' ? 2 : 1)}${escapeHtml(r.unit)}</div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }

  if (cardId === 8) {
    const majRule = (s5?.rules || []).find(r => r.id === 'major_selling');
    if (!majRule) return '';
    const chipCls = majRule.status === 'triggered_sell' ? 'fail' : majRule.status === 'safe' ? 'pass' : 'na';
    const chipTxt = majRule.triggered ? '出貨警示' : majRule.status === 'safe' ? '籌碼穩定' : '追蹤中';
    return `
      <div class="check-merged-panel">
        <div class="cm-head">
          <span>TDCC &gt;400張 大股東籌碼</span>
          <span class="cm-chip ${chipCls}">${escapeHtml(majRule.current_value_label)} · ${chipTxt}</span>
        </div>
        <div class="cm-note-line">${escapeHtml(majRule.detail)}</div>
      </div>
    `;
  }

  if (cardId === 9) {
    if (!s5) return '';
    const act = s5.overall_action || '續抱觀察';
    const actCls = act === '停損' ? 'stoploss' : act === '賣出' ? 'sell' : 'hold';
    return `
      <div class="check-merged-panel">
        <div class="cm-exit-head ${actCls}">
          <span>出場決策建議 (${s5.triggered_count ?? 0}/3 項觸發)</span>
          <span class="cm-exit-badge ${actCls}">${escapeHtml(act)}</span>
        </div>
        <div class="cm-list">
          ${(s5.rules || []).map(r => {
            const cls = r.status === 'triggered_stoploss' ? 'stoploss' : r.status === 'triggered_sell' ? 'fail' : r.status === 'safe' ? 'pass' : 'na';
            const tag = r.triggered ? r.recommended_action : (r.status === 'safe' ? '正常' : '資訊');
            return `
              <div class="cm-list-row" title="${escapeHtml(r.detail || '')}">
                <span class="cm-row-lbl">${escapeHtml(r.title)}</span>
                <span class="cm-row-right">
                  <span class="cm-row-num">${escapeHtml(r.current_value_label)}</span>
                  <span class="cm-chip ${cls}">${escapeHtml(tag)}</span>
                </span>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  return '';
}

function renderChecklist(items, fullData) {
  const area = document.getElementById('checklist-grid-area');
  if (!area) return;
  if (!items || !items.length) { area.innerHTML = '<div style="text-align:center; padding:20px; color:var(--text-muted); grid-column:1/-1;">無財務診斷資料</div>'; return; }

  // 銷毀既有的 mini charts
  Object.keys(checkChartInstances).forEach(k => {
    try { checkChartInstances[k].destroy(); } catch (e) {}
  });
  checkChartInstances = {};

  area.innerHTML = items.map(c => {
    const d = c.chart_data || {};
    let innerVisualHtml = '';

    if (c.id === 1) {
      const dist = d.distribution;
      if (dist && dist.bins && dist.bins.length) {
        const capMean = Number(dist.mean ?? d.industry_mean_cap ?? 0);
        const capMed = Number(dist.median ?? d.industry_median_cap ?? 0);
        const rankTxt = dist.company_rank != null ? `第 ${dist.company_rank}/${dist.sample_count} 名 · PR ${dist.company_percentile}` : `${dist.sample_count} 檔`;
        innerVisualHtml = `
          <div style="display:flex;flex-direction:column;height:100%;gap:4px;">
            <div style="flex:1;min-height:0;position:relative;"><canvas id="check-chart-1"></canvas></div>
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:10.5px;font-family:var(--font-mono);color:var(--text-soft);padding:3px 2px 0;border-top:1px solid rgba(255,255,255,0.06);">
              <span>中位 ${capMed >= 10000 ? (capMed / 10000).toFixed(2) + '兆' : Math.round(capMed) + '億'} · 均 ${capMean >= 10000 ? (capMean / 10000).toFixed(2) + '兆' : Math.round(capMean) + '億'}</span>
              <span style="color:var(--orange-lite);font-weight:700;">${escapeHtml(rankTxt)}</span>
            </div>
          </div>
        `;
      } else {
        const capVal = Number(d.company_cap || 0);
        const capMax = Math.max(400, Math.ceil(capVal * 1.15 / 100) * 100);
        const threshPct = Math.max(4, Math.min(96, (Number(d.threshold || 200) / capMax) * 100));
        const pinPct = Math.max(2, Math.min(98, (capVal / capMax) * 100));
        innerVisualHtml = `
          <div class="cap-meter-container">
            <div class="cap-stat-row">
              <span style="font-size:11.5px; color:var(--text-soft)">目前市值</span>
              <span class="cap-stat-val">$${capVal.toLocaleString()} 億</span>
            </div>
            <div class="cm-zone-track rg-track rg-track-lg">
              <div class="cm-rg-seg danger cap-l" style="left:0%;width:${threshPct.toFixed(1)}%;"></div>
              <div class="cm-rg-seg safe cap-r" style="left:${threshPct.toFixed(1)}%;width:${(100 - threshPct).toFixed(1)}%;"></div>
              <div class="cm-zone-limit" style="left:${threshPct.toFixed(1)}%;"></div>
              <div class="cm-zone-pin focus" style="left:${pinPct.toFixed(1)}%;"></div>
            </div>
            <div style="font-size:11px; color:var(--orange-lite); text-align:center; font-family:var(--font-mono); background:rgba(249,115,22,0.08); padding:4px 6px; border-radius:4px;">
              ${capVal >= 200 ? `達標 (${(capVal / 200).toFixed(0)}x)` : '未達 200 億'} · 同業中位 ${d.industry_avg_cap || 300} 億
            </div>
          </div>
        `;
      }
    } else if (c.id === 5) {
      const curCat = d.current_category || '甲類';
      innerVisualHtml = `
        <div style="height:100%; display:flex; flex-direction:column; justify-content:space-between;">
          <div class="matrix-box-grid">
            <div class="matrix-card-cell ${curCat === '甲類' ? 'active-type' : ''}">
              <div class="matrix-cell-title"><span>甲類 · 穩健成長</span><span style="font-size:9px">CFO>0 FCF>0</span></div>
              <div class="matrix-cell-desc">營運與自由現金流充足</div>
            </div>
            <div class="matrix-card-cell ${curCat === '乙類' ? 'active-type' : ''}">
              <div class="matrix-cell-title"><span>乙類 · 積極擴張</span><span style="font-size:9px">CFO>0 FCF&lt;0</span></div>
              <div class="matrix-cell-desc">本業獲利但大幅擴張投資</div>
            </div>
            <div class="matrix-card-cell ${curCat === '修正式甲類' ? 'active-type' : ''}">
              <div class="matrix-cell-title"><span>修正式 · 資產回收</span><span style="font-size:9px">CFO&lt;0 FCF>0</span></div>
              <div class="matrix-cell-desc">處分資產回收現金</div>
            </div>
            <div class="matrix-card-cell ${curCat.includes('丙') || curCat.includes('丁') || curCat.includes('戊') ? 'active-type' : ''}">
              <div class="matrix-cell-title"><span>丙丁戊 · 衰退警示</span><span style="font-size:9px">CFO&lt;0 FCF&lt;0</span></div>
              <div class="matrix-cell-desc">本業淨流出需依賴融資</div>
            </div>
          </div>
          <div style="font-size:11px; color:var(--orange-lite); text-align:center; font-family:var(--font-mono); background:rgba(249,115,22,0.08); padding:4px 6px; border-radius:4px; margin-top:4px;">
            判定：${escapeHtml(curCat)}
          </div>
        </div>
      `;
    } else if (c.id === 8) {
      const isUnq = d.is_unqualified !== false && d.is_unqualified !== 0;
      const govScore = Number(d.governance_score ?? (isUnq ? 95 : 40));
      const nis = d.net_incomes || [];
      const cfos = d.cfos || [];
      const latestNi = nis.length ? Number(nis[nis.length - 1] || 0).toFixed(1) : '—';
      const latestCfo = cfos.length ? Number(cfos[cfos.length - 1] || 0).toFixed(1) : '—';
      const govPinPct = Math.min(98, Math.max(2, govScore));
      innerVisualHtml = `
        <div class="cap-meter-container">
          <div class="cap-stat-row">
            <span style="font-size:11.5px; color:var(--text-soft)">最新審計意見</span>
            <span class="cap-stat-val" style="color:${isUnq ? '#38bdf8' : '#fb923c'};">${escapeHtml(d.auditor_opinion || '無保留意見')}</span>
          </div>
          <div class="cm-zone-track rg-track rg-track-lg">
            <div class="cm-rg-seg danger cap-l" style="left:0%;width:60%;"></div>
            <div class="cm-rg-seg safe cap-r" style="left:60%;width:40%;"></div>
            <div class="cm-zone-limit" style="left:60%;"></div>
            <div class="cm-zone-pin focus" style="left:${govPinPct.toFixed(1)}%;"></div>
          </div>
          <div class="cap-stat-row" style="font-size:11px; color:var(--text-soft);">
            <span>近一季淨利 ${latestNi} 億</span>
            <span>近一季 CFO ${latestCfo} 億</span>
          </div>
          <div style="font-size:11px; color:${isUnq ? '#38bdf8' : '#fb923c'}; text-align:center; font-family:var(--font-mono); background:${isUnq ? 'rgba(56,189,248,0.12)' : 'rgba(249,115,22,0.12)'}; padding:4px 6px; border-radius:4px;">
            治理評分 ${govScore} / 100 · ${isUnq ? '審計無重大疑慮' : '須留意修正式意見'}
          </div>
        </div>
      `;
    } else if (c.id === 9) {
      const upRaw = Number(d.upside_pct ?? 0);
      const downRaw = Number(d.downside_pct ?? 0);
      const fmtMag = (v) => (Math.abs(v) > 0 && Math.abs(v) < 0.1 ? Math.abs(v).toFixed(2) : Math.abs(v).toFixed(1));

      const downMag = Math.max(0, downRaw);
      const upMag = Math.max(0, upRaw);
      const totalMag = downMag + upMag;
      const downPctShare = totalMag > 0 ? Math.round((downMag / totalMag) * 1000) / 10 : downRaw < 0 ? 0 : upRaw < 0 ? 100 : 0;
      const upPctShare = totalMag > 0 ? Math.max(0, Math.round((100 - downPctShare) * 10) / 10) : upRaw < 0 ? 0 : downRaw < 0 ? 100 : 0;

      const downLabelVal =
        downRaw > 0
          ? `下行空間 -${fmtMag(downRaw)}%`
          : downRaw < 0
            ? `低於下限 +${fmtMag(downRaw)}%`
            : '下行空間 0.0%';
      const upLabelVal =
        upRaw > 0
          ? `上行空間 +${fmtMag(upRaw)}%`
          : upRaw < 0
            ? `高於上限 -${fmtMag(upRaw)}%`
            : '上行空間 0.0%';

      const thresholdRr = Number(d.threshold_rr ?? 1.5);
      const downThresholdShare = Math.round((1 / (1 + thresholdRr)) * 1000) / 10;
      const upThresholdShare = Math.round((100 - downThresholdShare) * 10) / 10;
      const downBarText =
        downPctShare >= 14 ? `${downPctShare.toFixed(0)}%` : '';
      const upBarText =
        upPctShare >= 14
          ? downRaw < 0 && upRaw > 0
            ? `安全墊 +${fmtMag(downRaw)}% · 上行 +${fmtMag(upRaw)}%`
            : `${upPctShare.toFixed(0)}%`
          : '';
      const hasValidBar = totalMag > 0 || downRaw < 0 || upRaw < 0;

      innerVisualHtml = `
        <div class="rr-meter-container">
          <div class="rr-prop-header">
            <div class="rr-prop-side down">
              <span class="rr-prop-dot down"></span>
              <span>${downLabelVal}</span>
              <span class="rr-prop-share">${downPctShare.toFixed(0)}%</span>
            </div>
            <div class="rr-prop-side up">
              <span class="rr-prop-share">${upPctShare.toFixed(0)}%</span>
              <span>${upLabelVal}</span>
              <span class="rr-prop-dot up"></span>
            </div>
          </div>

          <div class="rr-combined-wrap">
            <div class="rr-combined-track" title="${downLabelVal} vs ${upLabelVal}">
              ${hasValidBar ? `
                <div class="rr-seg-downside" style="width:${downPctShare}%;">
                  ${downBarText ? `<span>${downBarText}</span>` : ''}
                </div>
                <div class="rr-seg-upside${downPctShare > 0 && upPctShare > 0 ? ' has-seam' : ''}" style="width:${upPctShare}%;">
                  ${upBarText ? `<span>${upBarText}</span>` : ''}
                </div>
              ` : `<div class="rr-seg-empty">無有效價差區間</div>`}
            </div>
            <div class="rr-threshold-marker" style="left:${downThresholdShare}%;" title="${thresholdRr}x 門檻比例（下行 ${downThresholdShare.toFixed(0)}% : 上行 ${upThresholdShare.toFixed(0)}%）">
              <span class="rr-threshold-tick"></span>
            </div>
          </div>

          <div class="rr-ratio-footer">
            <span style="color:var(--text-soft); font-weight:600;">盈虧比</span>
            <span style="color:var(--orange-lite); font-family:var(--font-mono); font-weight:800;">${(d.best_rr || 0).toFixed(2)}x (門檻 ${thresholdRr}x)</span>
          </div>
        </div>
      `;
    } else {
      innerVisualHtml = `<canvas id="check-chart-${c.id}"></canvas>`;
    }

    const mergedPanelHtml = buildCheckMergedPanelHtml(c.id, d, fullData);

    return `
      <div class="check-card ${c.passed ? 'pass' : 'fail'}">
        <div class="check-card-top">
          <div class="check-header">
            <div class="check-title">
              <span>${c.id}. ${escapeHtml(c.title)}</span>
            </div>
            <span class="check-badge-pill ${c.passed ? 'pass' : 'fail'}">
              ${c.passed ? '符合' : '注意'}
            </span>
          </div>
          <div class="check-sub-banner">
            <div class="check-sub-rule">${escapeHtml(c.desc)}</div>
            <div class="check-sub-val">${escapeHtml(c.detail)}</div>
          </div>
        </div>
        <div class="check-chart-box">
          ${innerVisualHtml}
        </div>
        ${mergedPanelHtml}
      </div>
    `;
  }).join('');

  // 繪製 Chart.js 畫布圖表 (項次 1, 2, 3, 4, 6, 7；5, 8, 9 使用專屬面板元件)
  items.forEach(c => {
    if ([5, 8, 9].includes(c.id)) return;
    const canvas = document.getElementById(`check-chart-${c.id}`);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const d = c.chart_data || {};
    const lbs = (d.labels && d.labels.length) ? d.labels : ['近期'];

    try {
      if (c.id === 1 && d.distribution && d.distribution.bins && d.distribution.bins.length) {
        const dist = d.distribution;
        const bins = dist.bins;
        const thresholdCap = Number(d.threshold || dist.threshold_value || 200);
        const markers = [];
        if (dist.mean_bin_index != null) {
          markers.push({ binIndex: dist.mean_bin_index, label: '均', color: '#38bdf8', dash: [4, 3], lineWidth: 1.4 });
        }
        if (dist.median_bin_index != null) {
          markers.push({ binIndex: dist.median_bin_index, label: '中位', color: '#c084fc', dash: [2, 2], lineWidth: 1.4 });
        }
        if (dist.company_marker_index != null) {
          markers.push({ binIndex: dist.company_marker_index, label: '本企', color: '#fb923c', dash: [], lineWidth: 1.8, isPin: true });
        }
        const pluginsArr = [];
        if (typeof window.createThresholdXZonePlugin === 'function') {
          pluginsArr.push(window.createThresholdXZonePlugin({
            bins,
            thresholdValue: thresholdCap,
            higherIsBetter: true,
            ribbonHeight: 8,
          }));
        }
        if (typeof window.createDistMarkersPlugin === 'function') {
          pluginsArr.push(window.createDistMarkersPlugin(markers));
        }
        checkChartInstances[c.id] = new Chart(ctx, {
          type: 'bar',
          data: {
            labels: bins.map(b => b.label),
            datasets: [{
              label: '同業家數',
              data: bins.map(b => b.count),
              backgroundColor: bins.map(b => b.has_company ? 'rgba(249,115,22,0.90)' : 'rgba(148,163,184,0.28)'),
              borderColor: bins.map(b => b.has_company ? '#fb923c' : 'rgba(148,163,184,0.48)'),
              borderWidth: 1,
              borderRadius: 3
            }]
          },
          plugins: pluginsArr,
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 2, top: 36, bottom: 0 } },
            plugins: {
              legend: { display: false },
              tooltip: {
                callbacks: {
                  title: (its) => `市值區間：${bins[its[0]?.dataIndex ?? 0]?.label || ''}`,
                  label: (cx) => {
                    const b = bins[cx.dataIndex];
                    return `${b.count} 家 (${b.pct}%)${b.has_company ? ' ★ 本企業所在' : ''}`;
                  }
                }
              }
            },
            scales: {
              y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#71717a', font: { size: 9 }, precision: 0 } },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 8.5 }, maxRotation: 20, minRotation: 0, padding: 12 } }
            }
          }
        });
      } else if (c.id === 2) {
        const revs = d.revenues || [0];
        const ops = d.op_profits || [0];
        const yoys = d.rev_yoys || [0];
        const minL = Math.min(0, ...revs.map(v => Number(v) || 0), ...ops.map(v => Number(v) || 0));
        const maxL = Math.max(1, ...revs.map(v => Number(v) || 0), ...ops.map(v => Number(v) || 0));
        const validYoys = yoys.filter(v => v != null && Number.isFinite(Number(v))).map(Number);
        const minR = Math.min(0, ...validYoys);
        const maxR = Math.max(10, ...validYoys);
        const hasNeg = minL < 0 || minR < 0;
        const negRatio = hasNeg ? Math.max(Math.abs(minL) / maxL, Math.abs(minR) / maxR) * 1.12 : 0;
        const c2Statuses = lbs.map((_, i) => {
          const opV = Number(ops[i]);
          const yoyV = yoys[i];
          if (!Number.isFinite(opV)) return null;
          if (yoyV == null || !Number.isFinite(Number(yoyV))) return opV > 0;
          return opV > 0 && Number(yoyV) > 0;
        });
        const c2Plugins = typeof window.createThresholdYZonePlugin === 'function'
          ? [window.createThresholdYZonePlugin({ thresholdValue: 0, higherIsBetter: true, yAxisID: 'y', statuses: c2Statuses, ribbonHeight: 8 })]
          : [];
        checkChartInstances[c.id] = new Chart(ctx, {
          data: {
            labels: lbs,
            datasets: [
              { type: 'bar', label: '營收 (億)', data: revs, backgroundColor: 'rgba(249,115,22,0.78)', borderRadius: 3, yAxisID: 'y' },
              { type: 'bar', label: '營業利益 (億)', data: ops, backgroundColor: 'rgba(56,189,248,0.85)', borderRadius: 3, yAxisID: 'y' },
              { type: 'line', label: '營收 YoY (%)', data: yoys, borderColor: '#c084fc', backgroundColor: '#c084fc', borderWidth: 2, tension: 0.3, pointRadius: 2.5, yAxisID: 'y1' }
            ]
          },
          plugins: c2Plugins,
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 0, top: 0, bottom: 0 } },
            plugins: {
              legend: { position: 'top', labels: { boxWidth: 8, font: { size: 9 }, color: '#d4d4d8' } },
              tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${cx.raw != null ? Number(cx.raw).toFixed(1) : '—'}` } }
            },
            scales: {
              y: {
                position: 'left',
                min: hasNeg ? -maxL * negRatio : 0,
                max: hasNeg ? maxL * 1.12 : undefined,
                grid: { color: 'rgba(255,255,255,0.04)' },
                ticks: { color: '#71717a', font: { size: 9 } }
              },
              y1: {
                position: 'right',
                min: hasNeg ? -maxR * negRatio : 0,
                max: hasNeg ? maxR * 1.12 : undefined,
                grid: { display: false },
                ticks: { color: '#a1a1aa', font: { size: 9 }, callback: v => `${Number(v).toFixed(0)}%` }
              },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 9 }, padding: 12 } }
            }
          }
        });

      } else if (c.id === 3) {
        const cfos = d.cfo_values || [0];
        const fcfs = d.fcf_values || [0];
        const c3Statuses = lbs.map((_, i) => Number(cfos[i]) > 0 && Number(fcfs[i]) > 0);
        const c3Plugins = typeof window.createThresholdYZonePlugin === 'function'
          ? [window.createThresholdYZonePlugin({ thresholdValue: 0, higherIsBetter: true, yAxisID: 'y', statuses: c3Statuses, ribbonHeight: 8 })]
          : [];
        checkChartInstances[c.id] = new Chart(ctx, {
          data: {
            labels: lbs,
            datasets: [
              {
                type: 'bar',
                label: 'CFO (億)',
                data: cfos,
                backgroundColor: 'rgba(56,189,248,0.85)',
                borderRadius: 4
              },
              {
                type: 'bar',
                label: 'FCF (億)',
                data: fcfs,
                backgroundColor: 'rgba(249,115,22,0.84)',
                borderRadius: 4
              },
              {
                type: 'line',
                label: '稅後淨利 (億)',
                data: d.net_incomes || [0],
                borderColor: '#cbd5e1',
                backgroundColor: '#cbd5e1',
                borderWidth: 2,
                borderDash: [4, 3],
                pointRadius: 2.5
              }
            ]
          },
          plugins: c3Plugins,
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 0, top: 0, bottom: 0 } },
            plugins: {
              legend: { position: 'top', labels: { boxWidth: 8, font: { size: 9 }, color: '#d4d4d8' } },
              tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${cx.raw != null ? Number(cx.raw).toFixed(1) + ' 億' : '—'}` } }
            },
            scales: {
              y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#71717a', font: { size: 9 }, callback: v => `${v}億` } },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 9 }, padding: 12 } }
            }
          }
        });

      } else if (c.id === 4) {
        const cfoRatios = d.ratios || [100];
        const c4Statuses = lbs.map((_, i) => Number(cfoRatios[i]) >= 50);
        const c4Plugins = typeof window.createThresholdYZonePlugin === 'function'
          ? [window.createThresholdYZonePlugin({ thresholdValue: 50, higherIsBetter: true, yAxisID: 'y', statuses: c4Statuses, ribbonHeight: 8 })]
          : [];
        checkChartInstances[c.id] = new Chart(ctx, {
          type: 'line',
          data: {
            labels: lbs,
            datasets: [
              { label: 'CFO / NI (%)', data: cfoRatios, borderColor: '#38bdf8', backgroundColor: '#38bdf8', fill: false, tension: 0.3, pointRadius: 3, borderWidth: 2 },
              { label: 'FCF / NI (%)', data: d.fcf_ratios || [60], borderColor: '#f97316', backgroundColor: '#f97316', fill: false, tension: 0.3, pointRadius: 2.5, borderWidth: 2 }
            ]
          },
          plugins: c4Plugins,
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 0, top: 0, bottom: 0 } },
            plugins: {
              legend: { position: 'top', labels: { boxWidth: 8, font: { size: 9 }, color: '#d4d4d8' } },
              tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${Number(cx.raw).toFixed(1)}%` } }
            },
            scales: {
              y: {
                suggestedMin: 0,
                suggestedMax: 100,
                grid: { color: 'rgba(255,255,255,0.05)' },
                ticks: { color: '#71717a', font: { size: 9 }, callback: v => `${v}%` }
              },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 9 }, padding: 12 } }
            }
          }
        });

      } else if (c.id === 6) {
        const gaps = d.gaps || [0];
        const c6Statuses = lbs.map((_, i) => Number(gaps[i]) <= 0);
        const c6Plugins = typeof window.createThresholdYZonePlugin === 'function'
          ? [window.createThresholdYZonePlugin({ thresholdValue: 0, higherIsBetter: false, yAxisID: 'y', statuses: c6Statuses, ribbonHeight: 8 })]
          : [];
        checkChartInstances[c.id] = new Chart(ctx, {
          data: {
            labels: lbs,
            datasets: [
              {
                type: 'bar',
                label: 'GAP = NI - CFO (億)',
                data: gaps,
                backgroundColor: 'rgba(148,163,184,0.68)',
                borderRadius: 4
              },
              {
                type: 'line',
                label: '稅後淨利 NI (億)',
                data: d.net_incomes || [0],
                borderColor: '#f97316',
                backgroundColor: '#f97316',
                borderWidth: 2,
                pointRadius: 2
              },
              {
                type: 'line',
                label: '營業現金流 CFO (億)',
                data: d.cfos || [0],
                borderColor: '#c084fc',
                backgroundColor: '#c084fc',
                borderDash: [4, 3],
                borderWidth: 2,
                pointRadius: 2
              }
            ]
          },
          plugins: c6Plugins,
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 0, top: 0, bottom: 0 } },
            plugins: {
              legend: { position: 'top', labels: { boxWidth: 8, font: { size: 9 }, color: '#d4d4d8' } },
              tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${Number(cx.raw).toFixed(2)} 億` } }
            },
            scales: {
              y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#71717a', font: { size: 9 }, callback: v => `${v}億` } },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 9 }, padding: 12 } }
            }
          }
        });

      } else if (c.id === 7) {
        const cccArr = d.ccc_days || [60];
        const medCcc = Number(d.industry_median_ccc ?? d.industry_avg_ccc ?? 55);
        const meanCcc = Number(d.industry_mean_ccc ?? medCcc);
        const sparseTag = (d.ccc_samples != null && d.ccc_samples < 3) ? '·參考值' : '';
        checkChartInstances[c.id] = new Chart(ctx, {
          type: 'line',
          data: {
            labels: lbs,
            datasets: [
              { label: '本企業 CCC', data: cccArr, borderColor: '#f97316', backgroundColor: 'rgba(249,115,22,0.14)', fill: true, tension: 0.3, pointRadius: 3.5, borderWidth: 2 },
              { label: `中位 (${medCcc.toFixed(0)}天${sparseTag})`, data: lbs.map(() => medCcc), borderColor: '#c084fc', borderDash: [4, 4], pointRadius: 0, borderWidth: 1.5 },
              { label: `平均 (${meanCcc.toFixed(0)}天)`, data: lbs.map(() => meanCcc), borderColor: '#38bdf8', borderDash: [2, 3], pointRadius: 0, borderWidth: 1.4 }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 0, top: 0, bottom: 0 } },
            plugins: {
              legend: { position: 'top', labels: { boxWidth: 8, font: { size: 9 }, color: '#a1a1aa' } },
              tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${Number(cx.raw).toFixed(1)} 天` } }
            },
            scales: {
              y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#71717a', font: { size: 9 }, callback: v => `${v}天` } },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 9 } } }
            }
          }
        });
      }
    } catch (err) {
      console.warn(`繪製檢核圖表 check-chart-${c.id} 失敗:`, err);
    }
  });
}

/* ─── MOPS 四大財務報表明細檢視視窗 ─── */
let currentMopsReports = [];
let currentMopsTab = 'is';

async function openMopsReportModal() {
  const sid = document.getElementById('input-stock-id').value.trim();
  if (!sid) {
    showAlert('請先輸入或選擇股票代號', 'warning');
    return;
  }

  const modal = document.getElementById('mops-report-modal');
  const titleEl = document.getElementById('mops-report-title');
  const container = document.getElementById('mops-statements-table-container');

  if (titleEl) titleEl.textContent = `${sid} MOPS 四大財務報表`;
  if (container) container.innerHTML = '<div class="empty-cell">載入中...</div>';
  if (modal) modal.classList.remove('hidden');

  try {
    if (typeof isOfflineSnapshotMode === 'function' && isOfflineSnapshotMode()) {
      const snap = await getSnapshotData();
      const rows = snap.mops_reports?.[sid];
      if (!rows || !rows.length) {
        const mopsIds = (snap.meta?.mops_ids || ['2330', '2317', '2454']).slice(0, 6).join('、');
        throw new Error(`離線快照未收錄 ${sid} 季報明細（目前精選收錄：${mopsIds} 等，設定自架後端可查全部標的）`);
      }
      currentMopsReports = rows;
      renderMopsStatementsTable(currentMopsTab);
      return;
    }

    const resp = await fetch(`${API}/mops/report/${sid}`);
    const json = await resp.json();
    if (!resp.ok || !json.data || !json.data.length) {
      throw new Error(json.error || '查無此標的之 MOPS 財報資料');
    }
    currentMopsReports = json.data;
    renderMopsStatementsTable(currentMopsTab);
  } catch (e) {
    if (container) {
      const syncBtnHtml = (typeof isOfflineSnapshotMode === 'function' && isOfflineSnapshotMode())
        ? `<button type="button" class="btn-secondary btn-compact" onclick="closeMopsReportModal(); openMasterSyncModal();" style="margin-top:12px;">設定自架後端連線</button>`
        : `<button type="button" class="btn-primary btn-compact" onclick="syncMopsForActiveStock()" style="margin-top:12px;">立即同步 MOPS 財報</button>`;
      container.innerHTML = `
        <div class="empty-cell" style="color:var(--rose);">
          載入失敗：${escapeHtml(e.message)}<br>
          ${syncBtnHtml}
        </div>
      `;
    }
  }
}

function closeMopsReportModal() {
  const modal = document.getElementById('mops-report-modal');
  if (modal) modal.classList.add('hidden');
}

function switchMopsStatementTab(tab) {
  currentMopsTab = tab;
  ['is', 'bs', 'scf', 'audit'].forEach(t => {
    const btn = document.getElementById(`mops-tab-btn-${t}`);
    if (btn) {
      if (t === tab) btn.classList.add('active');
      else btn.classList.remove('active');
    }
  });
  renderMopsStatementsTable(tab);
}

async function syncMopsAndReloadModal() {
  await syncActiveStockData();
  await openMopsReportModal();
}

function renderMopsStatementsTable(tab) {
  const container = document.getElementById('mops-statements-table-container');
  if (!container || !currentMopsReports.length) return;

  const data = currentMopsReports;
  const hasEstimated = data.some(r => r.is_estimated || r.data_source === 'synthesized_from_twse');
  const fmtNum = (v, scale = 1e5, dp = 2) => (v == null || isNaN(v)) ? '—' : (Number(v) / scale).toFixed(dp);
  const fmtRaw = (v, dp = 2) => (v == null || isNaN(v)) ? '—' : Number(v).toFixed(dp);

  const sourceNoticeHtml = hasEstimated
    ? `<div style="margin-bottom:12px; padding:10px 14px; border-radius:8px; background:rgba(249,115,22,0.1); border:1px solid rgba(249,115,22,0.3); color:var(--orange-lite); font-size:12.5px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
         <span>部分欄位為 TWSE 財報推估值</span>
         <button type="button" class="btn-primary btn-compact" onclick="syncMopsAndReloadModal()">同步 MOPS 季報</button>
       </div>`
    : `<div style="margin-bottom:12px; padding:8px 12px; border-radius:8px; background:rgba(34,197,94,0.1); border:1px solid rgba(34,197,94,0.28); color:var(--emerald); font-size:12px;">
         資料來源：MOPS iXBRL 季報
       </div>`;

  let html = '';

  if (tab === 'is') {
    // 綜合損益表
    html = `
      <table>
        <thead>
          <tr>
            <th>季度</th>
            <th>營業收入 (億元)</th>
            <th>營業毛利 (億元)</th>
            <th>毛利率 (%)</th>
            <th>銷貨費用 (億元)</th>
            <th>研發費用 (億元)</th>
            <th>營業利益 (億元)</th>
            <th>營業利益率 (%)</th>
            <th>稅前淨利 (億元)</th>
            <th>稅後淨利 (億元)</th>
            <th>稅後淨利率 (%)</th>
            <th>每股盈餘 (EPS 元)</th>
          </tr>
        </thead>
        <tbody>
          ${data.map(r => {
            const rev = Number(r.revenue || 0);
            const gp = Number(r.gross_profit || 0);
            const op = Number(r.operating_profit || 0);
            const ni = Number(r.net_income || 0);
            const gpMargin = rev > 0 ? (gp / rev * 100).toFixed(2) + '%' : '—';
            const opMargin = rev > 0 ? (op / rev * 100).toFixed(2) + '%' : '—';
            const niMargin = rev > 0 ? (ni / rev * 100).toFixed(2) + '%' : '—';

            return `
              <tr>
                <td class="label-col" style="color:var(--orange-lite);font-weight:700;">${r.year} Q${r.quarter}</td>
                <td class="pos">$${fmtNum(rev)}</td>
                <td>$${fmtNum(gp)}</td>
                <td style="color:var(--text);font-weight:600;">${gpMargin}</td>
                <td>${r.selling_expenses != null ? '$' + fmtNum(r.selling_expenses) : '—'}</td>
                <td>${r.rd_expenses != null ? '$' + fmtNum(r.rd_expenses) : '—'}</td>
                <td>$${fmtNum(op)}</td>
                <td style="color:var(--emerald);font-weight:600;">${opMargin}</td>
                <td>${r.pretax_income != null ? '$' + fmtNum(r.pretax_income) : '—'}</td>
                <td class="pos" style="font-weight:700;">$${fmtNum(ni)}</td>
                <td style="color:var(--emerald);font-weight:700;">${niMargin}</td>
                <td class="pos" style="font-size:14.5px;font-weight:800;">$${fmtRaw(r.eps_basic)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  } else if (tab === 'bs') {
    html = `
      <table>
        <thead>
          <tr>
            <th>季度</th>
            <th>資產總額 (億元)</th>
            <th>流動資產 (億元)</th>
            <th>負債總額 (億元)</th>
            <th>負債比率 (%)</th>
            <th>權益總額 (億元)</th>
            <th>存貨 (億元)</th>
            <th>應收帳款 (億元)</th>
            <th>應付帳款 (億元)</th>
          </tr>
        </thead>
        <tbody>
          ${data.map(r => {
            const ta = Number(r.total_assets || 0);
            const tl = Number(r.total_liabilities || 0);
            const eq = Number(r.total_equity || 0);
            const debtRatio = ta > 0 ? (tl / ta * 100).toFixed(2) + '%' : '—';

            return `
              <tr>
                <td class="label-col" style="color:var(--orange-lite);font-weight:700;">${r.year} Q${r.quarter}</td>
                <td class="pos" style="font-weight:700;">$${fmtNum(ta)}</td>
                <td>$${fmtNum(r.current_assets)}</td>
                <td>$${fmtNum(tl)}</td>
                <td style="color:var(--rose);font-weight:600;">${debtRatio}</td>
                <td class="pos" style="color:var(--emerald);font-weight:700;">$${fmtNum(eq)}</td>
                <td>$${fmtNum(r.inventories)}</td>
                <td>$${fmtNum(r.accounts_receivable)}</td>
                <td>$${fmtNum(r.accounts_payable)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  } else if (tab === 'scf') {
    html = `
      <table>
        <thead>
          <tr>
            <th>季度</th>
            <th>營業現金流 CFO (億元)</th>
            <th>投資現金流 CFI (億元)</th>
            <th>籌資現金流 CFF (億元)</th>
            <th>資本支出 Capex (億元)</th>
            <th>自由現金流 FCF (億元)</th>
            <th>CFO / NI (%)</th>
            <th>FCF / NI (%)</th>
          </tr>
        </thead>
        <tbody>
          ${data.map(r => {
            const cfo = Number(r.cfo || 0);
            const cfi = Number(r.cfi || 0);
            const cff = Number(r.cff || 0);
            const capex = Number(r.capex || 0);
            const fcf = Number(r.fcf || 0);
            const ni = Number(r.net_income || 0);
            const cfoRatio = ni > 0 ? (cfo / ni * 100).toFixed(1) + '%' : '—';
            const fcfRatio = ni > 0 ? (fcf / ni * 100).toFixed(1) + '%' : '—';

            return `
              <tr>
                <td class="label-col" style="color:var(--orange-lite);font-weight:700;">${r.year} Q${r.quarter}</td>
                <td class="${cfo >= 0 ? 'pos' : 'neg'}" style="font-weight:700;">$${fmtNum(cfo)}</td>
                <td style="color:${cfi < 0 ? 'var(--orange-lite)' : 'var(--text-soft)'};">$${fmtNum(cfi)}</td>
                <td>$${fmtNum(cff)}</td>
                <td>$${fmtNum(capex)}</td>
                <td class="${fcf >= 0 ? 'pos' : 'neg'}" style="font-weight:700;">$${fmtNum(fcf)}</td>
                <td style="color:var(--emerald);font-weight:700;">${cfoRatio}</td>
                <td style="color:var(--orange-lite);font-weight:700;">${fcfRatio}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  } else if (tab === 'audit') {
    html = `
      <table>
        <thead>
          <tr>
            <th>季度</th>
            <th>會計師查核意見</th>
            <th>判定</th>
            <th>資料來源</th>
            <th>更新時間</th>
          </tr>
        </thead>
        <tbody>
          ${data.map(r => {
            const isUnqualified = r.is_unqualified_opinion !== false && r.is_unqualified_opinion !== 0;
            const opText = escapeHtml(r.auditor_opinion || '無保留意見');

            return `
              <tr>
                <td class="label-col" style="color:var(--orange-lite);font-weight:700;">${Number(r.year) || ''} Q${Number(r.quarter) || ''}</td>
                <td style="color:var(--text);font-weight:600;">${opText}</td>
                <td>
                  <span class="check-badge-pill ${isUnqualified ? 'pass' : 'fail'}">
                    ${isUnqualified ? '無保留意見' : '非無保留意見'}
                  </span>
                </td>
                <td>${r.is_estimated ? '<span style="color:var(--orange-lite);">TWSE 推估</span>' : '<a href="https://mopsov.twse.com.tw/server-java/t164sb01" target="_blank" rel="noopener noreferrer" style="color:var(--orange-lite);">MOPS iXBRL</a>'}</td>
                <td style="color:var(--text-soft);font-family:var(--font-mono);">${r.updated_at || '—'}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  }

  container.innerHTML = sourceNoticeHtml + html;
}
