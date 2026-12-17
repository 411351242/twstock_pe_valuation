let checkChartInstances = {};

function renderChecklist(items) {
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
        innerVisualHtml = `
          <div class="cap-meter-container">
            <div class="cap-stat-row">
              <span style="font-size:11.5px; color:var(--text-soft)">目前市值</span>
              <span class="cap-stat-val">$${(d.company_cap || 0).toLocaleString()} 億</span>
            </div>
            <div class="cap-threshold-track">
              <div class="cap-threshold-fill" style="width: 100%;"></div>
            </div>
            <div style="font-size:11px; color:var(--orange-lite); text-align:center; font-family:var(--font-mono); background:rgba(249,115,22,0.08); padding:4px 6px; border-radius:4px;">
              ${d.company_cap >= 200 ? `達標 (${((d.company_cap || 0) / 200).toFixed(0)}x)` : '未達 200 億'} · 同業中位 ${d.industry_avg_cap || 300} 億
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
      innerVisualHtml = `
        <div class="cap-meter-container">
          <div class="cap-stat-row">
            <span style="font-size:11.5px; color:var(--text-soft)">最新審計意見</span>
            <span class="cap-stat-val" style="color:${isUnq ? 'var(--emerald)' : 'var(--rose)'};">${escapeHtml(d.auditor_opinion || '無保留意見')}</span>
          </div>
          <div class="cap-threshold-track">
            <div class="cap-threshold-fill" style="width:${Math.min(100, Math.max(0, govScore))}%; background:${isUnq ? 'linear-gradient(90deg,#16a34a,#22c55e)' : 'linear-gradient(90deg,#dc2626,#ef4444)'};"></div>
          </div>
          <div class="cap-stat-row" style="font-size:11px; color:var(--text-soft);">
            <span>近一季淨利 ${latestNi} 億</span>
            <span>近一季 CFO ${latestCfo} 億</span>
          </div>
          <div style="font-size:11px; color:${isUnq ? 'var(--emerald)' : 'var(--rose)'}; text-align:center; font-family:var(--font-mono); background:${isUnq ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)'}; padding:4px 6px; border-radius:4px;">
            治理評分 ${govScore} / 100 · ${isUnq ? '審計無重大疑慮' : '須留意修正式意見'}
          </div>
        </div>
      `;
    } else if (c.id === 9) {
      const upRaw = Number(d.upside_pct ?? 0);
      const downRaw = Number(d.downside_pct ?? 0);
      const upMag = Math.max(0, upRaw);
      const downMag = Math.max(0, downRaw);
      const totalMag = upMag + downMag;
      const upPctShare = totalMag > 0 ? Math.round((upMag / totalMag) * 1000) / 10 : 0;
      const downPctShare = totalMag > 0 ? Math.max(0, Math.round((100 - upPctShare) * 10) / 10) : 0;
      const upLabelVal = upRaw >= 0 ? `+${upRaw.toFixed(1)}%` : `${upRaw.toFixed(1)}%`;
      const hasRisk = downRaw > 0;
      const downClass = hasRisk ? 'down' : 'safe';
      const downLabelVal = hasRisk ? `下檔 -${downRaw.toFixed(1)}%` : (downRaw < 0 ? `安全墊 +${Math.abs(downRaw).toFixed(1)}%` : '下檔 0.0%');
      const thresholdRr = Number(d.threshold_rr ?? 1.5);
      const thresholdShare = Math.round((thresholdRr / (1 + thresholdRr)) * 1000) / 10;

      innerVisualHtml = `
        <div class="rr-meter-container">
          <div class="rr-prop-header">
            <div class="rr-prop-side up">
              <span class="rr-prop-dot up"></span>
              <span>上檔 ${upLabelVal}</span>
              <span class="rr-prop-share">${upPctShare.toFixed(0)}%</span>
            </div>
            <div class="rr-prop-side ${downClass}">
              <span class="rr-prop-share">${downPctShare.toFixed(0)}%</span>
              <span>${downLabelVal}</span>
              <span class="rr-prop-dot ${downClass}"></span>
            </div>
          </div>

          <div class="rr-combined-wrap">
            <div class="rr-combined-track" title="上檔佔 ${upPctShare.toFixed(1)}% (${upLabelVal}) vs 下檔佔 ${downPctShare.toFixed(1)}% (${downLabelVal})">
              ${totalMag > 0 ? `
                <div class="rr-seg-upside" style="width:${upPctShare}%;">
                  ${upPctShare >= 18 ? `<span>${upPctShare.toFixed(0)}%</span>` : ''}
                </div>
                <div class="rr-seg-downside" style="width:${downPctShare}%;">
                  ${downPctShare >= 18 ? `<span>${downPctShare.toFixed(0)}%</span>` : ''}
                </div>
              ` : `<div class="rr-seg-empty">無有效價差區間</div>`}
            </div>
            <div class="rr-threshold-marker" style="left:${thresholdShare}%;" title="${thresholdRr}x 門檻比例（上檔 ${thresholdShare.toFixed(0)}% : 下檔 ${(100 - thresholdShare).toFixed(0)}%）">
              <span class="rr-threshold-tick"></span>
              <span class="rr-threshold-tag">${thresholdRr}x (${thresholdShare.toFixed(0)}%)</span>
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

    return `
      <div class="check-card ${c.passed ? 'pass' : 'fail'}">
        <div>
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
        const isLarge = Number(d.company_cap || 0) >= Number(d.threshold || 200);
        const markers = [];
        if (dist.threshold_bin_index != null) {
          markers.push({ binIndex: dist.threshold_bin_index, label: '200億', color: '#a1a1aa', dash: [3, 3], lineWidth: 1.2 });
        }
        if (dist.mean_bin_index != null) {
          markers.push({ binIndex: dist.mean_bin_index, label: '均', color: '#38bdf8', dash: [4, 3], lineWidth: 1.4 });
        }
        if (dist.median_bin_index != null) {
          markers.push({ binIndex: dist.median_bin_index, label: '中位', color: '#f4f4f5', dash: [2, 2], lineWidth: 1.4 });
        }
        if (dist.company_marker_index != null) {
          markers.push({ binIndex: dist.company_marker_index, label: '本企', color: isLarge ? '#22c55e' : '#f87171', dash: [], lineWidth: 1.8, isPin: true });
        }
        const pluginsArr = typeof window.createDistMarkersPlugin === 'function' ? [window.createDistMarkersPlugin(markers)] : [];
        checkChartInstances[c.id] = new Chart(ctx, {
          type: 'bar',
          data: {
            labels: bins.map(b => b.label),
            datasets: [{
              label: '同業家數',
              data: bins.map(b => b.count),
              backgroundColor: bins.map(b => b.has_company ? (isLarge ? 'rgba(249,115,22,0.9)' : 'rgba(239,68,68,0.85)') : 'rgba(249,115,22,0.26)'),
              borderColor: bins.map(b => b.has_company ? '#fb923c' : 'rgba(249,115,22,0.5)'),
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
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 8.5 }, maxRotation: 20, minRotation: 0 } }
            }
          }
        });
      } else if (c.id === 2) {
        checkChartInstances[c.id] = new Chart(ctx, {
          data: {
            labels: lbs,
            datasets: [
              { type: 'bar', label: '營收 (億)', data: d.revenues || [0], backgroundColor: 'rgba(249,115,22,0.75)', borderRadius: 3, yAxisID: 'y' },
              { type: 'bar', label: '營業利益 (億)', data: d.op_profits || [0], backgroundColor: 'rgba(34,197,94,0.85)', borderRadius: 3, yAxisID: 'y' },
              { type: 'line', label: '營收 YoY (%)', data: d.rev_yoys || [0], borderColor: '#f4f4f5', borderWidth: 2, tension: 0.3, pointRadius: 2.5, yAxisID: 'y1' }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 0, top: 0, bottom: 0 } },
            plugins: {
              legend: { position: 'top', labels: { boxWidth: 8, font: { size: 9 }, color: '#a1a1aa' } },
              tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${cx.raw != null ? Number(cx.raw).toFixed(1) : '—'}` } }
            },
            scales: {
              y: { position: 'left', grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#71717a', font: { size: 9 } } },
              y1: { position: 'right', grid: { display: false }, ticks: { color: '#a1a1aa', font: { size: 9 }, callback: v => `${v}%` } },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 9 } } }
            }
          }
        });

      } else if (c.id === 3) {
        const cfos = d.cfo_values || [0];
        const fcfs = d.fcf_values || [0];
        checkChartInstances[c.id] = new Chart(ctx, {
          data: {
            labels: lbs,
            datasets: [
              {
                type: 'bar',
                label: 'CFO (億)',
                data: cfos,
                backgroundColor: cfos.map(v => v >= 0 ? 'rgba(34,197,94,0.85)' : 'rgba(239,68,68,0.85)'),
                borderRadius: 4
              },
              {
                type: 'bar',
                label: 'FCF (億)',
                data: fcfs,
                backgroundColor: fcfs.map(v => v >= 0 ? 'rgba(249,115,22,0.82)' : 'rgba(244,63,94,0.75)'),
                borderRadius: 4
              },
              {
                type: 'line',
                label: '稅後淨利 (億)',
                data: d.net_incomes || [0],
                borderColor: '#f4f4f5',
                borderWidth: 2,
                borderDash: [3, 3],
                pointRadius: 2.5
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 0, top: 0, bottom: 0 } },
            plugins: {
              legend: { position: 'top', labels: { boxWidth: 8, font: { size: 9 }, color: '#a1a1aa' } },
              tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${cx.raw != null ? Number(cx.raw).toFixed(1) + ' 億' : '—'}` } }
            },
            scales: {
              y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#71717a', font: { size: 9 }, callback: v => `${v}億` } },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 9 } } }
            }
          }
        });

      } else if (c.id === 4) {
        checkChartInstances[c.id] = new Chart(ctx, {
          type: 'line',
          data: {
            labels: lbs,
            datasets: [
              { label: 'CFO / NI (%)', data: d.ratios || [100], borderColor: '#22c55e', backgroundColor: 'rgba(34,197,94,0.12)', fill: true, tension: 0.3, pointRadius: 3, borderWidth: 2 },
              { label: 'FCF / NI (%)', data: d.fcf_ratios || [60], borderColor: '#f97316', backgroundColor: 'rgba(249,115,22,0.1)', fill: false, tension: 0.3, pointRadius: 2.5, borderWidth: 2 },
              { label: '50% 門檻', data: lbs.map(() => 50), borderColor: '#71717a', borderDash: [4, 4], pointRadius: 0, borderWidth: 1.2 }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 0, top: 0, bottom: 0 } },
            plugins: {
              legend: { position: 'top', labels: { boxWidth: 8, font: { size: 9 }, color: '#a1a1aa' } },
              tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${Number(cx.raw).toFixed(1)}%` } }
            },
            scales: {
              y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#71717a', font: { size: 9 }, callback: v => `${v}%` } },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 9 } } }
            }
          }
        });

      } else if (c.id === 6) {
        const gaps = d.gaps || [0];
        checkChartInstances[c.id] = new Chart(ctx, {
          data: {
            labels: lbs,
            datasets: [
              {
                type: 'bar',
                label: 'GAP = NI - CFO (億)',
                data: gaps,
                backgroundColor: gaps.map(v => v <= 0 ? 'rgba(34,197,94,0.78)' : 'rgba(239,68,68,0.82)'),
                borderRadius: 4
              },
              {
                type: 'line',
                label: '稅後淨利 NI (億)',
                data: d.net_incomes || [0],
                borderColor: '#f97316',
                borderWidth: 1.8,
                pointRadius: 2
              },
              {
                type: 'line',
                label: '營業現金流 CFO (億)',
                data: d.cfos || [0],
                borderColor: '#a1a1aa',
                borderDash: [3, 3],
                borderWidth: 1.8,
                pointRadius: 2
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { left: 0, right: 0, top: 0, bottom: 0 } },
            plugins: {
              legend: { position: 'top', labels: { boxWidth: 8, font: { size: 9 }, color: '#a1a1aa' } },
              tooltip: { callbacks: { label: (cx) => `${cx.dataset.label}: ${Number(cx.raw).toFixed(2)} 億` } }
            },
            scales: {
              y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#71717a', font: { size: 9 }, callback: v => `${v}億` } },
              x: { grid: { display: false }, ticks: { color: '#71717a', font: { size: 9 } } }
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
              { label: `中位 (${medCcc.toFixed(0)}天${sparseTag})`, data: lbs.map(() => medCcc), borderColor: '#f4f4f5', borderDash: [4, 4], pointRadius: 0, borderWidth: 1.5 },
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
