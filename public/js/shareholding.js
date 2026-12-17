/* ─── 集保股權分散資料載入、時間尺度切換與 4 大視覺化區塊 ─── */
function switchTimeScale(scale, btnEl) {
  currentScale = scale;
  document.querySelectorAll('.ts-tab').forEach(b => b.classList.remove('active'));
  if (btnEl) btnEl.classList.add('active');

  if (currentShareholdingData) {
    renderShareholdingUI(currentShareholdingData);
  }
}

function getRecordsForCurrentScale(d) {
  if (!d) return [];
  if (currentScale === 'month') return d.monthly_records || [];
  if (currentScale === 'week') return d.weekly_records || [];
  return d.recent_50w_records || (d.weekly_records ? d.weekly_records.slice(0, 50) : []);
}



async function loadShareholdingData(forceRefresh = false) {
  const stockId = document.getElementById('input-stock-id').value.trim();
  if (!stockId) return;

  const refreshBtn = document.getElementById('btn-sh-refresh');
  if (refreshBtn) refreshBtn.textContent = '更新中...';

  try {
    if (typeof isOfflineSnapshotMode === 'function' && isOfflineSnapshotMode()) {
      if (forceRefresh) {
        showAlert('離線快照模式無法即時抓取集保資料，請於「資料同步」設定自架後端網址', 'warning');
      }
      const snap = await getSnapshotData();
      const cached = snap.shareholding?.[stockId];
      if (cached) {
        renderShareholdingUI(cached);
        return;
      }
      const comp = (snap.companies || []).find((c) => c.stock_id === stockId);
      const indName = comp?.industry_name || '半導體業';
      const peers = (snap.companies || [])
        .filter((c) => c.industry_name === indName)
        .slice(0, 25)
        .map((c) => ({ Code: c.stock_id, Name: c.company_name, Industry: c.industry_name }));
      const shIds = (snap.meta?.shareholding_ids || ['2330', '2317', '2454', '2302']).join('、');
      renderShareholdingUI({
        stock_id: stockId,
        company_name: comp?.company_name || '',
        tier_labels: [],
        latest_date: '',
        latest_record: null,
        weekly_records: [],
        monthly_records: [],
        recent_50w_records: [],
        prior_comparison: {},
        longterm_analytics: {},
        industry_name: indName,
        peer_companies: peers,
        source: `離線快照僅收錄代表股（${shIds}），設定自架後端可查全市場`,
        is_error: true,
        from_cache: true,
      });
      return;
    }

    const url = `${API}/shareholding/${stockId}${forceRefresh ? '?refresh=1' : ''}`;
    const resp = await fetch(url);
    const json = await resp.json();

    if (!resp.ok || !json.data) {
      throw new Error(json.error || `HTTP ${resp.status}`);
    }

    const d = json.data;
    renderShareholdingUI(d);
  } catch (e) {
    console.error("載入股權結構失敗", e);
    showAlert(`載入股權結構失敗：${e.message}`, 'error');
  } finally {
    if (refreshBtn) refreshBtn.textContent = '更新籌碼';
  }
}

function renderShareholdingUI(d) {
  currentShareholdingData = d;
  const stockId = document.getElementById('input-stock-id').value.trim();
  const companyName = d.company_name || '';
  document.getElementById('sh-stock-name').textContent = `${stockId} ${companyName} 集保籌碼`;

  const cacheTxt = d.is_error
    ? '查無資料'
    : d.from_cache
    ? `快取 (${d.updated_at || ''})`
    : `即時 (${d.updated_at || ''})`;
  const badgeEl = document.getElementById('sh-cache-badge');
  badgeEl.textContent = `${d.source || 'TDCC'} · ${cacheTxt}`;
  badgeEl.style.color = d.is_error ? 'var(--orange-lite)' : '';

  const rec = d.latest_record || {};
  const analytics = d.longterm_analytics || {};

  const fmtPct = v => (v != null && !isNaN(v)) ? `${Number(v).toFixed(2)}%` : '—';
  const fmtDelta = v => {
    if (v == null || isNaN(v)) return '—';
    const sign = v > 0 ? '+' : '';
    const color = v > 0 ? 'var(--emerald)' : (v < 0 ? 'var(--rose)' : 'var(--text-soft)');
    return `<span style="color:${color}; font-weight:700;">${sign}${v.toFixed(2)}%</span>`;
  };

  const pc = d.prior_comparison || {};
  const totalW = Number(pc.total_weeks_available || (d.weekly_records ? d.weekly_records.length : 0));
  const w1yLabel = (pc.vs_1y && pc.vs_1y.actual_weeks) ? `${pc.vs_1y.actual_weeks}W` : (totalW > 0 && totalW < 52 ? `${Math.max(0, totalW - 1)}W` : '52W');

  document.getElementById('sh-m-400-pct').textContent = fmtPct(rec.major_400_pct);
  document.getElementById('sh-m-400-sub').innerHTML = d.is_error
    ? '<span style="color:var(--orange-lite);">尚無數據，請點選更新籌碼</span>'
    : `4W: ${fmtDelta(analytics.delta_4w)} · 12W: ${fmtDelta(analytics.delta_12w)} · ${w1yLabel}: ${fmtDelta(analytics.delta_52w)}`;

  const el1000 = document.getElementById('sh-m-1000-pct');
  const el1000Sub = document.getElementById('sh-m-1000-sub');
  if (el1000) el1000.textContent = fmtPct(rec.major_1000_pct);
  if (el1000Sub) {
    el1000Sub.innerHTML = d.is_error
      ? '—'
      : `4W: ${fmtDelta(analytics.delta_m1000_4w)} · 12W: ${fmtDelta(analytics.delta_m1000_12w)} · ${w1yLabel}: ${fmtDelta(analytics.delta_m1000_52w)}`;
  }

  document.getElementById('sh-m-retail-pct').textContent = fmtPct(rec.retail_pct);
  document.getElementById('sh-m-retail-sub').innerHTML = d.is_error ? '—' : `12W: ${fmtDelta(analytics.delta_retail_12w)}`;

  const rangeLabelEl = document.getElementById('sh-m-range-label');
  if (rangeLabelEl) {
    rangeLabelEl.textContent = totalW >= 52 ? '52 週籌碼位階' : (totalW > 0 ? `近 ${totalW} 週籌碼位階` : '籌碼區間位階');
  }

  const has400 = rec.major_400_pct != null && !isNaN(rec.major_400_pct);
  const h52 = analytics.high_52w ?? (has400 ? rec.major_400_pct : null);
  const l52 = analytics.low_52w ?? (has400 ? rec.major_400_pct : null);
  document.getElementById('sh-m-range-val').textContent = fmtPct(rec.major_400_pct);
  document.getElementById('sh-m-range-sub').textContent = (h52 != null && l52 != null)
    ? `高 ${Number(h52).toFixed(2)}% · 低 ${Number(l52).toFixed(2)}%`
    : '無區間資料';

  const rangeFill = document.getElementById('sh-range-bar-fill');
  if (rangeFill) {
    const pctPos = (has400 && h52 != null && l52 != null && h52 > l52)
      ? Math.min(100, Math.max(0, ((rec.major_400_pct - l52) / (h52 - l52)) * 100))
      : (has400 ? 50 : 0);
    rangeFill.style.width = `${pctPos.toFixed(1)}%`;
  }

  const indBtn = document.getElementById('subnav-industry-btn');
  if (indBtn && d.industry_name) {
    indBtn.textContent = d.industry_name;
  }

  // 繪製集保分頁 4 大區塊
  renderCurrentActiveSubView();
}

function renderCurrentActiveSubView() {
  const d = currentShareholdingData;
  if (!d) return;

  const records = getRecordsForCurrentScale(d);

  // 區塊 1: 籌碼單期變動趨勢 (四大族群單期 Δ% + 大股東與散戶單期 Δ%)
  renderStackedAreaChart(records);
  renderDualAxisChart(records);

  // 區塊 2: 持股結構與大戶趨勢 (最新結構占比甜甜圈圖 + 千張大戶趨勢線圖)
  renderGroupedDoughnutChart(d.latest_record);
  renderSuperMajorChart(records);

  // 區塊 3: 多期變動對比矩陣 (1W/4W/12W/52W 籌碼異動 + 近一季族群淨增減)
  renderCompareView(d);
  renderGroupedDeltaChart(d);

  // 區塊 4: 分級歷史明細表與同產業個股對照
  renderShareholdingTable(records);
  renderIndustryView(d);
}

// 區塊 4A: 集保 15 級距歷史明細表
let allTableRecords = [];
function renderShareholdingTable(records) {
  allTableRecords = records;
  filterShareholdingTable(document.getElementById('sh-table-search') ? document.getElementById('sh-table-search').value : '');
}

function filterShareholdingTable(query) {
  const tbody = document.getElementById('sh-table-body');
  const countEl = document.getElementById('sh-record-count');
  const titleEl = document.getElementById('sh-detail-table-title');
  if (!tbody) return;

  const scaleLabel = currentScale === 'month'
    ? `月度 (${allTableRecords.length} 月)`
    : (currentScale === 'week'
      ? `全部 (${allTableRecords.length} 週)`
      : `近 ${allTableRecords.length} 週`);
  if (titleEl) titleEl.textContent = `分級明細 · ${scaleLabel}`;

  const q = String(query || '').trim().toLowerCase();
  const recordsToDisplay = allTableRecords.filter(r => {
    if (!q) return true;
    return (r.date && r.date.includes(q)) || (r.formatted_date && r.formatted_date.includes(q)) || (r.month_str && r.month_str.includes(q));
  });

  if (countEl) countEl.textContent = `${recordsToDisplay.length} 筆`;

  if (!recordsToDisplay.length) {
    tbody.innerHTML = '<tr><td colspan="20" class="empty-cell">無集保數據</td></tr>';
    return;
  }

  let html = '';
  recordsToDisplay.forEach(r => {
    const tiers = r.tiers || [];
    const d1 = currentScale === 'month' ? r.delta_1m_m400 : r.delta_1w_m400;
    const d1Val = d1 != null ? d1 : 0;
    const d1Sign = d1Val > 0 ? '+' : '';
    const d1Color = d1Val > 0 ? 'var(--emerald)' : (d1Val < 0 ? 'var(--rose)' : 'var(--text-muted)');
    const dateLabel = r.month_str || r.formatted_date || r.date;

    html += `
      <tr>
        <td style="font-family:var(--font-mono); font-weight:700; color:var(--orange-lite);">${escapeHtml(dateLabel)}</td>
        <td style="font-weight:700; color:var(--emerald);">${r.major_400_pct.toFixed(2)}%</td>
        <td style="font-weight:700; color:${d1Color};">${d1Sign}${d1Val.toFixed(2)}%</td>
        <td style="font-weight:700; color:var(--orange-lite);">${r.major_1000_pct.toFixed(2)}%</td>
        <td style="font-weight:700; color:var(--rose);">${r.retail_pct.toFixed(2)}%</td>
        ${tiers.map(t => `<td style="color:var(--text-soft);">${t != null ? t.toFixed(2) + '%' : '—'}</td>`).join('')}
      </tr>
    `;
  });
  tbody.innerHTML = html;
}

// 區塊 3A: 多期籌碼異動對比柱狀圖 (1W / 4W / 12W / 52W Δ%)
let chartMultiPeriodDelta = null;
function renderCompareView(d) {
  const pc = d.prior_comparison || {};

  const ctxMulti = document.getElementById('chartMultiPeriodDeltaCanvas');
  if (ctxMulti) {
    if (chartMultiPeriodDelta) chartMultiPeriodDelta.destroy();

    const vs1w = pc.vs_1w || {};
    const vs1m = pc.vs_1m || {};
    const vs1q = pc.vs_1q || {};
    const vs1y = pc.vs_1y || {};

    const w1y = vs1y.actual_weeks;
    const labels = [
      `上期 (${vs1w.actual_weeks || 1}W · ${vs1w.date ? vs1w.date.slice(5) : '—'})`,
      `上月 (${vs1m.actual_weeks || 4}W · ${vs1m.date ? vs1m.date.slice(5) : '—'})`,
      `上季 (${vs1q.actual_weeks || 12}W · ${vs1q.date ? vs1q.date.slice(5) : '—'})`,
      `${w1y >= 50 ? '上年' : '最早'} (${w1y != null ? `${w1y}W` : '52W'} · ${vs1y.date ? vs1y.date.slice(5) : '—'})`
    ];
    
    const major400Data = [
      vs1w.major_400_diff || 0,
      vs1m.major_400_diff || 0,
      vs1q.major_400_diff || 0,
      vs1y.major_400_diff || 0
    ];

    const superMajorData = [
      vs1w.major_1000_diff || 0,
      vs1m.major_1000_diff || 0,
      vs1q.major_1000_diff || 0,
      vs1y.major_1000_diff || 0
    ];

    const retailData = [
      vs1w.retail_diff || 0,
      vs1m.retail_diff || 0,
      vs1q.retail_diff || 0,
      vs1y.retail_diff || 0
    ];

    chartMultiPeriodDelta = new Chart(ctxMulti, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [
          {
            label: '大股東 (>400張) Δ%',
            data: major400Data,
            backgroundColor: 'rgba(251, 146, 60, 0.78)',
            borderColor: '#fb923c',
            borderWidth: 1.5,
            borderRadius: 4
          },
          {
            label: '千張大戶 (>1000張) Δ%',
            data: superMajorData,
            backgroundColor: 'rgba(249, 115, 22, 0.85)',
            borderColor: '#f97316',
            borderWidth: 1.5,
            borderRadius: 4
          },
          {
            label: '散戶 (<10張) Δ%',
            data: retailData,
            backgroundColor: 'rgba(239, 68, 68, 0.75)',
            borderColor: '#ef4444',
            borderWidth: 1.5,
            borderRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { color: '#f4f4f5', font: { size: 11, weight: 'bold' } } },
          tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y > 0 ? '+' : ''}${ctx.parsed.y.toFixed(2)}%` } }
        },
        scales: {
          x: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#f4f4f5', font: { size: 11, weight: 'bold' } } },
          y: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#a1a1aa', callback: v => `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%` } }
        }
      }
    });
  }
}

// 區塊 1B: 大股東 (>400張)、千張大戶 (>1000張) 與散戶 (<10張) 單期增減 Δ%
function renderDualAxisChart(records) {
  const ctx = document.getElementById('chartDualAxisCanvas');
  if (!ctx) return;
  if (chartDualAxis) chartDualAxis.destroy();

  if (!records || !records.length) return;

  const sliceRecords = records.slice(0, 100).reverse();
  const labels = sliceRecords.map(r => r.month_str || (r.formatted_date ? r.formatted_date.slice(2) : r.date));
  
  const major400Delta = sliceRecords.map((r, i) => i === 0 ? 0 : Number(((r.major_400_pct || 0) - (sliceRecords[i-1].major_400_pct || 0)).toFixed(2)));
  const superMajorDelta = sliceRecords.map((r, i) => i === 0 ? 0 : Number(((r.major_1000_pct || 0) - (sliceRecords[i-1].major_1000_pct || 0)).toFixed(2)));
  const retailDelta = sliceRecords.map((r, i) => i === 0 ? 0 : Number(((r.retail_pct || 0) - (sliceRecords[i-1].retail_pct || 0)).toFixed(2)));

  chartDualAxis = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: '大股東 (>400張) Δ%',
          data: major400Delta,
          borderColor: '#fb923c',
          backgroundColor: 'rgba(251, 146, 60, 0.14)',
          borderWidth: 2.5,
          pointRadius: 2,
          tension: 0.2,
          fill: true,
          yAxisID: 'y'
        },
        {
          label: '千張大戶 (>1000張) Δ%',
          data: superMajorDelta,
          borderColor: '#f97316',
          backgroundColor: 'transparent',
          borderWidth: 2,
          pointRadius: 1.5,
          tension: 0.2,
          yAxisID: 'y'
        },
        {
          label: '散戶 (<10張) Δ%',
          data: retailDelta,
          borderColor: '#ef4444',
          backgroundColor: 'transparent',
          borderWidth: 1.8,
          borderDash: [4, 4],
          pointRadius: 0,
          tension: 0.2,
          yAxisID: 'y'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#a1a1aa', font: { size: 11 } } },
        tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y > 0 ? '+' : ''}${ctx.parsed.y.toFixed(2)}%` } }
      },
      scales: {
        x: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#71717a', font: { size: 10 }, maxTicksLimit: 14 } },
        y: { position: 'right', grid: { color: 'rgba(255,255,255,0.08)' }, ticks: { color: '#fb923c', callback: v => `${v > 0 ? '+' : ''}${v.toFixed(2)}%` } }
      }
    }
  });
}

// 四大族群單期變動圖 (Period-over-Period Δ% 相比前一期)
function renderStackedAreaChart(records) {
  const ctx = document.getElementById('chartStackedAreaCanvas');
  if (!ctx) return;
  if (chartStackedArea) chartStackedArea.destroy();

  if (!records || !records.length) return;

  const sliceRecords = records.slice(0, 80).reverse();
  const labels = sliceRecords.map(r => r.month_str || (r.formatted_date ? r.formatted_date.slice(2) : r.date));
  
  const rawRetail = sliceRecords.map(r => r.grouped_tiers ? r.grouped_tiers.retail : (r.tiers ? r.tiers.slice(0,3).reduce((a,b)=>a+b,0) : 0));
  const rawMid = sliceRecords.map(r => r.grouped_tiers ? r.grouped_tiers.mid : (r.tiers ? r.tiers.slice(3,11).reduce((a,b)=>a+b,0) : 0));
  const rawMajor = sliceRecords.map(r => r.grouped_tiers ? r.grouped_tiers.major : (r.tiers ? r.tiers.slice(11,14).reduce((a,b)=>a+b,0) : 0));
  const rawSuperMajor = sliceRecords.map(r => r.grouped_tiers ? r.grouped_tiers.super_major : (r.tiers ? r.tiers[14] : 0));

  const retailDelta = rawRetail.map((v, i) => i === 0 ? 0 : Number((v - rawRetail[i-1]).toFixed(2)));
  const midDelta = rawMid.map((v, i) => i === 0 ? 0 : Number((v - rawMid[i-1]).toFixed(2)));
  const majorDelta = rawMajor.map((v, i) => i === 0 ? 0 : Number((v - rawMajor[i-1]).toFixed(2)));
  const superMajorDelta = rawSuperMajor.map((v, i) => i === 0 ? 0 : Number((v - rawSuperMajor[i-1]).toFixed(2)));

  chartStackedArea = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: '散戶 (<10張) 單期 Δ%',
          data: retailDelta,
          borderColor: '#ef4444',
          backgroundColor: 'rgba(239, 68, 68, 0.08)',
          borderWidth: 2,
          pointRadius: 1.5,
          tension: 0.2
        },
        {
          label: '中戶 (10~400張) 單期 Δ%',
          data: midDelta,
          borderColor: '#71717a',
          backgroundColor: 'transparent',
          borderWidth: 1.8,
          borderDash: [3, 3],
          pointRadius: 1,
          tension: 0.2
        },
        {
          label: '大戶 (400~1000張) 單期 Δ%',
          data: majorDelta,
          borderColor: '#fb923c',
          backgroundColor: 'transparent',
          borderWidth: 2,
          pointRadius: 1.5,
          tension: 0.2
        },
        {
          label: '千張大戶 (>1000張) 單期 Δ%',
          data: superMajorDelta,
          borderColor: '#f97316',
          backgroundColor: 'rgba(249, 115, 22, 0.14)',
          borderWidth: 2.5,
          fill: true,
          pointRadius: 2,
          tension: 0.2
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', labels: { color: '#f4f4f5', font: { size: 11, weight: 'bold' } } },
        tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y > 0 ? '+' : ''}${ctx.parsed.y.toFixed(2)}%` } }
      },
      scales: {
        x: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#a1a1aa', font: { size: 10 }, maxTicksLimit: 14 } },
        y: { grid: { color: 'rgba(255,255,255,0.08)' }, ticks: { color: '#a1a1aa', callback: v => `${v > 0 ? '+' : ''}${v.toFixed(2)}%` } }
      }
    }
  });
}

// 四大族群結構圖 (Doughnut)
function renderGroupedDoughnutChart(rec) {
  const ctx = document.getElementById('chartGroupedDoughnutCanvas');
  if (!ctx) return;
  if (chartGroupedDoughnut) chartGroupedDoughnut.destroy();

  const gt = rec ? rec.grouped_tiers : null;
  const tiers = rec ? rec.tiers : new Array(15).fill(0);
  const retail = gt ? gt.retail : tiers.slice(0,3).reduce((a,b)=>a+b,0);
  const mid = gt ? gt.mid : tiers.slice(3,11).reduce((a,b)=>a+b,0);
  const major = gt ? gt.major : tiers.slice(11,14).reduce((a,b)=>a+b,0);
  const superMajor = gt ? gt.super_major : tiers[14];

  chartGroupedDoughnut = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: ['散戶 (<10張)', '中戶 (10~400張)', '大戶 (400~1000張)', '千張大戶 (>1000張)'],
      datasets: [{
        data: [retail.toFixed(2), mid.toFixed(2), major.toFixed(2), superMajor.toFixed(2)],
        backgroundColor: ['#ef4444', '#52525b', '#fb923c', '#f97316'],
        borderWidth: 2,
        borderColor: '#111113'
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'right', labels: { color: '#f4f4f5', font: { size: 12, weight: 'bold' } } },
        tooltip: { callbacks: { label: ctx => `${ctx.label}: ${ctx.parsed}%` } }
      }
    }
  });
}

// 千張大戶趨勢圖
function renderSuperMajorChart(records) {
  const ctx = document.getElementById('chartSuperMajorCanvas');
  if (!ctx) return;
  if (chartSuperMajor) chartSuperMajor.destroy();

  const sliceRecords = records.slice(0, 80).reverse();
  const labels = sliceRecords.map(r => r.month_str || (r.formatted_date ? r.formatted_date.slice(2) : r.date));
  const superMajorPct = sliceRecords.map(r => r.major_1000_pct);

  chartSuperMajor = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: '千張大戶持股占比 (%)',
          data: superMajorPct,
          borderColor: '#f97316',
          backgroundColor: 'rgba(249, 115, 22, 0.16)',
          borderWidth: 2.5,
          fill: true,
          pointRadius: 2,
          tension: 0.2
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', labels: { color: '#fb923c', font: { size: 12, weight: 'bold' } } }
      },
      scales: {
        x: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#a1a1aa', font: { size: 10 }, maxTicksLimit: 14 } },
        y: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#a1a1aa', callback: v => `${Number(v).toFixed(2)}%` } }
      }
    }
  });
}

// 四大族群 12 週 Δ 長條圖
function renderGroupedDeltaChart(d) {
  const ctx = document.getElementById('chartGroupedDeltaCanvas');
  if (!ctx) return;
  if (chartGroupedDelta) chartGroupedDelta.destroy();

  const pc = d.prior_comparison || {};
  const vs1q = pc.vs_1q || {};
  const qWeeks = vs1q.actual_weeks || 12;
  const diffs = vs1q.tier_diffs || new Array(15).fill(0);

  const deltaTitleEl = document.getElementById('sh-grouped-delta-title');
  if (deltaTitleEl) {
    deltaTitleEl.textContent = qWeeks >= 12 ? `近一季 (${qWeeks} 週) 族群淨增減` : `近 ${qWeeks} 週族群淨增減`;
  }

  const retailDiff = diffs.slice(0,3).reduce((a,b)=>a+b,0);
  const midDiff = diffs.slice(3,11).reduce((a,b)=>a+b,0);
  const majorDiff = diffs.slice(11,14).reduce((a,b)=>a+b,0);
  const superMajorDiff = diffs[14] || 0;

  const deltaData = [retailDiff, midDiff, majorDiff, superMajorDiff];
  const deltaLabels = ['散戶 (<10張)', '中戶 (10~400張)', '大戶 (400~1000張)', '千張大戶 (>1000張)'];

  chartGroupedDelta = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: deltaLabels,
      datasets: [{
        label: `近 ${qWeeks} 週四大族群淨增減 %`,
        data: deltaData,
        backgroundColor: deltaData.map(v => v >= 0 ? 'rgba(34, 197, 94, 0.78)' : 'rgba(239, 68, 68, 0.78)'),
        borderColor: deltaData.map(v => v >= 0 ? '#22c55e' : '#ef4444'),
        borderWidth: 1.5,
        borderRadius: 6
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: '#f4f4f5', font: { size: 12, weight: 'bold' } } },
        tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y > 0 ? '+' : ''}${ctx.parsed.y.toFixed(2)}%` } }
      },
      scales: {
        x: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#f4f4f5', font: { size: 11, weight: 'bold' } } },
        y: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#a1a1aa', callback: v => `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%` } }
      }
    }
  });
}



// 區塊 4B: 同產業個股對照表（點擊切換並重算主動標的估值與籌碼）
function renderIndustryView(d) {
  const tbody = document.getElementById('sh-industry-table-body');
  const titleEl = document.getElementById('sh-industry-title');
  if (!tbody) return;

  const indName = d.industry_name || '同產業';
  if (titleEl) titleEl.textContent = `同產業籌碼對照 (${indName})`;

  const peers = d.peer_companies || [];
  if (!peers.length) {
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px; color:var(--text-muted);">無同產業標的</td></tr>';
    return;
  }

  let html = '';
  peers.forEach(p => {
    const safeCode = escapeHtml(p.Code);
    const safeName = escapeHtml(p.Name);
    const safeInd = escapeHtml(p.Industry || indName);
    html += `
      <tr>
        <td style="font-family:var(--font-mono); font-weight:700; color:var(--orange-lite);">${safeCode}</td>
        <td style="font-weight:700; color:var(--text);">${safeName}</td>
        <td style="color:var(--text-soft);">${safeInd}</td>
        <td>
          <button type="button" class="btn-secondary btn-compact" onclick="selectStockFromAutocomplete('${safeCode}')">切換分析</button>
        </td>
      </tr>
    `;
  });
  tbody.innerHTML = html;
}

