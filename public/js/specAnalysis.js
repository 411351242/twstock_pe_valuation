/* ─── 企業評價財務檢核與分析規範（一至五）獨立渲染與圖表引擎 ─── */

let specChartInstances = {};

function destroySpecCharts() {
  Object.keys(specChartInstances).forEach((key) => {
    try {
      specChartInstances[key].destroy();
    } catch (_e) {
      // ignore destroy error
    }
  });
  specChartInstances = {};
}

function fmtSignedPct(val, dp = 1) {
  if (val == null || !Number.isFinite(Number(val))) return 'N/A';
  const n = Number(val);
  return `${n >= 0 ? '+' : ''}${n.toFixed(dp)}%`;
}

function fmtBillionSigned(kVal) {
  if (kVal == null || !Number.isFinite(Number(kVal))) return '—';
  const b = Number(kVal) / 1e5;
  return `${b >= 0 ? '+' : ''}${b.toFixed(2)} 億`;
}

function fmtBillionAbs(kVal) {
  if (kVal == null || !Number.isFinite(Number(kVal))) return '—';
  return `${(Number(kVal) / 1e5).toFixed(2)} 億`;
}

function renderSpecEvaluation(d) {
  const host = document.getElementById('spec-evaluation-section');
  if (!host) return;

  destroySpecCharts();

  const spec = d && d.spec_evaluation;
  if (!spec) {
    host.classList.add('hidden');
    return;
  }
  host.classList.remove('hidden');

  const metaEl = document.getElementById('spec-eval-meta');
  if (metaEl) {
    metaEl.textContent = `${d.stock_id || ''} · ${spec.baseline_note || ''}`;
  }

  renderSpecSection1(spec);
  renderSpecSection2(spec);
  renderSpecSection3(spec);
  renderSpecSection4(spec);
  renderSpecSection5(spec);
}

/* ─── 一、核心計算定義與例外處理 ─── */
function renderSpecSection1(spec) {
  const el = document.getElementById('spec-sec1-body');
  if (!el) return;
  const s1 = spec.section1_methodology || {};
  const ps = s1.periods_summary;
  const exc = Array.isArray(s1.exception_items) ? s1.exception_items : [];

  const periodsHtml = ps
    ? `<div class="spec-period-strip">
         <div class="spec-period-cell active"><span class="spec-period-tag">本年度 (Y0)</span><span class="spec-period-range">${escapeHtml(ps.current_label)}</span></div>
         <div class="spec-period-cell"><span class="spec-period-tag">前 1 年 (Y-1)</span><span class="spec-period-range">${escapeHtml(ps.prev1_label)}</span></div>
         <div class="spec-period-cell"><span class="spec-period-tag">前 2 年 (Y-2)</span><span class="spec-period-range">${escapeHtml(ps.prev2_label || '資料不足')}</span></div>
       </div>`
    : `<div class="spec-empty-note">目前季報不足，無法建構跨期滾動視窗</div>`;

  const excHtml = exc.length
    ? `<div class="spec-exc-list">
         <div class="spec-exc-title">觸發防呆例外處理項目（依規範標註 N/A 並附絕對變化）</div>
         <div class="spec-exc-grid">
           ${exc
             .map(
               (item) => `
             <div class="spec-exc-item">
               <span class="spec-exc-name">${escapeHtml(item.label)}</span>
               <span class="spec-exc-tag">${escapeHtml(item.na_label)}</span>
               <span class="spec-exc-diff">${escapeHtml(item.abs_diff_text)}</span>
             </div>`
             )
             .join('')}
         </div>
       </div>`
    : `<div class="spec-ok-strip">所有可用跨期指標基期均為正數，無觸發分母為零或虧損防呆項目。</div>`;

  el.innerHTML = `
    <div class="spec-formula-banner">
      <div class="spec-formula-eq">${escapeHtml(s1.formula_text || '')}</div>
      <div class="spec-formula-sub">${escapeHtml(s1.exception_rule_text || '')}</div>
    </div>
    ${periodsHtml}
    ${excHtml}
  `;
}

/* ─── 二、財務檢核門檻 ─── */
function renderSpecSection2(spec) {
  const s2 = spec.section2_thresholds || {};
  const opChecks = Array.isArray(s2.operational_checks) ? s2.operational_checks : [];
  const stChecks = Array.isArray(s2.structure_checks) ? s2.structure_checks : [];

  const opSummaryEl = document.getElementById('spec-sec2-op-summary');
  if (opSummaryEl) {
    opSummaryEl.textContent = `通過 ${s2.operational_passed_count ?? 0} / ${s2.operational_evaluable_count ?? 0} 項可評估指標`;
  }

  const opGridEl = document.getElementById('spec-sec2-op-grid');
  if (opGridEl) {
    opGridEl.innerHTML = opChecks
      .map((c) => {
        const p = c.primary_metric || {};
        const sec = c.secondary_metric || {};
        const cls = c.status === 'pass' ? 'pass' : c.status === 'fail' ? 'fail' : 'na';
        const pTxt = p.pct != null ? fmtSignedPct(p.pct) : p.na_label ? 'N/A（防呆）' : '資料不足';
        const sTxt = sec.pct != null ? fmtSignedPct(sec.pct) : sec.na_label ? 'N/A（防呆）' : '資料不足';
        const pAbs = p.abs_diff != null ? fmtBillionSigned(p.abs_diff) : '—';
        const sAbs = sec.abs_diff != null ? fmtBillionSigned(sec.abs_diff) : '—';

        return `
          <div class="spec-rule-card ${cls}">
            <div class="spec-rule-head">
              <div>
                <div class="spec-rule-title">${escapeHtml(c.title)}</div>
                <div class="spec-rule-cond">${escapeHtml(c.condition_text)}</div>
              </div>
              <span class="spec-status-chip ${cls}">${escapeHtml(c.status_label)}</span>
            </div>
            <div class="spec-pair-nums">
              <div class="spec-pair-col">
                <span class="spec-pair-lbl">${escapeHtml(p.label || '指標 A')}增量</span>
                <span class="spec-pair-val ${p.pct != null && p.pct >= 0 ? 'pos' : p.pct != null ? 'neg' : ''}">${escapeHtml(pTxt)}</span>
                <span class="spec-pair-abs">變動 ${escapeHtml(pAbs)}</span>
              </div>
              <div class="spec-pair-col">
                <span class="spec-pair-lbl">${escapeHtml(sec.label || '指標 B')}增量</span>
                <span class="spec-pair-val ${sec.pct != null && sec.pct >= 0 ? 'pos' : sec.pct != null ? 'neg' : ''}">${escapeHtml(sTxt)}</span>
                <span class="spec-pair-abs">變動 ${escapeHtml(sAbs)}</span>
              </div>
            </div>
            <div class="spec-rule-detail">${escapeHtml(c.detail)}</div>
          </div>
        `;
      })
      .join('');
  }

  // Render Section 2.1 Incremental Comparison Chart
  const incCanvas = document.getElementById('spec-chart-sec2-inc');
  if (incCanvas && typeof Chart !== 'undefined' && opChecks.length) {
    const revMetric = opChecks[0]?.primary_metric;
    const series = [
      revMetric,
      opChecks[0]?.secondary_metric,
      opChecks[1]?.secondary_metric,
      opChecks[2]?.primary_metric,
      opChecks[3]?.secondary_metric,
      opChecks[4]?.secondary_metric,
    ].filter(Boolean);

    const labels = series.map((m) => (m.pct == null ? `${m.label} (N/A)` : m.label));
    const vals = series.map((m) => (m.pct != null ? Number(m.pct) : 0));
    const revVal = revMetric && revMetric.pct != null ? Number(revMetric.pct) : null;
    const bgColors = series.map((m, i) => {
      if (m.pct == null) return 'rgba(113, 113, 122, 0.35)';
      if (i === 0) return 'rgba(249, 115, 22, 0.9)';
      if (i === 3) return revVal == null || m.pct > revVal ? 'rgba(34, 197, 94, 0.82)' : 'rgba(239, 68, 68, 0.78)';
      return revVal == null || m.pct < revVal ? 'rgba(34, 197, 94, 0.72)' : 'rgba(239, 68, 68, 0.78)';
    });

    specChartInstances.sec2Inc = new Chart(incCanvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: '增量比率 (%)',
            data: vals,
            backgroundColor: bgColors,
            borderColor: 'rgba(255,255,255,0.14)',
            borderWidth: 1,
            borderRadius: 5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const m = series[ctx.dataIndex];
                if (!m) return '';
                if (m.pct == null) {
                  return `${m.na_label || m.unavailable_reason || 'N/A'}（變動 ${fmtBillionSigned(m.abs_diff)}）`;
                }
                return `增量 ${fmtSignedPct(m.pct)}（當期 ${fmtBillionAbs(m.curr_val)} vs 基期均 ${fmtBillionAbs(m.base_avg)}）`;
              },
            },
          },
        },
        scales: {
          y: {
            grid: { color: 'rgba(255,255,255,0.06)' },
            ticks: { color: '#a1a1aa', font: { size: 11 }, callback: (v) => `${v}%` },
          },
          x: {
            grid: { display: false },
            ticks: { color: '#f4f4f5', font: { size: 11 } },
          },
        },
      },
    });
  }

  // Render Section 2.2 Structure & Cash Flow cards
  const stGridEl = document.getElementById('spec-sec2-struct-grid');
  if (stGridEl) {
    stGridEl.innerHTML = stChecks
      .map((c) => {
        const cls = c.status === 'pass' ? 'pass' : c.status === 'fail' ? 'fail' : 'na';
        const valStr = c.value != null ? `${Number(c.value).toFixed(1)}%` : 'N/A';
        let meterHtml = '';

        if (c.id === 'cash_ratio' && c.value != null) {
          const pinPct = Math.max(0, Math.min(100, (c.value / 50) * 100));
          meterHtml = `
            <div class="spec-zone-track">
              <div class="spec-zone-band" style="left:20%;width:30%;" title="理想區間 10% ~ 25%"></div>
              <div class="spec-zone-pin ${cls}" style="left:${pinPct}%;"></div>
            </div>
            <div class="spec-zone-ticks"><span>0%</span><span>10%</span><span>25%</span><span>50%+</span></div>
          `;
        } else if (c.id === 'debt_ratio' && c.value != null) {
          const pinPct = Math.max(0, Math.min(100, c.value));
          meterHtml = `
            <div class="spec-zone-track">
              <div class="spec-zone-band safe" style="left:0%;width:60%;" title="安全門檻 < 60%"></div>
              <div class="spec-zone-limit" style="left:60%;"></div>
              <div class="spec-zone-pin ${cls}" style="left:${pinPct}%;"></div>
            </div>
            <div class="spec-zone-ticks"><span>0%</span><span>60% 上限</span><span>100%</span></div>
          `;
        } else if (c.id === 'cfo_to_ni' && c.value != null) {
          const pinPct = Math.max(0, Math.min(100, (c.value / 160) * 100));
          meterHtml = `
            <div class="spec-zone-track">
              <div class="spec-zone-band warn" style="left:31.25%;width:31.25%;" title="合格 50%~100%"></div>
              <div class="spec-zone-band" style="left:62.5%;width:37.5%;" title="優秀 >100%"></div>
              <div class="spec-zone-pin ${cls}" style="left:${pinPct}%;"></div>
            </div>
            <div class="spec-zone-ticks"><span>0%</span><span>50% 合格</span><span>100% 優秀</span><span>160%+</span></div>
          `;
        }

        return `
          <div class="spec-struct-card ${cls}">
            <div class="spec-rule-head">
              <div>
                <div class="spec-rule-title">${escapeHtml(c.title)}</div>
                <div class="spec-rule-cond">${escapeHtml(c.condition_text)}</div>
              </div>
              <span class="spec-status-chip ${cls}">${escapeHtml(c.status_label)}</span>
            </div>
            <div class="spec-struct-val">${escapeHtml(valStr)}</div>
            ${meterHtml}
            <div class="spec-rule-detail">${escapeHtml(c.detail)}</div>
          </div>
        `;
      })
      .join('');
  }
}

/* ─── 三、基礎特徵陳列與估值參考基準 ─── */
function renderSpecSection3(spec) {
  const el = document.getElementById('spec-sec3-grid');
  if (!el) return;
  const s3 = spec.section3_characteristics || {};

  const dsoVal = s3.company_dso;
  const dsoThresh = Number(s3.dso_threshold_days || 90);
  const dsoMaxScale = Math.max(dsoThresh * 1.6, dsoVal != null ? dsoVal * 1.15 : dsoThresh * 1.5);
  const dsoPinPct = dsoVal != null ? Math.max(2, Math.min(98, (dsoVal / dsoMaxScale) * 100)) : 0;
  const dsoThreshPct = Math.max(5, Math.min(95, (dsoThresh / dsoMaxScale) * 100));
  const dsoCls = s3.dso_status === 'pass' ? 'pass' : s3.dso_status === 'warn' ? 'fail' : 'na';

  const isMature = s3.primary_multiple === 'PE';

  el.innerHTML = `
    <div class="spec-feature-card">
      <div class="spec-rule-head">
        <div>
          <div class="spec-rule-title">商業模式與應收帳款天數 (DSO)</div>
          <div class="spec-rule-cond">${escapeHtml(s3.business_model_reason || '')}</div>
        </div>
        <span class="spec-mode-tag">${escapeHtml(s3.business_model || 'B2B')} 模式</span>
      </div>
      <div class="spec-feature-kpis">
        <div>
          <span class="spec-kpi-lbl">本公司 DSO</span>
          <span class="spec-kpi-num">${dsoVal != null ? `${Number(dsoVal).toFixed(1)} 天` : 'N/A'}</span>
        </div>
        <div>
          <span class="spec-kpi-lbl">基準區間</span>
          <span class="spec-kpi-ref">${escapeHtml(s3.dso_benchmark_label || '')}</span>
        </div>
      </div>
      ${
        dsoVal != null
          ? `<div class="spec-zone-track">
               <div class="spec-zone-band safe" style="left:0%;width:${dsoThreshPct}%;"></div>
               <div class="spec-zone-limit" style="left:${dsoThreshPct}%;"></div>
               <div class="spec-zone-pin ${dsoCls}" style="left:${dsoPinPct}%;"></div>
             </div>
             <div class="spec-zone-ticks"><span>0 天</span><span>門檻 ${dsoThresh} 天</span><span>${Math.round(dsoMaxScale)} 天</span></div>`
          : `<div class="spec-empty-note">尚無應收帳款天數資料</div>`
      }
    </div>

    <div class="spec-feature-card">
      <div class="spec-rule-head">
        <div>
          <div class="spec-rule-title">企業生命週期估值基準</div>
          <div class="spec-rule-cond">上市日 ${escapeHtml(s3.listed_date || '—')} · ${escapeHtml(s3.lifecycle_label || '')}</div>
        </div>
        <span class="spec-mode-tag">${isMature ? '採 P/E 為主' : '採 P/S 為主'}</span>
      </div>
      <div class="spec-lifecycle-pair">
        <div class="spec-multiple-box ${isMature ? 'primary' : ''}">
          <div class="spec-mult-head">
            <span>本益比 (P/E Ratio)</span>
            ${isMature ? '<span class="spec-primary-mark">生命週期首選</span>' : ''}
          </div>
          <div class="spec-mult-val">${s3.pe_ratio != null ? `${Number(s3.pe_ratio).toFixed(2)}x` : 'N/A'}</div>
          <div class="spec-mult-sub">適用上市 &gt; 5 年成熟企業</div>
        </div>
        <div class="spec-multiple-box ${!isMature ? 'primary' : ''}">
          <div class="spec-mult-head">
            <span>股價營收比 (P/S Ratio)</span>
            ${!isMature ? '<span class="spec-primary-mark">生命週期首選</span>' : ''}
          </div>
          <div class="spec-mult-val">${s3.ps_ratio != null ? `${Number(s3.ps_ratio).toFixed(2)}x` : 'N/A'}</div>
          <div class="spec-mult-sub">總市值 ${s3.market_cap_billion != null ? s3.market_cap_billion + ' 億' : '—'} / 年營收 ${s3.annual_revenue_billion != null ? s3.annual_revenue_billion + ' 億' : '—'}</div>
        </div>
      </div>
    </div>
  `;
}

/* ─── 四、同產業比較與結構分析 ─── */
function renderPeerCompareTable(rows) {
  if (!rows || !rows.length) return '<div class="spec-empty-note">無同業比較資料</div>';
  return `
    <div class="data-table-wrap">
      <table class="spec-compare-table">
        <thead>
          <tr>
            <th>指標項目</th>
            <th>本公司</th>
            <th>同業中位數</th>
            <th>同業平均</th>
            <th>門檻 / 備註</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map((r) => {
              const cls = r.status === 'pass' ? 'pos' : r.status === 'fail' ? 'neg' : '';
              const conciseNote =
                r.key === 'rd_ratio_delta'
                  ? '詳見下方對照'
                  : r.note;
              const badgeHtml =
                r.status === 'pass'
                  ? `<span class="spec-mini-badge pass">${escapeHtml(r.threshold_label || '符合')}</span>`
                  : r.status === 'fail'
                  ? `<span class="spec-mini-badge fail">${escapeHtml(r.threshold_label || '注意')}</span>`
                  : r.threshold_label
                  ? `<span class="spec-mini-badge info">${escapeHtml(r.threshold_label)}</span>`
                  : conciseNote
                  ? `<span class="spec-note-inline">${escapeHtml(conciseNote)}</span>`
                  : `<span class="spec-note-inline">${r.peer_source === 'market' ? `${r.peer_samples} 檔實測` : '產業基準'}</span>`;

              return `
                <tr>
                  <td class="label-col">${escapeHtml(r.label)}</td>
                  <td class="num-col ${cls}">${escapeHtml(r.company_display)}</td>
                  <td class="num-col">${Number(r.peer_median).toFixed(r.unit === 'x' ? 2 : 1)}${escapeHtml(r.unit)}</td>
                  <td class="num-col">${Number(r.peer_mean).toFixed(r.unit === 'x' ? 2 : 1)}${escapeHtml(r.unit)}</td>
                  <td>${badgeHtml}</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function buildComparisonChart(canvasId, rows, unitSuffix, chartKey) {
  const canvas = document.getElementById(canvasId);
  if (!canvas || typeof Chart === 'undefined' || !rows.length) return;

  const labels = rows.map((r) => r.label);
  const compVals = rows.map((r) => (r.company_value != null ? Number(r.company_value) : null));
  const medVals = rows.map((r) => Number(r.peer_median));
  const meanVals = rows.map((r) => Number(r.peer_mean));

  specChartInstances[chartKey] = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: '本公司',
          data: compVals,
          backgroundColor: 'rgba(249, 115, 22, 0.9)',
          borderRadius: 4,
        },
        {
          label: '同業中位數',
          data: medVals,
          backgroundColor: 'rgba(244, 244, 245, 0.65)',
          borderRadius: 4,
        },
        {
          label: '同業平均',
          data: meanVals,
          backgroundColor: 'rgba(56, 189, 248, 0.65)',
          borderRadius: 4,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'top',
          labels: { boxWidth: 10, font: { size: 11 }, color: '#a1a1aa' },
        },
        tooltip: {
          callbacks: {
            label: (cx) =>
              `${cx.dataset.label}: ${cx.raw == null ? 'N/A' : Number(cx.raw).toFixed(2) + unitSuffix}`,
          },
        },
      },
      scales: {
        y: {
          grid: { color: 'rgba(255,255,255,0.06)' },
          ticks: { color: '#a1a1aa', font: { size: 10.5 }, callback: (v) => `${v}${unitSuffix}` },
        },
        x: {
          grid: { display: false },
          ticks: { color: '#e4e4e7', font: { size: 10.5 } },
        },
      },
    },
  });
}

function renderSpecSection4(spec) {
  const s4 = spec.section4_industry_comparison || {};
  const indMeta = document.getElementById('spec-sec4-industry-meta');
  if (indMeta) {
    indMeta.textContent = `${s4.industry_name || '同業'} · ${s4.peer_count || 0} 檔對照`;
  }

  // 4.1 Profitability & Expense Control
  const profitRows = Array.isArray(s4.profitability_and_expense) ? s4.profitability_and_expense : [];
  const profitTableEl = document.getElementById('spec-sec4-profit-table');
  if (profitTableEl) {
    const rd = s4.rd_delta_comparison || {};
    const rdCallout = rd.assessment
      ? `<div class="spec-rd-callout"><strong>研發費用率增量比較：</strong>${escapeHtml(rd.assessment)}</div>`
      : '';
    profitTableEl.innerHTML = renderPeerCompareTable(profitRows) + rdCallout;
  }
  const profitChartRows = profitRows.filter((r) => r.key !== 'rd_ratio_delta');
  buildComparisonChart('spec-chart-sec4-profit', profitChartRows, '%', 'sec4Profit');

  // 4.2 Efficiency & Working Capital
  const effRows = Array.isArray(s4.efficiency_and_turnover) ? s4.efficiency_and_turnover : [];
  const effTableEl = document.getElementById('spec-sec4-eff-table');
  if (effTableEl) {
    effTableEl.innerHTML = renderPeerCompareTable(effRows);
  }
  const dayRows = effRows.filter((r) => r.unit === '天');
  buildComparisonChart('spec-chart-sec4-cycle', dayRows, '天', 'sec4Cycle');

  // 4.3 Leverage (DOL / DFL / DTL)
  const lev = s4.leverage || {};
  const levWrap = document.getElementById('spec-sec4-leverage-wrap');
  if (levWrap) {
    const ctx = lev.context_changes || {};
    const cards = [
      {
        title: '營運槓桿 (DOL)',
        sub: '營收變動 → 營業利益 (EBIT)',
        val: lev.dol,
        na: lev.dol_na_label,
        med: lev.dol_peer_median,
        mean: lev.dol_peer_mean,
      },
      {
        title: '財務槓桿 (DFL)',
        sub: '營業利益變動 → 稅前淨利 (EBT)',
        val: lev.dfl,
        na: lev.dfl_na_label,
        med: lev.dfl_peer_median,
        mean: lev.dfl_peer_mean,
      },
      {
        title: '總槓桿 (DTL)',
        sub: 'DOL × DFL',
        val: lev.dtl,
        na: lev.dtl_na_label,
        med: lev.dtl_peer_median,
        mean: lev.dtl_peer_mean,
      },
    ];

    levWrap.innerHTML = `
      <div class="spec-lev-grid">
        ${cards
          .map(
            (c) => `
          <div class="spec-lev-card">
            <div class="spec-rule-title">${c.title}</div>
            <div class="spec-rule-cond">${c.sub}</div>
            <div class="spec-lev-val">${c.val != null ? `${Number(c.val).toFixed(2)}x` : `<span class="spec-na-inline">${escapeHtml(c.na || 'N/A')}</span>`}</div>
            <div class="spec-lev-peer">同業中位 ${Number(c.med || 0).toFixed(2)}x · 平均 ${Number(c.mean || 0).toFixed(2)}x</div>
          </div>`
          )
          .join('')}
      </div>
      <div class="spec-lev-context">
        <span>前期→當期金額變化：</span>
        <span>Δ營收 <b>${fmtBillionSigned(ctx.rev_diff)}</b></span>
        <span>ΔEBIT <b>${fmtBillionSigned(ctx.ebit_diff)}</b></span>
        <span>ΔEBT <b>${fmtBillionSigned(ctx.ebt_diff)}</b></span>
      </div>
    `;
  }

  const levCanvas = document.getElementById('spec-chart-sec4-leverage');
  if (levCanvas && typeof Chart !== 'undefined') {
    specChartInstances.sec4Leverage = new Chart(levCanvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: ['DOL 營運槓桿', 'DFL 財務槓桿', 'DTL 總槓桿'],
        datasets: [
          {
            label: '本公司',
            data: [lev.dol, lev.dfl, lev.dtl],
            backgroundColor: 'rgba(249, 115, 22, 0.9)',
            borderRadius: 4,
          },
          {
            label: '同業中位數',
            data: [lev.dol_peer_median, lev.dfl_peer_median, lev.dtl_peer_median],
            backgroundColor: 'rgba(244, 244, 245, 0.65)',
            borderRadius: 4,
          },
          {
            label: '同業平均',
            data: [lev.dol_peer_mean, lev.dfl_peer_mean, lev.dtl_peer_mean],
            backgroundColor: 'rgba(56, 189, 248, 0.65)',
            borderRadius: 4,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'top', labels: { boxWidth: 10, font: { size: 11 }, color: '#a1a1aa' } },
          tooltip: {
            callbacks: {
              label: (cx) => `${cx.dataset.label}: ${cx.raw == null ? 'N/A（防呆）' : Number(cx.raw).toFixed(2) + 'x'}`,
            },
          },
        },
        scales: {
          y: { grid: { color: 'rgba(255,255,255,0.06)' }, ticks: { color: '#a1a1aa', font: { size: 10.5 }, callback: (v) => `${v}x` } },
          x: { grid: { display: false }, ticks: { color: '#e4e4e7', font: { size: 11 } } },
        },
      },
    });
  }

  // 4.4 Three-Factor DuPont
  const dp = s4.dupont_3factor || {};
  const co = dp.company || {};
  const ind = dp.industry || {};
  const dpWrap = document.getElementById('spec-sec4-dupont-wrap');
  if (dpWrap) {
    dpWrap.innerHTML = `
      <div class="spec-dupont-summary">${escapeHtml(dp.comparison_summary || '')}</div>
      <div class="spec-dupont-compare-grid">
        <div class="spec-dupont-side company">
          <div class="spec-dupont-side-head">
            <span>本公司三因子杜邦</span>
            <span class="spec-mode-tag">${escapeHtml(co.driver_type || '—')}</span>
          </div>
          <div class="spec-dupont-eq">
            <div><span>ROE</span><strong>${co.roe != null ? co.roe.toFixed(1) + '%' : 'N/A'}</strong></div>
            <span>=</span>
            <div><span>淨利率</span><strong>${co.net_margin != null ? co.net_margin.toFixed(1) + '%' : 'N/A'}</strong></div>
            <span>×</span>
            <div><span>總資產週轉</span><strong>${co.asset_turnover != null ? co.asset_turnover.toFixed(2) + 'x' : 'N/A'}</strong></div>
            <span>×</span>
            <div><span>權益乘數</span><strong>${co.equity_multiplier != null ? co.equity_multiplier.toFixed(2) + 'x' : 'N/A'}</strong></div>
          </div>
        </div>
        <div class="spec-dupont-side industry">
          <div class="spec-dupont-side-head">
            <span>同業中位數三因子</span>
            <span class="spec-mode-tag muted">${escapeHtml(ind.driver_type || '—')}</span>
          </div>
          <div class="spec-dupont-eq">
            <div><span>ROE</span><strong>${Number(ind.roe_median || 0).toFixed(1)}%</strong></div>
            <span>=</span>
            <div><span>淨利率</span><strong>${Number(ind.net_margin_median || 0).toFixed(1)}%</strong></div>
            <span>×</span>
            <div><span>總資產週轉</span><strong>${Number(ind.asset_turnover_median || 0).toFixed(2)}x</strong></div>
            <span>×</span>
            <div><span>權益乘數</span><strong>${Number(ind.equity_multiplier_median || 0).toFixed(2)}x</strong></div>
          </div>
        </div>
      </div>
    `;
  }

  const dpCanvas = document.getElementById('spec-chart-sec4-dupont');
  if (dpCanvas && typeof Chart !== 'undefined') {
    const ratioOf = (val, bench) => (val != null && bench > 0 ? Math.round((val / bench) * 1000) / 10 : 0);
    specChartInstances.sec4Dupont = new Chart(dpCanvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: ['淨利率 (vs同業)', '總資產週轉率 (vs同業)', '權益乘數 (vs同業)', 'ROE (vs同業)'],
        datasets: [
          {
            label: '本公司相對於同業基準 (%)',
            data: [
              ratioOf(co.net_margin, ind.net_margin_median),
              ratioOf(co.asset_turnover, ind.asset_turnover_median),
              ratioOf(co.equity_multiplier, ind.equity_multiplier_median),
              ratioOf(co.roe, ind.roe_median),
            ],
            backgroundColor: 'rgba(249, 115, 22, 0.88)',
            borderRadius: 4,
          },
          {
            label: '同業基準線 (100%)',
            data: [100, 100, 100, 100],
            backgroundColor: 'rgba(255, 255, 255, 0.22)',
            borderRadius: 4,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'top', labels: { boxWidth: 10, font: { size: 11 }, color: '#a1a1aa' } },
          tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${Number(cx.raw).toFixed(1)}%` } },
        },
        scales: {
          y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.06)' }, ticks: { color: '#a1a1aa', font: { size: 10.5 }, callback: (v) => `${v}%` } },
          x: { grid: { display: false }, ticks: { color: '#e4e4e7', font: { size: 10.5 } } },
        },
      },
    });
  }
}

/* ─── 五、操作與出場決策規則 ─── */
function renderSpecSection5(spec) {
  const s5 = spec.section5_exit_rules || {};
  const bannerEl = document.getElementById('spec-sec5-banner');
  const gridEl = document.getElementById('spec-sec5-grid');

  const action = s5.overall_action || '續抱觀察';
  const bannerCls = action === '停損' ? 'stoploss' : action === '賣出' ? 'sell' : 'hold';

  if (bannerEl) {
    bannerEl.className = `spec-exit-banner ${bannerCls}`;
    bannerEl.innerHTML = `
      <div>
        <div class="spec-exit-label">規範五綜合決策建議</div>
        <div class="spec-exit-sub">${
          s5.triggered_count > 0
            ? `已觸發 ${s5.triggered_count} 項出場條件，請依右側警示執行風險控管`
            : '目前三項出場條件均未觸發，可持續追蹤基本面與估值空間'
        }</div>
      </div>
      <div class="spec-exit-action-badge ${bannerCls}">${escapeHtml(action)}</div>
    `;
  }

  if (gridEl) {
    const rules = Array.isArray(s5.rules) ? s5.rules : [];
    gridEl.innerHTML = rules
      .map((r) => {
        const cls =
          r.status === 'triggered_stoploss'
            ? 'stoploss'
            : r.status === 'triggered_sell'
            ? 'sell'
            : r.status === 'info'
            ? 'info'
            : 'safe';
        const statusTxt = r.triggered ? `觸發：${r.recommended_action}` : r.status === 'info' ? '觀察中' : '未觸發';

        let trackHtml = '';
        if (r.id === 'drawdown_20' && r.metrics && r.metrics.all_time_high > 0) {
          const ath = Number(r.metrics.all_time_high);
          const curP = Number(r.metrics.price_current);
          const stopP = Number(r.metrics.stop_loss_price);
          const minP = Math.min(curP * 0.9, stopP * 0.85);
          const span = Math.max(1, ath - minP);
          const stopPct = Math.max(5, Math.min(95, ((stopP - minP) / span) * 100));
          const curPct = Math.max(2, Math.min(98, ((curP - minP) / span) * 100));
          trackHtml = `
            <div class="spec-zone-track">
              <div class="spec-zone-band danger" style="left:0%;width:${stopPct}%;"></div>
              <div class="spec-zone-limit" style="left:${stopPct}%;"></div>
              <div class="spec-zone-pin ${r.triggered ? 'fail' : 'pass'}" style="left:${curPct}%;"></div>
            </div>
            <div class="spec-zone-ticks"><span>停損線 $${stopP.toFixed(1)}</span><span>現價 $${curP.toFixed(1)}</span><span>歷史高 $${ath.toFixed(1)}</span></div>
          `;
        } else if (r.id === 'upside_under_5' && r.metrics) {
          const up = Number(r.metrics.upside_pct ?? 0);
          const maxUp = Math.max(40, up + 10);
          const minUp = -20;
          const span = maxUp - minUp;
          const threshPct = ((5 - minUp) / span) * 100;
          const curPct = Math.max(2, Math.min(98, ((up - minUp) / span) * 100));
          trackHtml = `
            <div class="spec-zone-track">
              <div class="spec-zone-band danger" style="left:0%;width:${threshPct}%;"></div>
              <div class="spec-zone-limit" style="left:${threshPct}%;"></div>
              <div class="spec-zone-pin ${r.triggered ? 'fail' : 'pass'}" style="left:${curPct}%;"></div>
            </div>
            <div class="spec-zone-ticks"><span>-20%</span><span>5% 門檻</span><span>+${Math.round(maxUp)}%</span></div>
          `;
        }

        return `
          <div class="spec-exit-card ${cls}">
            <div class="spec-rule-head">
              <div>
                <div class="spec-rule-title">${escapeHtml(r.title)}</div>
                <div class="spec-rule-cond">${escapeHtml(r.threshold_label)}</div>
              </div>
              <span class="spec-status-chip ${cls === 'safe' ? 'pass' : cls === 'info' ? 'na' : 'fail'}">${escapeHtml(statusTxt)}</span>
            </div>
            <div class="spec-exit-val">${escapeHtml(r.current_value_label)}</div>
            ${trackHtml}
            <div class="spec-rule-detail">${escapeHtml(r.detail)}</div>
          </div>
        `;
      })
      .join('');
  }
}
