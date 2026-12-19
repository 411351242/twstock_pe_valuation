let checkChartInstances = {};

function fmtMergedBillion(kVal) {
  if (kVal == null || isNaN(kVal)) return '—';
  const b = Number(kVal) / 1e5;
  return `${b > 0 ? '+' : ''}${b.toFixed(2)} 億`;
}

function toggleCheckCollapse(btn, bodyId, openLabel, closedLabel) {
  const body = document.getElementById(bodyId);
  if (!body || !btn) return;
  const willOpen = body.classList.contains('hidden');
  body.classList.toggle('hidden', !willOpen);
  btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  const txtEl = btn.querySelector('.cm-collapse-label');
  if (txtEl) txtEl.textContent = willOpen ? openLabel : closedLabel;
  const arrowEl = btn.querySelector('.cm-collapse-arrow');
  if (arrowEl) arrowEl.textContent = willOpen ? '▴' : '▾';
}

function scrollToLeverageSection() {
  const target = document.getElementById('card-leverage-breakdown');
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('section-jump-highlight');
  // Force reflow so rapid repeat clicks replay the highlight cleanly
  void target.offsetWidth;
  target.classList.add('section-jump-highlight');
  window.setTimeout(() => target.classList.remove('section-jump-highlight'), 1800);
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
        <div class="cm-thresh-section">
          <div class="benchmark-dist-row cm-bm-row" id="bm-dist-market_cap">
            <div class="benchmark-dist-head">
              <span class="benchmark-dist-name">總市值 <span class="bm-rule-hint" id="bm-rule-market_cap">≥200億</span><span class="bm-thresh-status" id="bm-tstat-market_cap"></span></span>
              <span class="benchmark-dist-nums" id="bm-nums-market_cap">—</span>
            </div>
            <div class="dist-track" id="bm-track-market_cap"></div>
          </div>
        </div>
      </div>
    `;
  }

  if (cardId === 2) {
    if (!s2) return '';
    const opChecks = s2.operational_checks || [];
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
        <div class="cm-thresh-section">
          <div class="benchmark-dist-row cm-bm-row" id="bm-dist-gross_margin">
            <div class="benchmark-dist-head">
              <span class="benchmark-dist-name">毛利率 <span class="bm-rule-hint" id="bm-rule-gross_margin">&gt;10%</span><span class="bm-thresh-status" id="bm-tstat-gross_margin"></span></span>
              <span class="benchmark-dist-nums" id="bm-nums-gross_margin">—</span>
            </div>
            <div class="dist-track" id="bm-track-gross_margin"></div>
          </div>
          <div class="benchmark-dist-row cm-bm-row" id="bm-dist-op_expense_ratio">
            <div class="benchmark-dist-head">
              <span class="benchmark-dist-name">營業費用率 <span class="bm-rule-hint" id="bm-rule-op_expense_ratio">&lt;20%</span><span class="bm-thresh-status" id="bm-tstat-op_expense_ratio"></span></span>
              <span class="benchmark-dist-nums" id="bm-nums-op_expense_ratio">—</span>
            </div>
            <div class="dist-track" id="bm-track-op_expense_ratio"></div>
          </div>
          <div class="benchmark-dist-row cm-bm-row" id="bm-dist-op_conversion_rate">
            <div class="benchmark-dist-head">
              <span class="benchmark-dist-name">營業淨利轉化率 <span class="bm-rule-hint" id="bm-rule-op_conversion_rate">&gt;60%</span><span class="bm-thresh-status" id="bm-tstat-op_conversion_rate"></span></span>
              <span class="benchmark-dist-nums" id="bm-nums-op_conversion_rate">—</span>
            </div>
            <div class="dist-track" id="bm-track-op_conversion_rate"></div>
          </div>
        </div>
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
        <div class="cm-thresh-section">
          <div class="benchmark-dist-row cm-bm-row" id="bm-dist-cfo_ratio">
            <div class="benchmark-dist-head">
              <span class="benchmark-dist-name">CFO / 淨利比 <span class="bm-rule-hint" id="bm-rule-cfo_ratio">≥50%</span><span class="bm-thresh-status" id="bm-tstat-cfo_ratio"></span></span>
              <span class="benchmark-dist-nums" id="bm-nums-cfo_ratio">—</span>
            </div>
            <div class="dist-track" id="bm-track-cfo_ratio"></div>
          </div>
        </div>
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
      <div class="check-merged-panel cm-collapse-panel">
        <div class="cm-collapse-bar">
          <button type="button" class="cm-collapse-btn" aria-expanded="false" aria-controls="chk6-lev-collapse-body" onclick="toggleCheckCollapse(this, 'chk6-lev-collapse-body', '收合槓桿摘要', '展開槓桿摘要')">
            <span class="cm-collapse-arrow" aria-hidden="true">▾</span>
            <span class="cm-collapse-label">展開槓桿摘要</span>
            <span class="cm-collapse-meta">DOL / DFL / DTL · 4Q vs 前4Q</span>
          </button>
          <button type="button" class="cm-jump-btn" onclick="scrollToLeverageSection()">前往上方拆解 ↗</button>
        </div>
        <div class="cm-collapse-body hidden" id="chk6-lev-collapse-body">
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
      </div>
    `;
  }

  if (cardId === 7) {
    if (!s3 && !s4) return '';
    const effRows = Array.isArray(s4?.efficiency_and_turnover) ? s4.efficiency_and_turnover : [];
    const getRow = (key) => effRows.find(r => r.key === key) || null;
    const numOrNull = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);

    const dpoRow = getRow('dpo');
    const dioRow = getRow('dio');
    const dsoRow = getRow('dso');
    const ocRow = getRow('operating_cycle');
    const cccRow = getRow('ccc');

    const compDpo = numOrNull(dpoRow?.company_value);
    const compDio = numOrNull(dioRow?.company_value);
    const compDso = numOrNull(dsoRow?.company_value);
    const compValid = compDpo !== null && compDio !== null && compDso !== null && compDpo >= 0 && compDio >= 0 && compDso >= 0;
    const compOc = compValid ? compDio + compDso : null;
    const compCcc = compValid ? compOc - compDpo : null;

    const peerDpo = numOrNull(dpoRow?.peer_mean);
    const peerDio = numOrNull(dioRow?.peer_mean);
    const peerDso = numOrNull(dsoRow?.peer_mean);
    const peerValid = peerDpo !== null && peerDio !== null && peerDso !== null && peerDpo >= 0 && peerDio >= 0 && peerDso >= 0;
    const peerOc = peerValid ? peerDio + peerDso : null;
    const peerCcc = peerValid ? peerOc - peerDpo : null;
    const rawPeerCccMean = numOrNull(cccRow?.peer_mean);

    const dsoChipCls = s3?.dso_status === 'pass' ? 'pass' : s3?.dso_status === 'warn' ? 'fail' : 'na';
    const dsoChipTxt = s3?.dso_status === 'pass' ? '達標' : s3?.dso_status === 'warn' ? '偏高' : 'N/A';

    const maxEnd = Math.max(
      compValid ? Math.max(compOc, compDpo) : 0,
      peerValid ? Math.max(peerOc, peerDpo) : 0,
      1
    );
    const scaleMax = maxEnd * 1.06;
    const toPct = (days) => Math.max(0, Math.min(100, (days / scaleMax) * 100));
    const fmtD = (v) => (v != null && Number.isFinite(v) ? `${v.toFixed(1)}` : '—');
    const fmtSignedD = (v) => (v != null && Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(1)} 天` : '—');
    const fmtDelta = (cVal, pVal) => {
      if (cVal == null || pVal == null) return '';
      const diff = cVal - pVal;
      return ` · Δ ${diff > 0 ? '+' : ''}${diff.toFixed(1)} 天`;
    };
    const buildTip = (title, cVal, pVal, rowObj) => {
      const parts = [title];
      if (cVal != null) parts.push(`本企業 ${cVal.toFixed(1)} 天`);
      if (pVal != null) parts.push(`產業平均 ${pVal.toFixed(1)} 天`);
      if (cVal != null && pVal != null) {
        const d = cVal - pVal;
        parts.push(`差距 ${d > 0 ? '+' : ''}${d.toFixed(1)} 天`);
      }
      const med = numOrNull(rowObj?.peer_median);
      if (med !== null) parts.push(`中位參考 ${med.toFixed(1)} 天`);
      return parts.join(' ｜ ');
    };

    const segText = (wPct, longLbl, shortLbl) => {
      if (wPct >= 26) return `<span>${escapeHtml(longLbl)}</span>`;
      if (wPct >= 11) return `<span>${escapeHtml(shortLbl)}</span>`;
      return '';
    };

    const renderCccTrack = ({ label, isPeer, valid, dpo, dio, dso, oc, ccc, deltaTxt }) => {
      if (!valid) {
        return `
          <div class="ccc-track-block${isPeer ? ' is-peer' : ''}">
            <div class="ccc-track-head">
              <span class="ccc-track-name">${escapeHtml(label)}</span>
              <span class="ccc-track-summary">資料不足，無法繪製時間軸</span>
            </div>
          </div>
        `;
      }

      const dpoPct = toPct(dpo);
      const dioPct = toPct(dio);
      const ocPct = toPct(oc);
      const isNegCcc = ccc < 0;
      const cccStartPct = isNegCcc ? ocPct : dpoPct;
      const cccEndPct = isNegCcc ? dpoPct : ocPct;
      const cccWidthPct = Math.max(0, cccEndPct - cccStartPct);
      const absCcc = Math.abs(ccc);

      const dpoTip = buildTip('應付帳款遞延支付期間 (DPO)', compDpo, peerDpo, dpoRow);
      const dioTip = buildTip('存貨週轉期間 (DIO)', compDio, peerDio, dioRow);
      const dsoTip = buildTip('應收帳款轉換期間 (DSO)', compDso, peerDso, dsoRow);
      const ocTip = buildTip('營運週期 (DIO + DSO)', compOc, peerOc, ocRow);
      const cccTip = buildTip(
        isNegCcc ? '負現金轉換循環（先收現後付款優勢）' : '現金轉換循環 (CCC)',
        compCcc,
        peerCcc,
        cccRow
      );

      const alignCls = (pct) => (pct < 9 ? ' edge-left' : pct > 91 ? ' edge-right' : '');
      const cccSummaryTone = isNegCcc ? 'neg-adv' : 'pos-occ';
      const cccSummaryTxt = isNegCcc
        ? `負 CCC ${ccc.toFixed(1)} 天 · 先收現後付款`
        : `CCC ${ccc > 0 ? '+' : ''}${ccc.toFixed(1)} 天`;

      return `
        <div class="ccc-track-block${isPeer ? ' is-peer' : ''}">
          <div class="ccc-track-head">
            <span class="ccc-track-name">${escapeHtml(label)}</span>
            <span class="ccc-track-summary ${cccSummaryTone}">
              ${escapeHtml(cccSummaryTxt)}${deltaTxt ? `<span class="ccc-track-delta">${escapeHtml(deltaTxt)}</span>` : ''}
            </span>
          </div>

          <div class="ccc-canvas" role="img" aria-label="${escapeHtml(`${label}：DPO ${fmtD(dpo)} 天，DIO ${fmtD(dio)} 天，DSO ${fmtD(dso)} 天，營運週期 ${fmtD(oc)} 天，CCC ${fmtSignedD(ccc)}`)}">
            <!-- Vertical milestone hairlines -->
            <div class="ccc-vline" style="left:0%;"></div>
            <div class="ccc-vline v-dpo" style="left:${dpoPct.toFixed(2)}%;"></div>
            <div class="ccc-vline v-dio" style="left:${dioPct.toFixed(2)}%;"></div>
            <div class="ccc-vline v-oc" style="left:${ocPct.toFixed(2)}%;"></div>

            <!-- Row 1: DPO (+ positive CCC) -->
            <div class="ccc-lane">
              <div class="ccc-seg ccc-dpo" style="left:0%;width:${dpoPct.toFixed(2)}%;" title="${escapeHtml(dpoTip)}">
                ${segText(dpoPct, `應付延付 ${fmtD(dpo)}天`, `${fmtD(dpo)}天`)}
              </div>
              ${!isNegCcc && cccWidthPct > 0.2 ? `
                <div class="ccc-seg ccc-pos" style="left:${cccStartPct.toFixed(2)}%;width:${cccWidthPct.toFixed(2)}%;" title="${escapeHtml(cccTip)}">
                  ${segText(cccWidthPct, `現金循環 ${fmtD(ccc)}天`, `${fmtD(ccc)}天`)}
                </div>
              ` : ''}
            </div>

            <!-- Row 2: DIO + DSO (+ backward negative CCC gap) -->
            <div class="ccc-lane">
              <div class="ccc-seg ccc-dio" style="left:0%;width:${dioPct.toFixed(2)}%;" title="${escapeHtml(dioTip)}">
                ${segText(dioPct, `存貨週轉 ${fmtD(dio)}天`, `${fmtD(dio)}天`)}
              </div>
              <div class="ccc-seg ccc-dso" style="left:${dioPct.toFixed(2)}%;width:${Math.max(0, ocPct - dioPct).toFixed(2)}%;" title="${escapeHtml(dsoTip)}">
                ${segText(Math.max(0, ocPct - dioPct), `應收轉換 ${fmtD(dso)}天`, `${fmtD(dso)}天`)}
              </div>
              ${isNegCcc && cccWidthPct > 0.2 ? `
                <div class="ccc-seg ccc-neg" style="left:${cccStartPct.toFixed(2)}%;width:${cccWidthPct.toFixed(2)}%;" title="${escapeHtml(cccTip)}">
                  ${cccWidthPct >= 22 ? `<span>◄ 負 ${fmtD(absCcc)}天</span>` : cccWidthPct >= 10 ? `<span>◄ ${fmtD(absCcc)}</span>` : ''}
                </div>
              ` : ''}
            </div>

            <!-- Row 3: Operating cycle arrow -->
            <div class="ccc-lane ccc-lane-oc">
              <div class="ccc-oc-bar" style="left:0%;width:${Math.max(3, ocPct).toFixed(2)}%;" title="${escapeHtml(ocTip)}">
                <span class="ccc-oc-label">${ocPct >= 22 ? `營運週期 ${fmtD(oc)} 天` : `${fmtD(oc)}天`}</span>
                <span class="ccc-oc-head" aria-hidden="true"></span>
              </div>
            </div>

            <!-- Bottom milestone ticks -->
            <div class="ccc-axis-row">
              <span class="ccc-axis-tag edge-left" style="left:0%;">進貨</span>
              <span class="ccc-axis-tag${alignCls(dpoPct)}" style="left:${dpoPct.toFixed(2)}%;">付款</span>
              <span class="ccc-axis-tag${alignCls(ocPct)}" style="left:${ocPct.toFixed(2)}%;">收現</span>
            </div>
          </div>

          <div class="ccc-metrics-line">
            <span><i class="ccc-swatch dpo"></i>DPO <b>${fmtD(dpo)}</b></span>
            <span><i class="ccc-swatch dio"></i>DIO <b>${fmtD(dio)}</b></span>
            <span><i class="ccc-swatch dso"></i>DSO <b>${fmtD(dso)}</b></span>
            <span><i class="ccc-swatch oc"></i>週期 <b>${fmtD(oc)}</b></span>
            <span><i class="ccc-swatch ${isNegCcc ? 'neg' : 'pos'}"></i>CCC <b>${fmtD(ccc)}</b>天</span>
          </div>
        </div>
      `;
    };

    const showReconcileNote =
      peerValid && rawPeerCccMean !== null && Math.abs(rawPeerCccMean - peerCcc) >= 1.5;

    return `
      <div class="check-merged-panel ccc-panel">
        <div class="cm-head">
          <span>現金轉換循環時間軸 · ${escapeHtml(s3?.business_model || 'B2B')} (共用刻度 0–${Math.round(scaleMax)} 天)</span>
          <span class="cm-chip ${dsoChipCls}">DSO ${s3?.company_dso != null ? Number(s3.company_dso).toFixed(1) + '天 · ' : ''}${dsoChipTxt}</span>
        </div>

        <div class="ccc-dual-wrap">
          ${renderCccTrack({
            label: '本企業',
            isPeer: false,
            valid: compValid,
            dpo: compDpo,
            dio: compDio,
            dso: compDso,
            oc: compOc,
            ccc: compCcc,
            deltaTxt: fmtDelta(compCcc, peerCcc),
          })}
          ${renderCccTrack({
            label: '產業平均',
            isPeer: true,
            valid: peerValid,
            dpo: peerDpo,
            dio: peerDio,
            dso: peerDso,
            oc: peerOc,
            ccc: peerCcc,
            deltaTxt: '',
          })}
        </div>

        <div class="cm-thresh-section">
          <div class="benchmark-dist-row cm-bm-row" id="bm-dist-dso">
            <div class="benchmark-dist-head">
              <span class="benchmark-dist-name">應收帳款天數 (DSO) <span class="bm-rule-hint" id="bm-rule-dso">${escapeHtml(s3?.business_model === 'B2C' ? 'B2C ≤14天' : 'B2B ≤90天')}</span><span class="bm-thresh-status" id="bm-tstat-dso"></span></span>
              <span class="benchmark-dist-nums" id="bm-nums-dso">—</span>
            </div>
            <div class="dist-track" id="bm-track-dso"></div>
          </div>
        </div>

        <div class="cm-collapse-bar ccc-collapse-bar">
          <button type="button" class="cm-collapse-btn" aria-expanded="false" aria-controls="chk7-ccc-note-body" onclick="toggleCheckCollapse(this, 'chk7-ccc-note-body', '收合對照說明', '展開同業對照說明')">
            <span class="cm-collapse-arrow" aria-hidden="true">▾</span>
            <span class="cm-collapse-label">展開同業對照說明</span>
          </button>
        </div>
        <div class="ccc-footnote hidden" id="chk7-ccc-note-body">
          <span>本區呈現雙軌比例時間軸與歷史趨勢；同業位階分布與週轉率、存貨營收比位於上方「同業基準對照」</span>
          ${showReconcileNote ? `<span>· 產業平均軌依平均 DPO/DIO/DSO 幾何閉合（原平均 CCC ${rawPeerCccMean.toFixed(1)} 天）</span>` : ''}
        </div>
      </div>
    `;
  }

  if (cardId === 8) {
    return '';
  }

  if (cardId === 9) {
    return '';
  }

  return '';
}

function buildExitDecisionCardHtml(fullData) {
  const s5 = fullData?.spec_evaluation?.section5_exit_rules;
  if (!s5) return '';

  const rules = Array.isArray(s5.rules) ? s5.rules : [];
  const activeRules = rules.filter(r => r.id === 'drawdown_20' || r.id === 'upside_under_5');
  const drawdownRule = activeRules.find(r => r.id === 'drawdown_20');
  const upsideRule = activeRules.find(r => r.id === 'upside_under_5');
  const isDrawdownTriggered = Boolean(drawdownRule?.triggered);
  const isUpsideTriggered = Boolean(upsideRule?.triggered);
  const triggeredCount = (isDrawdownTriggered ? 1 : 0) + (isUpsideTriggered ? 1 : 0);
  const act = isDrawdownTriggered ? '停損' : isUpsideTriggered ? '賣出' : '續抱觀察';
  const actCls = act === '停損' ? 'stoploss' : act === '賣出' ? 'sell' : 'hold';
  const cardStateCls = triggeredCount > 0 ? 'fail' : 'pass';

  return `
    <div class="check-card check-card-wide ${cardStateCls}">
      <div class="check-card-top">
        <div class="check-header">
          <div class="check-title">
            <span>10. 出場決策建議</span>
          </div>
          <span class="cm-exit-badge ${actCls}">${escapeHtml(act)}</span>
        </div>
        <div class="check-sub-banner">
          <div class="check-sub-rule">量化出場條件（${triggeredCount}/2 項觸發）</div>
          <div class="check-sub-val">大股東出貨僅作人工注意提示，不串聯籌碼依賴</div>
        </div>
      </div>
      <div class="check-merged-panel check-exit-panel-standalone">
        <div class="cm-list cm-list-horizontal">
          ${activeRules.map(r => {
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
          <div class="cm-list-row cm-list-row-link" role="button" tabindex="0" onclick="switchTab('shareholding'); window.scrollTo({ top: 0, behavior: 'smooth' });" onkeydown="if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); switchTab('shareholding'); window.scrollTo({ top: 0, behavior: 'smooth' }); }">
            <span class="cm-row-lbl">大股東出貨</span>
            <span class="cm-row-right">
              <span class="cm-chip notice">注意</span>
              <span class="cm-row-arrow" aria-hidden="true">›</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  `;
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
      const opinionRaw = String(d.auditor_opinion || '無保留意見').trim();
      const hasSevere = opinionRaw.includes('否定') || opinionRaw.includes('無法表示');
      const hasQualified = opinionRaw.includes('保留') && !opinionRaw.includes('無保留');
      const hasEmphasis = opinionRaw.includes('強調') || opinionRaw.includes('其他事項') || opinionRaw.includes('繼續經營');
      const activeIdx = hasSevere ? 3 : hasQualified ? 2 : hasEmphasis ? 1 : 0;
      const isUnq = activeIdx === 0 && d.is_unqualified !== false && d.is_unqualified !== 0;
      const cpaFirm = fullData?.company_history?.cpa_firm || '—';
      const levels = [
        { label: '無保留意見', tone: 'safe' },
        { label: '強調 / 其他', tone: 'caution' },
        { label: '保留意見', tone: 'warn' },
        { label: '否定 / 無法', tone: 'danger' },
      ];
      const statusTone = isUnq ? 'safe' : activeIdx === 1 ? 'caution' : activeIdx === 2 ? 'warn' : 'danger';
      const statusSummary = isUnq
        ? '查核無重大疑慮'
        : activeIdx === 1
          ? '須留意強調事項說明'
          : activeIdx === 2
            ? '須留意保留意見項目'
            : '高風險異常意見';
      innerVisualHtml = `
        <div class="audit-qual-panel">
          <div class="audit-qual-head ${statusTone}">
            <span class="audit-qual-opinion">${escapeHtml(opinionRaw)}</span>
            <span class="audit-qual-status">${escapeHtml(statusSummary)}</span>
          </div>
          <div class="audit-qual-tiers" role="list" aria-label="審計意見等級">
            ${levels.map((lv, idx) => `
              <div class="audit-tier-cell ${lv.tone}${idx === activeIdx ? ' active' : ''}" role="listitem">
                ${escapeHtml(lv.label)}
              </div>
            `).join('')}
          </div>
          <div class="audit-qual-meta">
            <span>簽證會計師事務所</span>
            <span class="audit-qual-cpa">${escapeHtml(cpaFirm)}</span>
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
  }).join('') + buildExitDecisionCardHtml(fullData);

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
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    if (container) container.innerHTML = '<div class="empty-cell">唯讀發布模式不提供即時 MOPS 明細查詢</div>';
    if (modal) modal.classList.remove('hidden');
    return;
  }
  if (container) container.innerHTML = '<div class="empty-cell">載入中...</div>';
  if (modal) modal.classList.remove('hidden');

  try {
    const resp = await fetch(`${API}/mops/report/${sid}`);
    const json = await resp.json();
    if (!resp.ok || !json.data || !json.data.length) {
      throw new Error(json.error || '查無此標的之 MOPS 財報資料');
    }
    currentMopsReports = json.data;
    renderMopsStatementsTable(currentMopsTab);
  } catch (e) {
    if (container) {
      const syncBtnHtml = `<button type="button" class="btn-primary btn-compact" onclick="syncMopsForActiveStock()" style="margin-top:12px;">立即同步 MOPS 財報</button>`;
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
