/* ─── 純本地資料庫市場掃描、完整性覆蓋報告、缺漏個股明細與 CSV 匯出 ─── */
let scanSortBy = 'best_risk_reward';
let scanSortDir = 'desc';
let scanSearchTimer = null;
let latestMissingStocks = [];
const SCAN_COL_MODE_STORAGE_KEY = 'twstock_scan_col_mode';
let scanColumnMode = (() => {
  try {
    return localStorage.getItem(SCAN_COL_MODE_STORAGE_KEY) === 'full' ? 'full' : 'compact';
  } catch {
    return 'compact';
  }
})();

function applyScanColumnModeUi() {
  const table = document.getElementById('scan-results-table');
  if (table) {
    table.classList.toggle('mode-compact', scanColumnMode === 'compact');
    table.classList.toggle('mode-full', scanColumnMode === 'full');
  }
  const btnCompact = document.getElementById('btn-scan-col-compact');
  const btnFull = document.getElementById('btn-scan-col-full');
  if (btnCompact) btnCompact.classList.toggle('active', scanColumnMode === 'compact');
  if (btnFull) btnFull.classList.toggle('active', scanColumnMode === 'full');
}

function setScanColumnMode(mode) {
  scanColumnMode = mode === 'full' ? 'full' : 'compact';
  try {
    localStorage.setItem(SCAN_COL_MODE_STORAGE_KEY, scanColumnMode);
  } catch {
    // ignore storage errors
  }
  applyScanColumnModeUi();
}

function updateScanSortIndicators() {
  const headers = document.querySelectorAll('#scan-results-table thead th[data-sort]');
  headers.forEach((th) => {
    const field = th.getAttribute('data-sort');
    const ind = th.querySelector('.sort-ind');
    if (field === scanSortBy) {
      th.classList.add('active-sort');
      th.setAttribute('aria-sort', scanSortDir === 'asc' ? 'ascending' : 'descending');
      if (ind) ind.textContent = scanSortDir === 'asc' ? '▲' : '▼';
    } else {
      th.classList.remove('active-sort');
      th.removeAttribute('aria-sort');
      if (ind) ind.textContent = '⇅';
    }
  });
}

function refreshScanWatchlistStars() {
  const btns = document.querySelectorAll('#scan-table-body .scan-star-btn[data-star-sid]');
  btns.forEach((btn) => {
    const sid = btn.getAttribute('data-star-sid') || '';
    const saved = typeof isStockInWatchlist === 'function' ? isStockInWatchlist(sid) : false;
    btn.classList.toggle('saved', saved);
    btn.textContent = saved ? '★' : '☆';
    btn.title = saved ? `從自選清單移除 ${sid}` : `快速加入 ${sid} 至自選清單`;
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', saved ? 'true' : 'false');
  });
}

async function toggleScanRowWatchlist(ev, stockId) {
  if (ev) ev.stopPropagation();
  const sid = String(stockId || '').trim();
  if (!sid) return;
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    showAlert('唯讀發布模式無法變更自選清單', 'warning');
    return;
  }
  if (typeof isStockInWatchlist === 'function' && isStockInWatchlist(sid)) {
    if (typeof removeWatchlistStock === 'function') await removeWatchlistStock(sid);
    return;
  }
  if (typeof saveWatchlistStock === 'function') {
    const targetLower = ev?.currentTarget?.getAttribute('data-target-buy');
    const parsedTarget = targetLower !== null && targetLower !== '' && Number.isFinite(Number(targetLower)) && Number(targetLower) > 0
      ? Number(targetLower)
      : null;
    await saveWatchlistStock(sid, '', parsedTarget);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  applyScanColumnModeUi();
  updateScanSortIndicators();
});

let activeScanPreset = 'all';
let scanWatchlistOnly = false;
let lastScanCompletedAt = null;
let lastScanIncludePb = false;
let scanFilterReqSeq = 0;
let scanFilterAbortController = null;
let pbAutoRescanInFlight = false;

function syncScanPresetUi() {
  document.querySelectorAll('#scan-preset-tabs .ts-tab[data-preset]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === activeScanPreset);
  });
}

function getScanQueryParams(extra = {}) {
  const rr = document.getElementById('scan-filter-rr')?.value ?? '1.5';
  const ind = document.getElementById('scan-filter-industry')?.value ?? '';
  const tier = document.getElementById('scan-filter-tier')?.value ?? '';
  const mode = document.getElementById('scan-filter-mode')?.value ?? 'ALL';
  const growth = document.getElementById('scan-filter-growth')?.value ?? '';
  const minYield = document.getElementById('scan-filter-yield')?.value ?? '';
  const search = document.getElementById('scan-filter-search')?.value?.trim() ?? '';
  const includePb = document.getElementById('scan-include-pb')?.checked || mode === 'PB';

  const params = new URLSearchParams();
  params.set('rr_threshold', rr);
  if (ind) params.set('industry', ind);
  if (tier) params.set('tier', tier);
  if (mode && mode !== 'ALL') params.set('mode', mode);
  if (growth !== '') params.set('min_growth', growth);
  if (minYield !== '') params.set('min_yield', minYield);
  if (search) params.set('search', search);
  params.set('include_pb', includePb ? '1' : '0');
  if (scanWatchlistOnly) {
    const wlIds =
      typeof watchlistItems !== 'undefined' && Array.isArray(watchlistItems)
        ? watchlistItems.map((w) => String(w.stock_id || '').trim()).filter(Boolean)
        : [];
    params.set('stock_ids', wlIds.length > 0 ? wlIds.join(',') : '__NONE__');
  }
  params.set('sort_by', scanSortBy);
  params.set('sort_dir', scanSortDir);
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null) params.set(k, String(v));
  }
  return params;
}

function clearScanPresetState() {
  if (activeScanPreset !== '' || scanWatchlistOnly) {
    activeScanPreset = '';
    scanWatchlistOnly = false;
    syncScanPresetUi();
  }
}

function onScanManualFilterChange() {
  clearScanPresetState();
  applyScanFilters();
}

async function applyScanPreset(presetKey) {
  const key = presetKey || 'all';
  activeScanPreset = key;
  scanWatchlistOnly = key === 'watchlist';

  if (scanSearchTimer) {
    clearTimeout(scanSearchTimer);
    scanSearchTimer = null;
  }

  const rrEl = document.getElementById('scan-filter-rr');
  const indEl = document.getElementById('scan-filter-industry');
  const tierEl = document.getElementById('scan-filter-tier');
  const modeEl = document.getElementById('scan-filter-mode');
  const growthEl = document.getElementById('scan-filter-growth');
  const yieldEl = document.getElementById('scan-filter-yield');
  const searchEl = document.getElementById('scan-filter-search');

  if (indEl) indEl.value = '';
  if (modeEl) modeEl.value = 'ALL';
  if (searchEl) searchEl.value = '';
  if (rrEl) rrEl.value = '1.5';
  if (tierEl) tierEl.value = '';
  if (growthEl) growthEl.value = '';
  if (yieldEl) yieldEl.value = '';

  if (key === 'tier4') {
    if (tierEl) tierEl.value = '4';
    scanSortBy = 'best_risk_reward';
    scanSortDir = 'desc';
  } else if (key === 'tier3plus') {
    if (tierEl) tierEl.value = '3,4';
    scanSortBy = 'tier';
    scanSortDir = 'desc';
  } else if (key === 'tier3') {
    if (tierEl) tierEl.value = '3';
    scanSortBy = 'best_risk_reward';
    scanSortDir = 'desc';
  } else if (key === 'high_rr') {
    if (rrEl) rrEl.value = '2.0';
    scanSortBy = 'best_risk_reward';
    scanSortDir = 'desc';
  } else if (key === 'high_yield') {
    if (yieldEl) yieldEl.value = '5';
    scanSortBy = 'div_yield';
    scanSortDir = 'desc';
  } else if (key === 'high_growth') {
    if (growthEl) growthEl.value = '15';
    scanSortBy = 'revenue_growth_rate';
    scanSortDir = 'desc';
  } else if (key === 'watchlist') {
    if (rrEl) rrEl.value = '0';
    scanSortBy = 'best_risk_reward';
    scanSortDir = 'desc';
  } else {
    scanSortBy = 'best_risk_reward';
    scanSortDir = 'desc';
  }

  syncScanPresetUi();
  updateScanSortIndicators();

  if (key === 'watchlist') {
    if (
      typeof isReadOnlyPublishedMode === 'undefined' || !isReadOnlyPublishedMode
    ) {
      if (typeof watchlistLoaded !== 'undefined' && !watchlistLoaded && typeof loadWatchlist === 'function') {
        await loadWatchlist();
      }
    }
    if (activeScanPreset !== 'watchlist') return;
    if (typeof watchlistItems === 'undefined' || !Array.isArray(watchlistItems) || watchlistItems.length === 0) {
      showAlert('自選清單目前為空，可點擊表格左側 ☆ 快速加入標的', 'info');
    }
  }

  await applyScanFilters();
}

function resetScanFilters() {
  applyScanPreset('all');
}

function applyScanFiltersDebounced() {
  clearScanPresetState();
  if (scanSearchTimer) clearTimeout(scanSearchTimer);
  scanSearchTimer = setTimeout(() => {
    scanSearchTimer = null;
    applyScanFilters();
  }, 220);
}

function updateScanStartButtonCount() {
  const btnScan = document.getElementById('btn-scan-start');
  const scanBtnText = document.getElementById('scan-btn-text');
  if (!btnScan || !scanBtnText || btnScan.disabled) return;
  const peCount = allCompanies.filter((c) => c.valuation_mode !== 'PB').length;
  const pbChecked = document.getElementById('scan-include-pb')?.checked;
  const labelCount = pbChecked ? allCompanies.length : peCount;
  if (labelCount > 0) {
    scanBtnText.textContent =
      typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode
        ? `瀏覽發布結果 (${labelCount} 檔)`
        : `開始市場掃描 (${labelCount} 檔)`;
  }
}

function onScanModeChange() {
  clearScanPresetState();
  const mode = document.getElementById('scan-filter-mode')?.value;
  const pbCheck = document.getElementById('scan-include-pb');
  if (mode === 'PB' && pbCheck && !pbCheck.checked) {
    pbCheck.checked = true;
    updateScanStartButtonCount();
    if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
      applyScanFilters();
      return;
    }
    if (!lastScanCompletedAt) {
      showAlert('已勾選含金融 / 營建 PB，請點擊「開始市場掃描」建立結果', 'info');
      return;
    }
    if (!lastScanIncludePb && !pbAutoRescanInFlight) {
      pbAutoRescanInFlight = true;
      Promise.resolve(runScan('full')).finally(() => {
        pbAutoRescanInFlight = false;
      });
      return;
    }
  }
  applyScanFilters();
}

function onIncludePbToggle() {
  const pbCheck = document.getElementById('scan-include-pb');
  const modeEl = document.getElementById('scan-filter-mode');
  const wantPb = Boolean(pbCheck?.checked);
  updateScanStartButtonCount();

  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    if (!wantPb && modeEl?.value === 'PB') modeEl.value = 'ALL';
    applyScanFilters();
    return;
  }

  if (!wantPb) {
    if (modeEl?.value === 'PB') modeEl.value = 'ALL';
    if (lastScanCompletedAt) {
      applyScanFilters();
    }
    return;
  }

  if (!lastScanCompletedAt) {
    showAlert('已勾選含金融 / 營建 PB，請點擊「開始市場掃描」建立結果', 'info');
    return;
  }
  if (!lastScanIncludePb && !pbAutoRescanInFlight) {
    pbAutoRescanInFlight = true;
    Promise.resolve(runScan('full')).finally(() => {
      pbAutoRescanInFlight = false;
    });
    return;
  }
  applyScanFilters();
}

function toggleScanSort(field) {
  if (scanSortBy === field) {
    scanSortDir = scanSortDir === 'desc' ? 'asc' : 'desc';
  } else {
    scanSortBy = field;
    scanSortDir = field === 'stock_id' || field === 'tier' ? 'asc' : 'desc';
  }
  updateScanSortIndicators();
  applyScanFilters();
}

async function buildReadOnlyScanPayload() {
  const includePb =
    Boolean(document.getElementById('scan-include-pb')?.checked) ||
    document.getElementById('scan-filter-mode')?.value === 'PB';
  const rel = includePb ? 'scan_all.json' : 'scan_pe.json';
  const allRows = await fetchPublishedJson(rel);
  const filtered = filterAndSortPublishedRows(allRows, getScanQueryParams());
  const m = publishedManifest || {};
  const totalTargets = includePb
    ? Number(m.total_scanned || allRows.length)
    : Number(m.pe_count || allRows.length);
  const missCount = Number(m.missing_count || 0);
  const completeCount = Math.max(0, totalTargets - missCount);
  return {
    benchmark_date: m.benchmark_date_iso || '',
    read_only_published: true,
    total_scanned: totalTargets,
    complete_count: completeCount,
    evaluated_count: Number(m.evaluated_count || allRows.length),
    skipped_count: Number(m.skipped_count || 0),
    missing_count: missCount,
    coverage_summary: {
      total_targets: totalTargets,
      complete_count: completeCount,
      evaluated_count: Number(m.evaluated_count || allRows.length),
      skipped_count: Number(m.skipped_count || 0),
      missing_count: missCount,
      coverage_pct: totalTargets > 0 ? Math.round((completeCount / totalTargets) * 1000) / 10 : 0,
    },
    missing_stocks: [],
    completed_at: m.computed_at || '',
    results: filtered,
  };
}

async function loadScanStatusIfAvailable() {
  const resultCard = document.getElementById('scan-result-card');
  try {
    if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
      if (resultCard && resultCard.classList.contains('hidden')) {
        const payload = await buildReadOnlyScanPayload();
        renderScanResultsPanel(payload);
      }
      return;
    }
    const wf = await syncWorkflowStatusOnce({ allowRenderExistingScan: !resultCard || resultCard.classList.contains('hidden') });
    if (wf && ((wf.sync && wf.sync.is_running) || (wf.scan && wf.scan.is_scanning))) {
      startSharedWorkflowPoller();
    }
  } catch (err) {
    console.warn('讀取掃描與同步狀態略過', err);
  }
}

async function applyScanFilters() {
  const reqSeq = ++scanFilterReqSeq;
  if (scanFilterAbortController) {
    try {
      scanFilterAbortController.abort();
    } catch {
      // ignore abort error
    }
    scanFilterAbortController = null;
  }
  const controller = new AbortController();
  scanFilterAbortController = controller;

  try {
    if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
      const payload = await buildReadOnlyScanPayload();
      if (reqSeq !== scanFilterReqSeq) return;
      renderScanResultsPanel(payload);
      return;
    }
    const qs = getScanQueryParams().toString();
    const resp = await fetch(`${API}/scan/status?${qs}`, { signal: controller.signal });
    const json = await resp.json();
    if (reqSeq !== scanFilterReqSeq) return;
    if (resp.ok && json.data) {
      lastScanCompletedAt = json.data.completed_at || null;
      lastScanIncludePb = Boolean(json.data.include_pb);
      if (json.data.aborted) {
        renderScanAbortBanner(json.data);
        return;
      }
      if (!json.data.completed_at) {
        showAlert('尚未執行市場掃描，已保留目前篩選條件；請點擊「開始市場掃描」', 'info');
        return;
      }
      const wantPb =
        Boolean(document.getElementById('scan-include-pb')?.checked) ||
        document.getElementById('scan-filter-mode')?.value === 'PB';
      if (wantPb && !json.data.include_pb && !json.data.is_scanning && !pbAutoRescanInFlight) {
        pbAutoRescanInFlight = true;
        showAlert('目前快照未包含 PB 標的，正在自動補掃金融 / 營建股...', 'info');
        Promise.resolve(runScan('full')).finally(() => {
          pbAutoRescanInFlight = false;
        });
        return;
      }
      renderScanResultsPanel(json.data);
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    console.warn('套用掃描篩選失敗', err);
  } finally {
    if (scanFilterAbortController === controller) {
      scanFilterAbortController = null;
    }
  }
}

async function exportScanCsv() {
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    try {
      const payload = await buildReadOnlyScanPayload();
      const csv = formatPublishedScanCsv(payload.results || []);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const dateStamp = (payload.benchmark_date || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
      a.download = `twse_valuation_scan_${dateStamp}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      showAlert(`匯出失敗：${e.message}`, 'error');
    }
    return;
  }
  const qs = getScanQueryParams();
  try {
    const resp = await fetch(`${API}/scan/export?${qs.toString()}`);
    if (!resp.ok) {
      let msg = `匯出失敗 (HTTP ${resp.status})`;
      try {
        const json = await resp.json();
        if (json?.error) msg = json.error;
      } catch {
        // ignore non-JSON error body
      }
      showAlert(msg, 'error');
      return;
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    a.download = `twse_valuation_scan_${dateStamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    showAlert(`匯出失敗：${e.message}`, 'error');
  }
}

function renderScanAbortBanner(data) {
  const progressCard = document.getElementById('scan-progress-card');
  const titleEl = document.getElementById('workflow-progress-title');
  const modePill = document.getElementById('workflow-progress-mode');
  const spinnerEl = document.getElementById('workflow-progress-spinner');
  const statusText = document.getElementById('scan-status-text');
  const countText = document.getElementById('scan-count-text');
  const barFill = document.getElementById('scan-bar-fill');
  const btnOpenSync = document.getElementById('btn-shared-open-sync-modal');
  const btnStopSync = document.getElementById('btn-shared-stop-sync');
  const code = data?.error_code ? `[${data.error_code}] ` : '';
  const reason = data?.abort_reason || data?.error || '掃描中止';
  if (progressCard) progressCard.classList.remove('hidden');
  if (titleEl) titleEl.textContent = '市場掃描中止';
  if (modePill) {
    modePill.textContent = '異常中止';
    modePill.className = 'workflow-mode-pill is-error';
  }
  if (spinnerEl) spinnerEl.classList.add('is-paused');
  if (btnOpenSync) btnOpenSync.classList.remove('hidden');
  if (btnStopSync) btnStopSync.classList.add('hidden');
  if (barFill) {
    barFill.style.width = '100%';
    barFill.style.background = '#ef4444';
  }
  if (countText) {
    countText.textContent = '中止';
  }
  if (statusText) statusText.textContent = `${code}${reason}`;
}

function renderMissingStocksTable(list) {
  const missingCard = document.getElementById('scan-missing-card');
  const summaryEl = document.getElementById('scan-missing-summary');
  const tbody = document.getElementById('scan-missing-table-body');
  if (!missingCard || !tbody) return;

  if (!latestMissingStocks.length) {
    missingCard.classList.add('hidden');
    tbody.innerHTML = '';
    return;
  }

  missingCard.classList.remove('hidden');
  if (summaryEl) {
    summaryEl.textContent =
      list.length === latestMissingStocks.length
        ? `共 ${latestMissingStocks.length} 檔因資料未齊而略過`
        : `篩選顯示 ${list.length} / ${latestMissingStocks.length} 檔缺漏個股`;
  }

  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">無符合篩選條件的缺漏標的</td></tr>';
    return;
  }

  const maxVisible = 250;
  const visible = list.slice(0, maxVisible);
  const rowsHtml = visible
    .map((m) => {
      const sid = escapeHtml(m.stock_id);
      const name = escapeHtml(m.company_name || '—');
      const ind = escapeHtml(m.industry || '—');
      const fields = Array.isArray(m.missing_fields) && m.missing_fields.length
        ? m.missing_fields.map((f) => escapeHtml(f)).join(' · ')
        : '未達完整掃描標準';
      return `
        <tr>
          <td class="label-col" style="color:var(--orange-lite);font-family:var(--font-mono);font-weight:700;">${sid}</td>
          <td style="color:var(--text);font-weight:600;">${name}</td>
          <td style="color:var(--text-soft);font-size:12px;">${ind}</td>
          <td class="scan-missing-fields-cell">${fields}</td>
          <td>
            <div class="scan-missing-row-actions">
              <button type="button" class="btn-ghost btn-compact" onclick="syncSingleStockFromMissing('${sid}')">單股補齊</button>
              <button type="button" class="btn-ghost btn-compact" onclick="selectStockFromScan('${sid}')">檢視</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  const overflowNote =
    list.length > maxVisible
      ? `<tr><td colspan="5" class="empty-cell">尚有 ${list.length - maxVisible} 檔缺漏個股，請使用上方搜尋過濾或點擊「前往資料同步」一次補齊全市場</td></tr>`
      : '';
  tbody.innerHTML = rowsHtml + overflowNote;
}

function filterMissingStocksTable(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) {
    renderMissingStocksTable(latestMissingStocks);
    return;
  }
  const filtered = latestMissingStocks.filter((m) => {
    const sid = String(m.stock_id || '').toLowerCase();
    const name = String(m.company_name || '').toLowerCase();
    const ind = String(m.industry || '').toLowerCase();
    const fields = Array.isArray(m.missing_fields) ? m.missing_fields.join(' ').toLowerCase() : '';
    return sid.includes(q) || name.includes(q) || ind.includes(q) || fields.includes(q);
  });
  renderMissingStocksTable(filtered);
}

async function syncSingleStockFromMissing(stockId) {
  if (!stockId) return;
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    showAlert('唯讀發布模式無法執行單股補齊', 'warning');
    return;
  }
  showAlert(`正在單股同步 ${stockId} 完整財報與歷史數據...`, 'info');
  try {
    const resp = await fetch(`${API}/stock/sync/${encodeURIComponent(stockId)}`, { method: 'POST' });
    const json = await resp.json();
    if (!resp.ok || json.error) {
      throw new Error(json.error || `HTTP ${resp.status}`);
    }
    const comp = json.data?.completeness;
    if (comp?.complete) {
      showAlert(`${stockId} 已補齊完整資料，正在重算市場掃描...`, 'success');
    } else {
      const stillMissing = Array.isArray(comp?.missing_fields) ? comp.missing_fields.join(' · ') : '';
      showAlert(`${stockId} 已寫入現有資料${stillMissing ? `（尚缺：${stillMissing}）` : ''}，正在重算掃描...`, 'warning');
    }
    await checkDbStatus();
    await runScan('full');
  } catch (e) {
    showAlert(`單股補齊失敗：${e.message}`, 'error');
  }
}

function renderScanResultsPanel(data) {
  if (data && data.completed_at) {
    lastScanCompletedAt = data.completed_at;
  }
  if (data && typeof data.include_pb === 'boolean') {
    lastScanIncludePb = data.include_pb;
  }
  const coverageStrip = document.getElementById('scan-coverage-strip');
  const resultCard = document.getElementById('scan-result-card');
  const titleEl = document.getElementById('scan-result-title');
  const metaEl = document.getElementById('scan-meta-line');
  const tbody = document.getElementById('scan-table-body');
  const results = data.results || [];
  const rr = document.getElementById('scan-filter-rr')?.value ?? '1.5';

  const cov = data.coverage_summary || {};
  const totalTargets = Number(cov.total_targets ?? data.total_scanned ?? 0);
  const completeCount = Number(cov.complete_count ?? data.complete_count ?? Math.max(0, totalTargets - Number(data.missing_count ?? 0)));
  const missingCount = Number(cov.missing_count ?? data.missing_count ?? 0);
  const skippedCount = Number(cov.skipped_count ?? data.skipped_count ?? 0);
  const coveragePct = Number(
    cov.coverage_pct ?? (totalTargets > 0 ? Math.round((completeCount / totalTargets) * 1000) / 10 : 0)
  );

  if (coverageStrip) {
    coverageStrip.classList.remove('hidden');
    const elTot = document.getElementById('scan-cov-total');
    const elComp = document.getElementById('scan-cov-complete');
    const elMiss = document.getElementById('scan-cov-missing');
    const elPct = document.getElementById('scan-cov-pct');
    const elSub = document.getElementById('scan-cov-sub');
    if (elTot) elTot.textContent = `${totalTargets} 檔`;
    if (elComp) elComp.textContent = `${completeCount} 檔`;
    if (elMiss) {
      elMiss.textContent = `${missingCount} 檔`;
      elMiss.className = `scan-cov-val tabular-nums ${missingCount > 0 ? 'warn' : 'pos'}`;
    }
    if (elPct) elPct.textContent = `${coveragePct.toFixed(1)}%`;
    if (elSub) {
      elSub.textContent =
        missingCount > 0
          ? `略過未達標 ${missingCount} 檔 · 虧損/新股排除 ${skippedCount} 檔`
          : `全市場完整達標 · 虧損/新股排除 ${skippedCount} 檔`;
    }
  }

  if (titleEl) {
    const minY = document.getElementById('scan-filter-yield')?.value ?? '';
    const tierVal = document.getElementById('scan-filter-tier')?.value ?? '';
    const searchVal = document.getElementById('scan-filter-search')?.value?.trim() ?? '';
    const extraTags = [];
    if (tierVal === '4') extraTags.push('Tier 4');
    else if (tierVal === '3,4') extraTags.push('Tier 3+');
    else if (tierVal) extraTags.push(`Tier ${tierVal}`);
    if (minY !== '' && Number(minY) > 0) extraTags.push(`殖利率 ≥ ${minY}%`);
    if (searchVal) extraTags.push(`搜尋「${searchVal}」`);
    if (scanWatchlistOnly) extraTags.push('僅自選股');
    const extraSuffix = extraTags.length ? ` · ${extraTags.join(' · ')}` : '';
    titleEl.textContent = `${results.length} / ${completeCount} 檔完整標的符合條件（盈虧比 ≥ ${rr}x${extraSuffix}）`;
  }
  if (metaEl) {
    const parts = [];
    if (data.benchmark_date) parts.push(`基準日 ${data.benchmark_date}`);
    if (data.read_only_published) parts.push('靜態發布快照');
    parts.push(`完整 ${completeCount}/${totalTargets}`);
    if (missingCount > 0) parts.push(`缺漏 ${missingCount}`);
    if (skippedCount > 0) parts.push(`排除 ${skippedCount}`);
    metaEl.textContent = parts.join(' · ');
  }

  applyScanColumnModeUi();
  updateScanSortIndicators();

  if (!results.length) {
    const emptyMsg =
      completeCount === 0
        ? '尚無足夠完整資料之個股，請先執行「資料同步」'
        : '目前篩選條件下無符合盈虧比或成長條件的完整標的';
    tbody.innerHTML = `<tr><td colspan="15" class="empty-cell">${escapeHtml(emptyMsg)}</td></tr>`;
  } else {
    tbody.innerHTML = results
      .map((r) => {
        const sidRaw = String(r.股票代號 || r.stock_id || '');
        const sid = escapeHtml(sidRaw);
        const name = escapeHtml(r.公司名稱 || r.company_name || '—');
        const ind = escapeHtml(r.產業別 || r.industry || '—');
        const vMode = r.valuation_mode || r['估值模式'] || 'PE';
        const price = Number(r.目前股價 ?? r.price_current ?? 0);
        const lowCon = Number(r.price_lower_con ?? r['股價下限（保守）'] ?? 0);
        const highCon = Number(r.price_upper_con ?? r['股價上限（保守）'] ?? 0);
        const upsideBest = Number(r.upside_best ?? r.upside_con ?? r['向上空間（保守）'] ?? 0);
        const downsideBest = Number(r.downside_best ?? r.downside_con ?? r['向下空間（保守）'] ?? 0);
        const cashDiv = Number(r.cash_div ?? r['現金股利'] ?? 0);
        const divYield = r.div_yield !== undefined
          ? Number(r.div_yield)
          : r['殖利率(%)'] !== undefined
          ? Number(r['殖利率(%)'])
          : price > 0 ? (cashDiv / price) * 100 : 0;
        const cy = r.今年預估EPS ?? r.eps_this_year ?? 0;
        const ny = r.明年預估EPS ?? r.eps_next_year ?? 0;
        const revYoy = r['營收成長率(%)'] ?? r.revenue_growth_rate ?? 0;
        const netMargin = r['平均淨利率(%)'] ?? r.avg_net_margin ?? 0;
        const rrCon = Number(r.risk_reward_con ?? r['盈虧比（保守）'] ?? 0);
        const rrVal = r.盈虧比 ?? r.best_risk_reward ?? 0;
        const clsObj = r.classification || {};
        const clsLabel = escapeHtml(r.分類 || clsObj.label || '—');
        const clsTier = Number(r.分類等級 ?? clsObj.tier ?? 0) || 0;
        const coreFailCnt = Number(r.核心未過數 ?? r.core_failed_count ?? clsObj.core_failed_count ?? 0) || 0;
        const minorFailCnt = Number(r.小瑕疵數 ?? r.minor_failed_count ?? clsObj.minor_failed_count ?? 0) || 0;
        const naCnt = Number(r.NA項數 ?? r.na_count ?? clsObj.na_count ?? 0) || 0;
        const clsTipParts = [];
        if (typeof clsObj.core_total_count === 'number' && clsObj.core_total_count > 0) {
          clsTipParts.push(`核心 ${clsObj.core_passed_count ?? 0}/${clsObj.core_total_count} · 小瑕疵項 ${clsObj.minor_passed_count ?? 0}/${clsObj.minor_total_count ?? 0}`);
        }
        if (Array.isArray(clsObj.failed_core_items) && clsObj.failed_core_items.length > 0) {
          clsTipParts.push(`硬傷：${clsObj.failed_core_items.map((x) => x.label).join('、')}`);
        } else if (coreFailCnt > 0) {
          clsTipParts.push(`硬傷 ${coreFailCnt} 項`);
        }
        if (Array.isArray(clsObj.failed_minor_items) && clsObj.failed_minor_items.length > 0) {
          clsTipParts.push(`小瑕疵：${clsObj.failed_minor_items.map((x) => x.label).join('、')}`);
        } else if (minorFailCnt > 0) {
          clsTipParts.push(`小瑕疵 ${minorFailCnt} 項`);
        }
        if (Array.isArray(clsObj.na_items) && clsObj.na_items.length > 0) {
          clsTipParts.push(`N/A (不扣分)：${clsObj.na_items.map((x) => x.label).join('、')}`);
        } else if (naCnt > 0) {
          clsTipParts.push(`N/A ${naCnt} 項 (不扣分)`);
        }
        const clsTipAttr = clsTipParts.length ? ` title="${escapeHtml(clsTipParts.join('\n'))}"` : '';
        const naBadgeHtml =
          naCnt > 0
            ? `<span class="scan-na-note" title="${escapeHtml(Array.isArray(clsObj.na_items) && clsObj.na_items.length ? clsObj.na_items.map((x) => `• ${x.label}`).join('\n') : `有 ${naCnt} 項檢核為 N/A（不扣分）`)}">N/A ${naCnt}</span>`
            : '';
        const warnCount = Number(r.warnings_count || 0) || 0;
        const warnTitles = Array.isArray(r.quality_warnings)
          ? r.quality_warnings.map((w) => w.title || w.code).filter(Boolean).join('；')
          : '';
        const modeTag =
          vMode === 'PB'
            ? '<span class="scan-mode-tag">PB</span>'
            : '';
        const warnNote =
          warnCount > 0
            ? `<span class="scan-warn-note" title="${escapeHtml(warnTitles || '存在財務或估值警示')}">⚠ ${warnCount}</span>`
            : '';
        const saved = typeof isStockInWatchlist === 'function' ? isStockInWatchlist(sidRaw) : false;
        const starTitle = saved ? `從自選清單移除 ${sidRaw}` : `快速加入 ${sidRaw} 至自選清單`;
        const rangeText = lowCon > 0 && highCon > 0
          ? `$${lowCon.toFixed(1)} ~ $${highCon.toFixed(1)}`
          : '—';
        const upText = `上 ${upsideBest >= 0 ? '+' : ''}${upsideBest.toFixed(1)}%`;
        const floorDelta = -downsideBest;
        const downText = `下 ${floorDelta >= 0 ? '+' : ''}${floorDelta.toFixed(1)}%`;
        const divText = cashDiv > 0 ? `$${cashDiv.toFixed(2)}` : '—';
        const yieldText = divYield > 0 ? `${divYield.toFixed(2)}%` : '—';

        return `
        <tr onclick="selectStockFromScan('${sid}')" style="cursor:pointer;">
          <td class="scan-star-col" onclick="event.stopPropagation();">
            <button type="button" class="scan-star-btn${saved ? ' saved' : ''}" data-star-sid="${sid}" data-target-buy="${lowCon > 0 ? lowCon.toFixed(1) : ''}" title="${escapeHtml(starTitle)}" aria-label="${escapeHtml(starTitle)}" aria-pressed="${saved ? 'true' : 'false'}" onclick="toggleScanRowWatchlist(event, '${sid}')">${saved ? '★' : '☆'}</button>
          </td>
          <td class="scan-id-col">${sid}</td>
          <td class="scan-name-col">${name}${modeTag}${warnNote}</td>
          <td class="scan-ind-col">${ind}</td>
          <td class="num-col pos">$${price.toFixed(1)}</td>
          <td class="num-col col-extra scan-range-cell">${rangeText}</td>
          <td class="num-col col-extra scan-dual-cell"><div class="${upsideBest >= 0 ? 'scan-delta-pos' : 'scan-delta-neg'}">${upText}</div><div class="scan-sub-val">${downText}</div></td>
          <td class="num-col col-extra scan-dual-cell"><div>${divText}</div><div class="scan-sub-val">${yieldText}</div></td>
          <td class="num-col">${vMode === 'PB' ? '—' : Number(cy).toFixed(2)}</td>
          <td class="num-col">${vMode === 'PB' ? '—' : Number(ny).toFixed(2)}</td>
          <td class="num-col">${Number(revYoy).toFixed(1)}%</td>
          <td class="num-col">${Number(netMargin).toFixed(1)}%</td>
          <td class="num-col col-extra">${rrCon.toFixed(2)}</td>
          <td class="num-col scan-rr-best">${Number(rrVal).toFixed(2)}</td>
          <td><span class="badge tier-${clsTier}"${clsTipAttr}>${clsLabel}</span>${naBadgeHtml}</td>
        </tr>
      `;
      })
      .join('');
  }
  resultCard.classList.remove('hidden');

  latestMissingStocks = Array.isArray(data.missing_stocks) ? data.missing_stocks : [];
  const searchVal = document.getElementById('scan-missing-search')?.value || '';
  if (searchVal.trim()) {
    filterMissingStocksTable(searchVal);
  } else {
    renderMissingStocksTable(latestMissingStocks);
  }
}

async function runScan(mode) {
  const btnStart = document.getElementById('btn-scan-start');
  const btnText = document.getElementById('scan-btn-text');
  const btnIcon = document.getElementById('scan-btn-icon');
  const progressCard = document.getElementById('scan-progress-card');
  const barFill = document.getElementById('scan-bar-fill');
  const countText = document.getElementById('scan-count-text');
  const statusText = document.getElementById('scan-status-text');

  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    try {
      const payload = await buildReadOnlyScanPayload();
      renderScanResultsPanel(payload);
    } catch (e) {
      showAlert(`載入發布結果失敗：${e.message}`, 'error');
    }
    return;
  }

  btnStart.disabled = true;
  btnText.textContent = '掃描計算中...';
  btnIcon.innerHTML = '<span class="spinner"></span>';

  progressCard.classList.remove('hidden');
  renderWorkflowSteps('scan', 1, 4, false);
  const titleEl = document.getElementById('workflow-progress-title');
  const modePill = document.getElementById('workflow-progress-mode');
  const spinnerEl = document.getElementById('workflow-progress-spinner');
  const btnOpenSync = document.getElementById('btn-shared-open-sync-modal');
  const btnStopSync = document.getElementById('btn-shared-stop-sync');
  if (titleEl) titleEl.textContent = '市場掃描進度';
  if (modePill) {
    modePill.textContent = '計算中';
    modePill.className = 'workflow-mode-pill';
  }
  if (spinnerEl) spinnerEl.classList.remove('is-paused');
  if (btnOpenSync) btnOpenSync.classList.add('hidden');
  if (btnStopSync) btnStopSync.classList.add('hidden');
  barFill.style.background = '';
  barFill.style.width = '0%';
  countText.textContent = '0%';
  statusText.textContent = '正在準備市場掃描...';

  if (!allCompanies || allCompanies.length === 0) {
    await loadCompaniesData();
  }
  const totalStocks = allCompanies.length || 0;

  if (scanProgressTimer) {
    clearInterval(scanProgressTimer);
    scanProgressTimer = null;
  }

  const resetScanButton = (totFallback) => {
    btnStart.disabled = false;
    const peCount = allCompanies.filter((c) => c.valuation_mode !== 'PB').length;
    const pbChecked = document.getElementById('scan-include-pb')?.checked;
    const labelCount = pbChecked ? allCompanies.length : peCount || totFallback || 0;
    btnText.textContent =
      labelCount > 0 ? `開始市場掃描 (${labelCount} 檔)` : '開始市場掃描';
    btnIcon.textContent = '';
  };

  const abortScanUi = (data) => {
    if (scanProgressTimer) {
      clearInterval(scanProgressTimer);
      scanProgressTimer = null;
    }
    renderScanAbortBanner(data);
    const code = data?.error_code ? `[${data.error_code}] ` : '';
    showAlert(`掃描無法執行：${code}${data?.abort_reason || data?.error || '資料庫尚無基準日資料'}`, 'warning');
    resetScanButton(totalStocks);
  };

  const finishScanUi = (data) => {
    if (scanProgressTimer) {
      clearInterval(scanProgressTimer);
      scanProgressTimer = null;
    }
    const tot = data.total_scanned || data.total || totalStocks;
    const missCount = Number(data.missing_count || 0);
    barFill.style.background = '';
    barFill.style.width = '100%';
    countText.textContent = `${tot} / ${tot} (100%)`;
    statusText.textContent = data.benchmark_date
      ? `掃描完成 · 基準日 ${data.benchmark_date}`
      : `掃描完成 (${tot} 檔)`;
    if (modePill) {
      modePill.textContent = '已完成';
      modePill.className = 'workflow-mode-pill is-done';
    }
    if (spinnerEl) spinnerEl.classList.add('is-paused');
    renderWorkflowSteps('scan', 4, 4, true);

    renderScanResultsPanel(data);
    const results = data.results || [];
    const missNote = missCount > 0 ? `，另有 ${missCount} 檔資料缺漏待同步` : '';
    showAlert(`掃描完成：符合 ${results.length} 檔${missNote}`, missCount > 0 ? 'info' : 'success');
    resetScanButton(tot);
    const topTxt = document.getElementById('master-sync-top-text');
    if (topTxt) topTxt.textContent = '資料同步';
  };

  try {
    const qs = getScanQueryParams().toString();
    const startResp = await fetch(`${API}/scan/start?${qs}`, { method: 'POST' });
    const startJson = await startResp.json();

    if (!startResp.ok || startJson.error) {
      if (startResp.status === 409) {
        await syncWorkflowStatusOnce({ allowRenderExistingScan: false });
        startSharedWorkflowPoller();
        showAlert(startJson.error || '完整同步執行中，下方已即時顯示進度', 'warning');
        return;
      }
      if (startJson.data?.aborted) {
        abortScanUi(startJson.data);
        return;
      }
      throw new Error(startJson.error || '啟動掃描失敗');
    }

    if (startJson.data?.aborted) {
      abortScanUi(startJson.data);
      return;
    }

    if (startJson.data && !startJson.data.is_scanning && startJson.data.completed_at) {
      finishScanUi(startJson.data);
      return;
    }

    const statusQs = getScanQueryParams().toString();
    scanProgressTimer = setInterval(async () => {
      try {
        const statusResp = await fetch(`${API}/scan/status?${statusQs}`);
        const statusJson = await statusResp.json();

        if (statusResp.ok && statusJson.data) {
          const data = statusJson.data;
          if (data.aborted) {
            abortScanUi(data);
            return;
          }
          const cur = data.current || 0;
          const tot = data.total || totalStocks;
          const pct =
            typeof data.percent === 'number' ? data.percent : tot > 0 ? (cur / tot) * 100 : 0;

          barFill.style.width = `${Math.min(100, pct)}%`;
          countText.textContent = `${cur} / ${tot} (${Math.round(pct)}%)`;
          if (data.status_text) statusText.textContent = data.status_text;
          const topTxt = document.getElementById('master-sync-top-text');
          if (topTxt && data.is_scanning) topTxt.textContent = `掃描中 ${Math.round(pct)}%`;

          renderWorkflowSteps('scan', data.step || (pct < 25 ? 1 : pct < 75 ? 2 : pct < 95 ? 3 : 4), 4, false);

          if (!data.is_scanning && (pct >= 100 || data.completed_at)) {
            finishScanUi(data);
          }
        }
      } catch (pollErr) {
        console.warn('輪詢掃描狀態中...', pollErr);
      }
    }, 200);
  } catch (e) {
    if (scanProgressTimer) {
      clearInterval(scanProgressTimer);
      scanProgressTimer = null;
    }
    showAlert(`掃描失敗：${e.message}`, 'error');
    resetScanButton(totalStocks);
  }
}

function selectStockFromScan(stockId) {
  if (!stockId) return;
  switchTab('single');
  document.getElementById('input-stock-id').value = stockId;
  hideAutocomplete();
  runAutoValuation();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderWorkflowSteps(mode, activeStep, totalPhases = 4, allDone = false) {
  const grid = document.getElementById('workflow-steps-grid');
  if (!grid) return;

  const labels =
    mode === 'sync'
      ? totalPhases >= 5
        ? ['TWSE 基礎表', '整批月營收', '整批三大財報', '股價餘缺補齊', '市場掃描']
        : ['TWSE 基礎表', '整批月營收', '整批三大財報', '股價餘缺補齊']
      : ['讀取清單', '完整性檢核', '估值計算', '排行彙整'];

  const total = labels.length;
  grid.classList.toggle('steps-5', total === 5);

  const curStep = Math.max(1, Math.min(total, Number(activeStep) || 1));
  grid.innerHTML = labels
    .map((label, idx) => {
      const stepNum = idx + 1;
      const cls =
        allDone || stepNum < curStep
          ? 'scan-step-item done'
          : stepNum === curStep
          ? 'scan-step-item active'
          : 'scan-step-item';
      return `<div class="${cls}" id="step-scan-${stepNum}"><span class="step-dot"></span>${escapeHtml(label)}</div>`;
    })
    .join('');
}

function setScanStep(stepNum, allDone = false) {
  renderWorkflowSteps('scan', stepNum, 4, allDone);
}

let _syncPollInterval = null;
let _sharedWorkflowPollInterval = null;
let _lastKnownSyncRunning = false;
let _lastKnownScanRunning = false;
let _keepWorkflowDoneBanner = false;

async function loadSchedulerStatus() {
  const chk = document.getElementById('chk-scheduler-enabled');
  const line = document.getElementById('scheduler-status-line');
  const btnRunNow = document.getElementById('btn-scheduler-run-now');
  const btnStartBatch = document.getElementById('btn-start-mops-batch');
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    if (chk) {
      chk.checked = false;
      chk.disabled = true;
    }
    if (btnRunNow) btnRunNow.disabled = true;
    if (btnStartBatch) btnStartBatch.disabled = true;
    if (line) {
      const bd = publishedManifest?.benchmark_date_iso || '';
      line.textContent = `唯讀發布模式${bd ? ` · 基準日 ${bd}` : ''} · 每日盤後由排程自動更新`;
    }
    return null;
  }
  if (chk) chk.disabled = false;
  if (btnRunNow) btnRunNow.disabled = false;
  if (btnStartBatch) btnStartBatch.disabled = false;

  try {
    const resp = await fetch(`${API}/scheduler/status`);
    const json = await safeJsonFromResponse(resp);
    if (!resp.ok || !json || !json.data) return null;
    const s = json.data;
    if (chk) chk.checked = Boolean(s.enabled);
    if (line) {
      const lastRun = s.last_scheduled_run_at ? `上次執行 ${s.last_scheduled_run_at}` : '尚未執行';
      line.textContent = `排程 ${s.next_scheduled_window} · ${lastRun} · 門檻 ${s.stale_hours}h`;
    }
    return s;
  } catch {
    return null;
  }
}

async function toggleAutoScheduler(enabled) {
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    showAlert('唯讀發布模式無法變更排程', 'warning');
    return;
  }
  try {
    const resp = await fetch(`${API}/scheduler/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: Boolean(enabled) }),
    });
    if (resp.ok) {
      await loadSchedulerStatus();
      await checkDbStatus();
      showAlert(enabled ? '已啟用盤後自動排程' : '已暫停盤後自動排程', 'info');
    }
  } catch (e) {
    showAlert(`更新排程失敗：${e.message}`, 'error');
  }
}

async function triggerSchedulerNow() {
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    showAlert('唯讀發布模式無法執行即時同步', 'warning');
    return;
  }
  const btn = document.getElementById('btn-scheduler-run-now');
  if (btn) btn.disabled = true;
  try {
    showAlert('正在同步盤後最新股價與營收...', 'info');
    const resp = await fetch(`${API}/scheduler/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_now: true, sync_mode: 'light' }),
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json.error || '同步失敗');
    await Promise.all([loadSchedulerStatus(), checkDbStatus(), loadCompaniesData()]);
    if (typeof runAutoValuation === 'function' && document.getElementById('input-stock-id')?.value?.trim()) {
      await runAutoValuation();
    }
    const trig = json.data?.trigger;
    const qDate = json.data?.last_quote_date;
    const formattedDate =
      qDate && String(qDate).length === 8
        ? `${qDate.slice(0, 4)}-${qDate.slice(4, 6)}-${qDate.slice(6, 8)}`
        : '';
    if (trig && trig.reason === 'already_syncing') {
      showAlert('目前已有同步任務執行中，請稍候再試', 'warning');
    } else if (trig && trig.triggered && trig.critical_quote_ok === false) {
      showAlert('行情同步未成功（請檢查網路或稍後重試）', 'warning');
    } else {
      showAlert(formattedDate ? `最新收盤行情已同步（${formattedDate}）` : '最新市場數據已同步', 'success');
    }
  } catch (e) {
    showAlert(`同步失敗：${e.message}`, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function checkDbStatus() {
  const badge = document.getElementById('db-status-badge');
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode && publishedManifest) {
    if (badge) {
      badge.textContent = `${publishedManifest.companies_count} 檔 · 唯讀發布 ${publishedManifest.benchmark_date_iso}`;
    }
    await loadSchedulerStatus();
    return;
  }

  try {
    const [resp, sched] = await Promise.all([fetch(`${API}/db/status`), loadSchedulerStatus()]);
    const json = await safeJsonFromResponse(resp);
    if (resp.ok && json && json.data) {
      const d = json.data;
      if (badge) {
        const schedTag = sched
          ? sched.enabled
            ? ` · 排程 ${sched.post_market_time}`
            : ' · 排程暫停'
          : '';
        if (d.is_syncing) {
          badge.innerHTML = `${Number(d.companies_count) || 0} 檔 · <span style="color:var(--orange-lite);font-weight:700;">同步中...</span>`;
          if (!_syncPollInterval) {
            _syncPollInterval = setInterval(async () => {
              try {
                const checkResp = await fetch(`${API}/db/status`);
                const checkJson = await safeJsonFromResponse(checkResp);
                if (checkResp.ok && checkJson && checkJson.data && !checkJson.data.is_syncing) {
                  clearInterval(_syncPollInterval);
                  _syncPollInterval = null;
                  await checkDbStatus();
                  await loadCompaniesData();
                  showAlert('市場資料同步完成', 'success');
                }
              } catch {
                // Transient proxy/network hiccup; retry on next tick
              }
            }, 3000);
          }
        } else {
          const qd =
            d.last_quote_date && String(d.last_quote_date).length === 8
              ? `盤後 ${d.last_quote_date.slice(0, 4)}-${d.last_quote_date.slice(4, 6)}-${d.last_quote_date.slice(6, 8)}`
              : d.last_sync_time;
          badge.innerHTML = `${Number(d.companies_count) || 0} 檔 · ${escapeHtml(qd)}${escapeHtml(schedTag)}`;
        }
      }
    }
  } catch (e) {
    console.error('取得資料庫狀態失敗', e);
  }
}

/* ─── 市場資料同步、健康檢驗、排程控制與共用即時進度引擎 ─── */
function formatElapsedText(elapsedSeconds) {
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0) return '—';
  const total = Math.floor(elapsedSeconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function renderSyncModalStatus(d) {
  if (!d) return;
  const statusText = document.getElementById('mops-status-text');
  const percentText = document.getElementById('mops-percent-text');
  const barFill = document.getElementById('mops-bar-fill');
  const curStock = document.getElementById('mops-cur-stock');
  const doneCount = document.getElementById('mops-done-count');
  const successCount = document.getElementById('mops-success-count');
  const speedVal = document.getElementById('mops-speed-val');
  const elapsedVal = document.getElementById('mops-elapsed-val');
  const logConsole = document.getElementById('mops-log-console');
  const btnStart = document.getElementById('btn-start-mops-batch');
  const btnStop = document.getElementById('btn-stop-mops-batch');

  if (statusText) statusText.textContent = d.status_text || '準備就緒';
  const pct = Number(d.percent || 0);
  if (percentText) percentText.textContent = `${pct.toFixed(1)}%`;
  if (barFill) barFill.style.width = `${Math.min(100, pct)}%`;

  if (curStock) {
    if (d.current_stock) {
      curStock.textContent = `${d.current_stock} ${d.current_name || ''}`;
    } else if (d.current_name) {
      curStock.textContent = d.current_name;
    } else {
      curStock.textContent = d.phase_label || '—';
    }
  }

  if (doneCount) {
    if (d.workflow_phase === 'twse_base' && d.phase_total > 1) {
      doneCount.textContent = `${d.phase_current || 0} / ${d.phase_total} 批`;
    } else if (d.workflow_phase === 'batch_revenue' || d.workflow_phase === 'batch_financials') {
      doneCount.textContent = `${d.phase_current || 0} / ${d.phase_total || 0} 期`;
    } else {
      doneCount.textContent = `${d.current_index || 0} / ${d.total_stocks || 0}`;
    }
  }
  if (successCount) successCount.textContent = `${d.success_count || 0}`;
  if (speedVal) speedVal.textContent = `${d.speed_sps || 0} 檔/秒`;

  if (elapsedVal) {
    if (d.elapsed_seconds > 0 || d.is_running) {
      elapsedVal.textContent = formatElapsedText(Number(d.elapsed_seconds || 0));
    } else {
      elapsedVal.textContent = '—';
    }
  }

  if (logConsole && d.recent_logs && d.recent_logs.length) {
    logConsole.innerHTML = d.recent_logs.map((l) => `<div>${escapeHtml(l)}</div>`).join('');
    logConsole.scrollTop = logConsole.scrollHeight;
  }

  if (d.is_running) {
    if (btnStart) {
      btnStart.disabled = true;
      btnStart.textContent = d.auto_scan_status === 'running' ? '市場掃描中...' : '同步中...';
    }
    if (btnStop) btnStop.disabled = d.auto_scan_status === 'running';
  } else if (d.scanner_running) {
    if (btnStart) {
      btnStart.disabled = true;
      btnStart.textContent = '市場掃描中（已暫鎖）';
    }
    if (btnStop) btnStop.disabled = true;
  } else {
    if (btnStart) {
      btnStart.disabled = false;
      btnStart.textContent = '完整同步＋補齊財報';
    }
    if (btnStop) btnStop.disabled = true;
  }
}

function renderSharedWorkflowProgress(wf, options = {}) {
  const sync = wf?.sync || null;
  const scan = wf?.scan || null;
  const isSyncRunning = Boolean(sync?.is_running);
  const isScanRunning = Boolean(scan?.is_scanning);

  // 1. 頂部導覽列 CTA 同步顯示執行進度
  const topBtnTxt = document.getElementById('master-sync-top-text');
  if (topBtnTxt) {
    if (isSyncRunning) {
      const pct = Math.round(Number(sync.percent || 0));
      topBtnTxt.textContent =
        sync.workflow_phase === 'local_scan' ? `掃描中 ${pct}%` : `同步中 ${pct}%`;
    } else if (isScanRunning) {
      topBtnTxt.textContent = `掃描中 ${Math.round(Number(scan.percent || 0))}%`;
    } else {
      topBtnTxt.textContent = '資料同步';
    }
  }

  // 2. 掃描頁主按鈕鎖定與狀態字樣
  const btnScan = document.getElementById('btn-scan-start');
  const scanBtnText = document.getElementById('scan-btn-text');
  const scanBtnIcon = document.getElementById('scan-btn-icon');
  if (btnScan && scanBtnText) {
    if (isSyncRunning) {
      btnScan.disabled = true;
      if (scanBtnIcon) scanBtnIcon.innerHTML = '<span class="spinner"></span>';
      const pct = Math.round(Number(sync.percent || 0));
      scanBtnText.textContent =
        sync.workflow_phase === 'local_scan'
          ? `自動重算市場掃描中 (${pct}%)`
          : `全市場資料同步中 (${pct}% · 請見下方進度)`;
    } else if (isScanRunning) {
      btnScan.disabled = true;
      if (scanBtnIcon) scanBtnIcon.innerHTML = '<span class="spinner"></span>';
      scanBtnText.textContent = '掃描計算中...';
    } else {
      btnScan.disabled = false;
      if (scanBtnIcon) scanBtnIcon.textContent = '';
      const peCount = allCompanies.filter((c) => c.valuation_mode !== 'PB').length;
      const pbChecked = document.getElementById('scan-include-pb')?.checked;
      const labelCount = pbChecked ? allCompanies.length : peCount;
      scanBtnText.textContent =
        labelCount > 0 ? `開始市場掃描 (${labelCount} 檔)` : '開始市場掃描';
    }
  }

  // 3. 共用進度卡片 (#scan-progress-card)
  const progressCard = document.getElementById('scan-progress-card');
  const titleEl = document.getElementById('workflow-progress-title');
  const modePill = document.getElementById('workflow-progress-mode');
  const spinnerEl = document.getElementById('workflow-progress-spinner');
  const statusText = document.getElementById('scan-status-text');
  const countText = document.getElementById('scan-count-text');
  const barFill = document.getElementById('scan-bar-fill');
  const btnOpenSync = document.getElementById('btn-shared-open-sync-modal');
  const btnStopSync = document.getElementById('btn-shared-stop-sync');

  if (progressCard) {
    if (isSyncRunning) {
      _keepWorkflowDoneBanner = true;
      progressCard.classList.remove('hidden');
      if (titleEl) titleEl.textContent = sync.auto_scan_after_sync ? '全市場同步與掃描進度' : '全市場資料同步進度';
      if (modePill) {
        modePill.textContent = sync.phase_label || '同步中';
        modePill.className = 'workflow-mode-pill';
      }
      if (spinnerEl) spinnerEl.classList.remove('is-paused');
      if (btnOpenSync) btnOpenSync.classList.remove('hidden');
      if (btnStopSync) {
        btnStopSync.classList.remove('hidden');
        btnStopSync.disabled = sync.workflow_phase === 'local_scan';
      }
      const pct = Math.min(100, Number(sync.percent || 0));
      if (barFill) {
        barFill.style.background = '';
        barFill.style.width = `${pct}%`;
      }
      if (statusText) statusText.textContent = sync.status_text || '正在進行整批資料同步...';
      if (countText) {
        const stepProgress =
          sync.phase_total > 0 &&
          ((sync.workflow_phase === 'twse_base' && sync.phase_total > 1) ||
            sync.workflow_phase === 'batch_revenue' ||
            sync.workflow_phase === 'batch_financials' ||
            sync.workflow_phase === 'stock_gap_fill')
            ? `${sync.phase_current || 0}/${sync.phase_total} · `
            : '';
        countText.textContent = `${stepProgress}${pct.toFixed(1)}%`;
      }
      renderWorkflowSteps('sync', sync.phase_index || 1, sync.total_phases || 4, false);
    } else if (isScanRunning) {
      _keepWorkflowDoneBanner = true;
      progressCard.classList.remove('hidden');
      if (titleEl) titleEl.textContent = '市場掃描進度';
      if (modePill) {
        modePill.textContent = '市場掃描';
        modePill.className = 'workflow-mode-pill';
      }
      if (spinnerEl) spinnerEl.classList.remove('is-paused');
      if (btnOpenSync) btnOpenSync.classList.add('hidden');
      if (btnStopSync) btnStopSync.classList.add('hidden');
      const cur = scan.current || 0;
      const tot = scan.total || 0;
      const pct = Math.min(100, typeof scan.percent === 'number' ? scan.percent : tot > 0 ? (cur / tot) * 100 : 0);
      if (barFill) {
        barFill.style.background = '';
        barFill.style.width = `${pct}%`;
      }
      if (statusText) statusText.textContent = scan.status_text || '正在執行市場掃描...';
      if (countText) countText.textContent = `${cur} / ${tot} (${Math.round(pct)}%)`;
      renderWorkflowSteps('scan', scan.step || 1, 4, false);
    } else if (scan?.aborted) {
      renderScanAbortBanner(scan);
    } else if (_keepWorkflowDoneBanner && sync && (sync.workflow_phase === 'completed' || sync.workflow_phase === 'aborted' || sync.workflow_phase === 'failed')) {
      progressCard.classList.remove('hidden');
      const okDone = sync.workflow_phase === 'completed';
      if (titleEl) titleEl.textContent = '全市場資料同步進度';
      if (modePill) {
        modePill.textContent = okDone ? '已完成' : sync.workflow_phase === 'aborted' ? '已中斷' : '異常';
        modePill.className = `workflow-mode-pill ${okDone ? 'is-done' : 'is-error'}`;
      }
      if (spinnerEl) spinnerEl.classList.add('is-paused');
      if (btnOpenSync) btnOpenSync.classList.remove('hidden');
      if (btnStopSync) btnStopSync.classList.add('hidden');
      if (barFill) {
        barFill.style.width = `${Math.min(100, Number(sync.percent || (okDone ? 100 : 0)))}%`;
        barFill.style.background = sync.workflow_phase === 'failed' ? '#ef4444' : '';
      }
      if (statusText) statusText.textContent = sync.status_text || (okDone ? '完整同步完成' : '已停止');
      if (countText) countText.textContent = `${Number(sync.percent || 0).toFixed(1)}%`;
      renderWorkflowSteps('sync', sync.total_phases || 4, sync.total_phases || 4, okDone);
    }
  }

  // 4. 同步更新 Modal 內的數據
  if (sync) {
    renderSyncModalStatus(sync);
  }

  // 5. 若完成已有本地掃描結果，且允許渲染或剛剛結束同步，則即時刷新結果表與覆蓋率
  if (!isScanRunning && scan && !scan.aborted && scan.completed_at) {
    const syncJustFinished = _lastKnownSyncRunning && !isSyncRunning;
    if (options.allowRenderExistingScan || (syncJustFinished && sync?.auto_scan_status === 'completed')) {
      renderScanResultsPanel(scan);
    }
  }
}

async function syncWorkflowStatusOnce(options = {}) {
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    return null;
  }
  const qs = getScanQueryParams().toString();
  const resp = await fetch(`${API}/workflow/status?${qs}`);
  const json = await safeJsonFromResponse(resp);
  if (!resp.ok || !json || !json.data) return null;

  const wf = json.data;
  const isSyncRunning = Boolean(wf.sync?.is_running);
  const isScanRunning = Boolean(wf.scan?.is_scanning);
  const syncJustFinished = _lastKnownSyncRunning && !isSyncRunning;

  renderSharedWorkflowProgress(wf, options);

  _lastKnownSyncRunning = isSyncRunning;
  _lastKnownScanRunning = isScanRunning;

  if (syncJustFinished) {
    await Promise.all([checkDbStatus(), loadCompaniesData()]);
    const modal = document.getElementById('mops-batch-modal');
    if (modal && !modal.classList.contains('hidden')) {
      loadDataHealthReport();
    }
    if (wf.sync?.workflow_phase === 'completed') {
      showAlert(
        wf.sync?.auto_scan_status === 'completed'
          ? '全市場資料同步與市場掃描皆已完成！'
          : '全市場資料同步完成！',
        'success'
      );
    }
  }

  if (!isSyncRunning && !isScanRunning && _sharedWorkflowPollInterval) {
    clearInterval(_sharedWorkflowPollInterval);
    _sharedWorkflowPollInterval = null;
  }

  return wf;
}

function startSharedWorkflowPoller() {
  if (_sharedWorkflowPollInterval) return;
  _sharedWorkflowPollInterval = setInterval(() => {
    syncWorkflowStatusOnce({ allowRenderExistingScan: false }).catch((err) =>
      console.warn('共用狀態輪詢失敗', err)
    );
  }, 900);
}

async function initWorkflowProgressPoller() {
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) return;
  try {
    const wf = await syncWorkflowStatusOnce({ allowRenderExistingScan: true });
    if (wf && ((wf.sync && wf.sync.is_running) || (wf.scan && wf.scan.is_scanning))) {
      startSharedWorkflowPoller();
    }
  } catch (err) {
    console.warn('初始化工作進度狀態失敗', err);
  }
}

let _healthSearchTimer = null;

function applyHealthMissingSearchDebounced() {
  if (_healthSearchTimer) clearTimeout(_healthSearchTimer);
  _healthSearchTimer = setTimeout(() => {
    loadDataHealthReport();
  }, 240);
}

function toggleHealthMissingDrawer() {
  const drawer = document.getElementById('health-missing-drawer');
  const btn = document.getElementById('btn-toggle-health-missing');
  if (!drawer) return;
  const willOpen = drawer.classList.contains('hidden');
  drawer.classList.toggle('hidden', !willOpen);
  if (btn) btn.textContent = willOpen ? '收合缺漏明細' : '展開缺漏明細';
  if (willOpen) {
    loadDataHealthReport();
  }
}

function renderDataHealthPanel(h) {
  if (!h) return;
  const dot = document.getElementById('health-light-dot');
  const lbl = document.getElementById('health-light-label');
  const seasonMeta = document.getElementById('health-season-meta');
  const recText = document.getElementById('health-rec-text');
  const dimsGrid = document.getElementById('health-dimensions-grid');
  const cpLine = document.getElementById('health-checkpoint-line');
  const missCount = document.getElementById('health-missing-count');
  const missBody = document.getElementById('health-missing-tbody');

  const light = h.traffic_light || 'yellow';
  if (dot) dot.className = `health-light-dot is-${light}`;
  if (lbl) {
    lbl.textContent =
      light === 'green'
        ? '綠燈 · 資料完整最新'
        : light === 'red'
        ? '紅燈 · 建議立即同步'
        : '黃燈 · 建議補齊缺漏';
  }
  if (seasonMeta) {
    seasonMeta.textContent = `${h.filing_season_label || ''} · 可掃描 ${h.complete_for_scan_count ?? 0}/${h.total_companies ?? 0} 檔`;
  }
  if (recText) recText.textContent = h.recommendation || '';

  if (dimsGrid && Array.isArray(h.dimensions)) {
    dimsGrid.innerHTML = h.dimensions
      .map((d) => {
        const pct = Number(d.coverage_pct || 0);
        const st = d.status || 'yellow';
        return `
          <div class="health-dim-card is-${st}" title="${escapeHtml(d.note || '')}">
            <div class="health-dim-top">
              <span class="health-dim-name">${escapeHtml(d.label || d.key)}</span>
              <span class="health-dim-pct">${pct.toFixed(1)}%</span>
            </div>
            <div class="health-dim-bar"><span style="width:${Math.min(100, pct)}%"></span></div>
            <div class="health-dim-sub">${d.ready_count}/${d.target_count} · ${escapeHtml(d.latest_period || '—')}</div>
          </div>
        `;
      })
      .join('');
  }

  if (cpLine) {
    const parts = [];
    const cps = Array.isArray(h.last_checkpoints) ? h.last_checkpoints : [];
    const fullCp = cps.find((c) => c.run_key === 'full_market_sync');
    const bgCp = cps.find((c) => c.run_key === 'bg_price_filler');
    if (fullCp) {
      parts.push(
        `上次完整同步：${fullCp.phase_label || fullCp.phase || '—'}（${fullCp.status}${fullCp.last_stock_id ? ` · 停於 ${fullCp.last_stock_id} ${fullCp.last_stock_name || ''}` : ''} · ${fullCp.updated_at || ''}）`
      );
    } else {
      parts.push('上次完整同步：尚無紀錄');
    }
    if (bgCp) {
      parts.push(`背景預補：${bgCp.status}${bgCp.last_stock_id ? ` · 至 ${bgCp.last_stock_id}` : ''}（${bgCp.updated_at || ''}）`);
    }
    cpLine.textContent = parts.join(' ｜ ');
  }

  if (missCount) {
    const totalMiss = Number(h.missing_total || 0);
    const shown = Array.isArray(h.missing_items) ? h.missing_items.length : 0;
    missCount.textContent = totalMiss > shown ? `顯示前 ${shown} / ${totalMiss} 筆` : `共 ${totalMiss} 筆缺漏`;
  }

  if (missBody) {
    const items = Array.isArray(h.missing_items) ? h.missing_items : [];
    if (!items.length) {
      missBody.innerHTML = '<tr><td colspan="6" class="empty-cell">此篩選條件下無缺漏項目</td></tr>';
      return;
    }
    const dimLabelMap = {
      quotes: '行情',
      monthly_revenue: '月營收',
      mops_financials: '季報/CFO',
      annual_prices: '年度股價',
      shareholding: '集保籌碼',
    };
    missBody.innerHTML = items
      .map((item) => {
        const sid = escapeHtml(item.stock_id);
        const rc = String(item.reason_code || 'partial_data');
        const tagCls =
          rc === 'transient_timeout' || rc === 'rate_limited' || rc === 'http_error' || rc === 'network_error'
            ? 'is-retry'
            : rc === 'overdue_quarter'
            ? 'is-warn'
            : rc === 'new_listing' || rc === 'no_source_history'
            ? 'is-muted'
            : '';
        return `
          <tr>
            <td class="scan-id-col">${sid}</td>
            <td class="health-name-cell">${escapeHtml(item.company_name || '—')}</td>
            <td>${escapeHtml(dimLabelMap[item.dimension] || item.dimension)}</td>
            <td><span class="health-reason-tag ${tagCls}">${escapeHtml(item.reason_label || rc)}</span></td>
            <td class="health-detail-cell">${escapeHtml(item.detail || '')}${item.retry_count > 0 ? ` (重試 ${item.retry_count})` : ''}</td>
            <td><button type="button" class="btn-ghost btn-compact" onclick="syncSingleStockFromHealth('${sid}')">補齊</button></td>
          </tr>
        `;
      })
      .join('');
  }
}

async function loadDataHealthReport() {
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    const recText = document.getElementById('health-rec-text');
    const lbl = document.getElementById('health-light-label');
    if (lbl) lbl.textContent = '唯讀發布快照';
    if (recText) recText.textContent = '唯讀發布模式無法執行即時檢驗。';
    return null;
  }
  const dim = document.getElementById('health-missing-dim')?.value || 'all';
  const search = document.getElementById('health-missing-search')?.value?.trim() || '';
  const qs = new URLSearchParams({ dimension: dim, limit: '200' });
  if (search) qs.set('search', search);
  try {
    const resp = await fetch(`${API}/data/health?${qs.toString()}`);
    const json = await safeJsonFromResponse(resp);
    if (resp.ok && json && json.data) {
      renderDataHealthPanel(json.data);
      return json.data;
    }
  } catch (err) {
    const recText = document.getElementById('health-rec-text');
    if (recText) recText.textContent = `檢驗讀取失敗：${err.message}`;
  }
  return null;
}

async function syncSingleStockFromHealth(stockId) {
  if (!stockId) return;
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    showAlert('唯讀發布模式無法執行單股補齊', 'warning');
    return;
  }
  showAlert(`正在補齊 ${stockId} 完整資料...`, 'info');
  try {
    const resp = await fetch(`${API}/stock/sync/${encodeURIComponent(stockId)}`, { method: 'POST' });
    const json = await safeJsonFromResponse(resp);
    if (!resp.ok || !json || json.error) {
      throw new Error((json && json.error) || `HTTP ${resp.status}`);
    }
    showAlert(`${stockId} 補齊完成，正在更新檢驗報告...`, 'success');
    await Promise.all([loadDataHealthReport(), checkDbStatus()]);
  } catch (e) {
    showAlert(`單股補齊失敗：${e.message}`, 'error');
  }
}

function openMasterSyncModal() {
  const modal = document.getElementById('mops-batch-modal');
  if (modal) modal.classList.remove('hidden');
  loadSchedulerStatus();
  if (!(typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode)) {
    pollMasterSyncStatus();
    loadDataHealthReport();
  }
}

function closeMasterSyncModal() {
  const modal = document.getElementById('mops-batch-modal');
  if (modal) modal.classList.add('hidden');
}

async function startMasterMarketSync() {
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    showAlert('唯讀發布模式無法啟動後端同步', 'warning');
    return;
  }
  const btnStart = document.getElementById('btn-start-mops-batch');
  const btnStop = document.getElementById('btn-stop-mops-batch');
  if (btnStart) btnStart.disabled = true;
  if (btnStop) btnStop.disabled = false;

  const autoScan = Boolean(document.getElementById('chk-sync-auto-scan')?.checked);
  const includePb = Boolean(document.getElementById('scan-include-pb')?.checked);

  try {
    const resp = await fetch(`${API}/market/sync/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sync_twse_first: true,
        auto_scan_after_sync: autoScan,
        include_pb: includePb,
      }),
    });
    const json = await resp.json();
    if (!resp.ok || json.error) {
      if (resp.status === 409) {
        showAlert(json.error || '目前無法啟動完整同步，請稍候再試', 'warning');
        if (btnStart) btnStart.disabled = false;
        if (btnStop) btnStop.disabled = true;
        return;
      }
      throw new Error(json.error || '啟動市場更新失敗');
    }
    _keepWorkflowDoneBanner = true;
    showAlert(
      autoScan ? '已啟動全市場資料同步（完成後自動重算市場掃描）' : '已啟動全市場資料同步',
      'success'
    );
    await syncWorkflowStatusOnce({ allowRenderExistingScan: false });
    startSharedWorkflowPoller();
  } catch (e) {
    showAlert(`啟動失敗：${e.message}`, 'error');
    if (btnStart) btnStart.disabled = false;
    if (btnStop) btnStop.disabled = true;
  }
}

async function stopMasterMarketSync() {
  const btnStop = document.getElementById('btn-stop-mops-batch');
  const sharedStop = document.getElementById('btn-shared-stop-sync');
  if (btnStop) btnStop.disabled = true;
  if (sharedStop) sharedStop.disabled = true;
  try {
    const resp = await fetch(`${API}/market/sync/stop`, { method: 'POST' });
    const json = await resp.json();
    showAlert(json.message || '已發送中斷指令（已更新資料會保留）', 'info');
  } catch (e) {
    showAlert(`停止失敗：${e.message}`, 'error');
  }
}

async function pollMasterSyncStatus() {
  try {
    const wf = await syncWorkflowStatusOnce({ allowRenderExistingScan: false });
    if (wf && ((wf.sync && wf.sync.is_running) || (wf.scan && wf.scan.is_scanning))) {
      startSharedWorkflowPoller();
    }
  } catch (e) {
    console.warn('輪詢市場同步狀態失敗', e);
  }
}

// 選中標的一鍵即時同步 MOPS 財報與即時行情
async function syncActiveStockData() {
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    showAlert('唯讀發布模式無法即時同步財報', 'warning');
    return;
  }
  const sid = document.getElementById('input-stock-id').value.trim();
  if (!sid) {
    showAlert('請先輸入或選擇欲同步之股票代號', 'warning');
    return;
  }

  const btn = document.getElementById('btn-single-stock-sync');
  const icon = document.getElementById('single-sync-btn-icon');
  const text = document.getElementById('single-sync-btn-text');

  if (btn) btn.disabled = true;
  if (icon) icon.innerHTML = '<span class="spinner"></span>';
  if (text) text.textContent = '同步中...';

  showAlert(`正在同步 ${sid} 財報與即時行情...`, 'info');

  try {
    const resp = await fetch(`${API}/stock/sync/${encodeURIComponent(sid)}`, { method: 'POST' });
    const json = await resp.json();
    if (!resp.ok || json.error) {
      throw new Error(json.error || '同步失敗');
    }

    const data = json.data || {};
    if (data.valuation) {
      renderResult(data.valuation);
      renderTrendCharts(data.valuation);
    } else {
      await runAutoValuation();
    }

    await checkDbStatus();
    showAlert(`${sid} 資料已更新`, 'success');
  } catch (e) {
    showAlert(`同步失敗：${e.message}`, 'error');
    runAutoValuation();
  } finally {
    if (btn) btn.disabled = false;
    if (icon) icon.textContent = '';
    if (text) text.textContent = '同步財報';
  }
}
