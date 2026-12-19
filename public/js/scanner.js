/* ─── 市場掃描真實進度、快取載入、篩選排序與 CSV 匯出 ─── */
let scanSortBy = 'best_risk_reward';
let scanSortDir = 'desc';
let scanSearchTimer = null;

function getScanQueryParams(extra = {}) {
  const rr = document.getElementById('scan-filter-rr')?.value ?? '1.5';
  const ind = document.getElementById('scan-filter-industry')?.value ?? '';
  const tier = document.getElementById('scan-filter-tier')?.value ?? '';
  const mode = document.getElementById('scan-filter-mode')?.value ?? 'ALL';
  const growth = document.getElementById('scan-filter-growth')?.value ?? '';
  const search = document.getElementById('scan-filter-search')?.value?.trim() ?? '';
  const includePb = document.getElementById('scan-include-pb')?.checked ? '1' : '0';

  const params = new URLSearchParams();
  params.set('rr_threshold', rr);
  if (ind) params.set('industry', ind);
  if (tier) params.set('tier', tier);
  if (mode && mode !== 'ALL') params.set('mode', mode);
  if (growth !== '') params.set('min_growth', growth);
  if (search) params.set('search', search);
  if (includePb === '1' || mode === 'PB') params.set('include_pb', '1');
  params.set('sort_by', scanSortBy);
  params.set('sort_dir', scanSortDir);
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null) params.set(k, String(v));
  }
  return params;
}

function applyScanFiltersDebounced() {
  if (scanSearchTimer) clearTimeout(scanSearchTimer);
  scanSearchTimer = setTimeout(() => { applyScanFilters(); }, 220);
}

function onScanModeChange() {
  const mode = document.getElementById('scan-filter-mode')?.value;
  const pbCheck = document.getElementById('scan-include-pb');
  if (mode === 'PB' && pbCheck && !pbCheck.checked) {
    pbCheck.checked = true;
    runScan('full', false);
    return;
  }
  applyScanFilters();
}

function onIncludePbToggle() {
  runScan('full', false);
}

function toggleScanSort(field) {
  if (scanSortBy === field) {
    scanSortDir = scanSortDir === 'desc' ? 'asc' : 'desc';
  } else {
    scanSortBy = field;
    scanSortDir = field === 'stock_id' || field === 'tier' ? 'asc' : 'desc';
  }
  applyScanFilters();
}

async function buildReadOnlyScanPayload() {
  const includePb = Boolean(document.getElementById('scan-include-pb')?.checked)
    || document.getElementById('scan-filter-mode')?.value === 'PB';
  const rel = includePb ? 'scan_all.json' : 'scan_pe.json';
  const allRows = await fetchPublishedJson(rel);
  const filtered = filterAndSortPublishedRows(allRows, getScanQueryParams());
  const m = publishedManifest || {};
  return {
    benchmark_date: m.benchmark_date_iso || '',
    cache_hit: true,
    read_only_published: true,
    total_scanned: includePb ? Number(m.total_scanned || allRows.length) : Number(m.pe_count || allRows.length),
    skipped_count: Number(m.skipped_count || 0),
    missing_count: Number(m.missing_count || 0),
    completed_at: m.computed_at || '',
    results: filtered,
  };
}

async function loadCachedScanIfAvailable() {
  const resultCard = document.getElementById('scan-result-card');
  if (resultCard && !resultCard.classList.contains('hidden')) return;
  try {
    if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
      const payload = await buildReadOnlyScanPayload();
      renderScanResultsPanel(payload);
      return;
    }
    const qs = getScanQueryParams().toString();
    const resp = await fetch(`${API}/scan/status?${qs}`);
    const json = await resp.json();
    if (resp.ok && json.data && !json.data.is_scanning && !json.data.aborted && (json.data.completed_at || json.data.results?.length > 0)) {
      renderScanResultsPanel(json.data);
    }
    if (resp.ok && json.data) {
      const btnStart = document.getElementById('btn-scan-start');
      const btnText = document.getElementById('scan-btn-text');
      if (btnStart && btnText && !json.data.is_scanning) {
        if (json.data.mops_sync_running) {
          btnStart.disabled = true;
          btnText.textContent = '完整同步中（已暫鎖）';
        } else {
          btnStart.disabled = false;
        }
      }
    }
  } catch (err) {
    console.warn('載入快取掃描結果略過', err);
  }
}

async function applyScanFilters() {
  try {
    if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
      const payload = await buildReadOnlyScanPayload();
      renderScanResultsPanel(payload);
      return;
    }
    const qs = getScanQueryParams().toString();
    const resp = await fetch(`${API}/scan/status?${qs}`);
    const json = await resp.json();
    if (resp.ok && json.data) {
      if (json.data.aborted) {
        renderScanAbortBanner(json.data);
        return;
      }
      if (!json.data.completed_at && (!json.data.results || json.data.results.length === 0)) {
        await runScan('full', false);
        return;
      }
      renderScanResultsPanel(json.data);
    }
  } catch (err) {
    console.warn('套用掃描篩選失敗', err);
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
  const statusText = document.getElementById('scan-status-text');
  const countText = document.getElementById('scan-count-text');
  const barFill = document.getElementById('scan-bar-fill');
  const resultCard = document.getElementById('scan-result-card');
  const code = data?.error_code ? `[${data.error_code}] ` : '';
  const reason = data?.abort_reason || data?.error || '批次中止並回滾';
  if (progressCard) progressCard.classList.remove('hidden');
  if (barFill) {
    barFill.style.width = '100%';
    barFill.style.background = '#ef4444';
  }
  if (countText) {
    const miss = Number(data?.missing_count || 0);
    const tot = Number(data?.total_scanned || data?.total || 0);
    countText.textContent = tot > 0 ? `缺漏 ${miss}/${tot}` : '中止';
  }
  if (statusText) statusText.textContent = `${code}${reason}`;
  if (resultCard && !resultCard.classList.contains('hidden')) {
    const badgeEl = document.getElementById('scan-cache-badge');
    if (badgeEl && !badgeEl.textContent.includes('已保留')) {
      badgeEl.textContent = `${badgeEl.textContent} · 保留前一版`.trim();
    }
  }
}

function renderScanResultsPanel(data) {
  const resultCard = document.getElementById('scan-result-card');
  const titleEl = document.getElementById('scan-result-title');
  const badgeEl = document.getElementById('scan-cache-badge');
  const tbody = document.getElementById('scan-table-body');
  const results = data.results || [];
  const rr = document.getElementById('scan-filter-rr')?.value ?? '1.5';

  if (titleEl) {
    titleEl.textContent = `${results.length} / ${data.total_scanned || results.length} 檔（盈虧比 ≥ ${rr}x）`;
  }
  if (badgeEl) {
    const parts = [];
    if (data.benchmark_date) parts.push(`基準日 ${data.benchmark_date}`);
    if (data.read_only_published) {
      parts.push('唯讀發布');
    } else if (data.cache_stale) {
      parts.push('資料已更新 · 建議重新掃描');
    } else {
      parts.push(data.cache_hit ? '快取' : '即時');
    }
    if (typeof data.missing_count === 'number' && data.missing_count > 0) {
      parts.push(`缺漏 ${data.missing_count}`);
    }
    if (typeof data.skipped_count === 'number' && data.skipped_count > 0) {
      parts.push(`跳過 ${data.skipped_count}`);
    }
    badgeEl.textContent = parts.join(' · ');
  }

  if (!results.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="empty-cell">無符合條件標的</td></tr>';
  } else {
    tbody.innerHTML = results.map(r => {
      const sid = escapeHtml(r.股票代號 || r.stock_id);
      const name = escapeHtml(r.公司名稱 || r.company_name || '—');
      const ind = escapeHtml(r.產業別 || r.industry || '—');
      const vMode = r.valuation_mode || r['估值模式'] || 'PE';
      const price = r.目前股價 || r.price_current || 0;
      const cy = r.今年預估EPS ?? r.eps_this_year ?? 0;
      const ny = r.明年預估EPS ?? r.eps_next_year ?? 0;
      const revYoy = r['營收成長率(%)'] ?? r.revenue_growth_rate ?? 0;
      const netMargin = r['平均淨利率(%)'] ?? r.avg_net_margin ?? 0;
      const rrVal = r.盈虧比 ?? r.best_risk_reward ?? 0;
      const clsLabel = escapeHtml(r.分類 || r.classification?.label || '—');
      const clsTier = Number(r.分類等級 || r.classification?.tier || 0) || 0;
      const warnCount = Number(r.warnings_count || 0) || 0;
      const warnTitles = Array.isArray(r.quality_warnings)
        ? r.quality_warnings.map((w) => w.title || w.code).filter(Boolean).join('；')
        : '';
      const modeBadge = vMode === 'PB'
        ? '<span style="margin-left:5px;font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(249,115,22,0.16);color:#fb923c;border:1px solid rgba(249,115,22,0.35);">PB</span>'
        : '';
      const warnNote = warnCount > 0
        ? `<span class="scan-warn-note" title="${escapeHtml(warnTitles || '存在財務或估值警示')}">⚠ ${warnCount}</span>`
        : '';

      return `
        <tr onclick="selectStockFromScan('${sid}')" style="cursor:pointer;">
          <td class="label-col" style="color:var(--orange-lite);font-weight:700;">${sid}</td>
          <td style="color:var(--text);font-weight:600;">${name}${modeBadge}${warnNote}</td>
          <td style="color:var(--text-soft);font-size:12px;">${ind}</td>
          <td class="pos">$${Number(price).toFixed(1)}</td>
          <td>${vMode === 'PB' ? '—' : Number(cy).toFixed(2)}</td>
          <td>${vMode === 'PB' ? '—' : Number(ny).toFixed(2)}</td>
          <td>${Number(revYoy).toFixed(1)}%</td>
          <td>${Number(netMargin).toFixed(1)}%</td>
          <td class="pos" style="font-weight:800;font-size:14.5px;">${Number(rrVal).toFixed(2)}</td>
          <td><span class="badge tier-${clsTier}">${clsLabel}</span></td>
        </tr>
      `;
    }).join('');
  }
  resultCard.classList.remove('hidden');
}

async function runScan(mode, force = false) {
  const btnStart = document.getElementById('btn-scan-start');
  const btnText = document.getElementById('scan-btn-text');
  const btnIcon = document.getElementById('scan-btn-icon');
  const progressCard = document.getElementById('scan-progress-card');
  const resultCard = document.getElementById('scan-result-card');
  const barFill = document.getElementById('scan-bar-fill');
  const countText = document.getElementById('scan-count-text');
  const statusText = document.getElementById('scan-status-text');

  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    if (force) {
      showAlert('唯讀發布模式無法強制重算，目前顯示最新每日發布結果', 'warning');
      return;
    }
    try {
      const payload = await buildReadOnlyScanPayload();
      renderScanResultsPanel(payload);
    } catch (e) {
      showAlert(`載入發布結果失敗：${e.message}`, 'error');
    }
    return;
  }

  btnStart.disabled = true;
  btnText.textContent = force ? '重算中...' : '掃描中...';
  btnIcon.innerHTML = '<span class="spinner"></span>';

  progressCard.classList.remove('hidden');
  barFill.style.background = '';
  barFill.style.width = '0%';
  countText.textContent = '0%';
  statusText.textContent = '準備中';
  if (force) resultCard.classList.add('hidden');
  setScanStep(1);

  if (!allCompanies || allCompanies.length === 0) {
    await loadCompaniesData();
  }
  const totalStocks = allCompanies.length || 0;

  if (scanProgressTimer) clearInterval(scanProgressTimer);

  const resetScanButton = (totFallback) => {
    btnStart.disabled = false;
    const peCount = allCompanies.filter(c => c.valuation_mode !== 'PB').length;
    const pbChecked = document.getElementById('scan-include-pb')?.checked;
    const labelCount = pbChecked ? allCompanies.length : (peCount || totFallback || 0);
    btnText.textContent = labelCount > 0 ? `重新掃描 (${labelCount} 檔)` : '重新掃描';
    btnIcon.textContent = '';
  };

  const abortScanUi = (data) => {
    if (scanProgressTimer) {
      clearInterval(scanProgressTimer);
      scanProgressTimer = null;
    }
    renderScanAbortBanner(data);
    const code = data?.error_code ? `[${data.error_code}] ` : '';
    showAlert(`掃描中止並回滾：${code}${data?.abort_reason || data?.error || '異常中止'}`, 'error');
    resetScanButton(totalStocks);
  };

  const finishScanUi = (data) => {
    if (scanProgressTimer) {
      clearInterval(scanProgressTimer);
      scanProgressTimer = null;
    }
    const tot = data.total_scanned || data.total || totalStocks;
    barFill.style.background = '';
    barFill.style.width = '100%';
    countText.textContent = `${tot} / ${tot} (100%)`;
    statusText.textContent = data.benchmark_date ? `基準日 ${data.benchmark_date}` : `完成 (${tot} 檔)`;
    setScanStep(4, true);

    renderScanResultsPanel(data);
    const results = data.results || [];
    const hitNote = data.cache_hit ? '（快取）' : '';
    showAlert(`掃描完成${hitNote}：${tot} 檔，符合 ${results.length} 檔`, 'success');
    resetScanButton(tot);
  };

  try {
    const qs = getScanQueryParams(force ? { force: '1' } : {}).toString();
    const startResp = await fetch(`${API}/scan/start?${qs}`, { method: 'POST' });
    const startJson = await startResp.json();

    if (!startResp.ok || startJson.error) {
      if (startResp.status === 409) {
        progressCard.classList.add('hidden');
        showAlert(startJson.error || '完整同步執行中，請稍候再掃描', 'warning');
        btnStart.disabled = false;
        btnText.textContent = '開始掃描';
        btnIcon.textContent = '';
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
          const pct = typeof data.percent === 'number' ? data.percent : (tot > 0 ? (cur / tot) * 100 : 0);

          barFill.style.width = `${Math.min(100, pct)}%`;
          countText.textContent = `${cur} / ${tot} (${Math.round(pct)}%)`;
          if (data.status_text) statusText.textContent = data.status_text;

          setScanStep(data.step || (pct < 25 ? 1 : (pct < 75 ? 2 : (pct < 95 ? 3 : 4))));

          if (!data.is_scanning && (pct >= 100 || data.completed_at || data.results?.length > 0)) {
            finishScanUi(data);
          }
        }
      } catch (pollErr) {
        console.warn('輪詢掃描狀態中...', pollErr);
      }
    }, 350);

  } catch (e) {
    if (scanProgressTimer) {
      clearInterval(scanProgressTimer);
      scanProgressTimer = null;
    }
    showAlert(`掃描失敗：${e.message}`, 'error');
    btnStart.disabled = false;
    btnText.textContent = '開始掃描';
    btnIcon.textContent = '';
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

function setScanStep(stepNum, allDone = false) {
  for (let i = 1; i <= 4; i++) {
    const item = document.getElementById(`step-scan-${i}`);
    if (allDone || i < stepNum) {
      item.className = 'scan-step-item done';
    } else if (i === stepNum) {
      item.className = 'scan-step-item active';
    } else {
      item.className = 'scan-step-item';
    }
  }
}

let _syncPollInterval = null;

async function loadSchedulerStatus() {
  const chk = document.getElementById('chk-scheduler-enabled');
  const line = document.getElementById('scheduler-status-line');
  const btnRunNow = document.getElementById('btn-scheduler-run-now');
  const btnStartBatch = document.getElementById('btn-start-mops-batch');
  if (typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode) {
    if (chk) { chk.checked = false; chk.disabled = true; }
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
    const json = await resp.json();
    if (!resp.ok || !json.data) return null;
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
    const formattedDate = qDate && String(qDate).length === 8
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
    const [resp, sched] = await Promise.all([
      fetch(`${API}/db/status`),
      loadSchedulerStatus(),
    ]);
    const json = await resp.json();
    if (resp.ok && json.data) {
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
              const checkResp = await fetch(`${API}/db/status`);
              const checkJson = await checkResp.json();
              if (checkResp.ok && checkJson.data && !checkJson.data.is_syncing) {
                clearInterval(_syncPollInterval);
                _syncPollInterval = null;
                await checkDbStatus();
                await loadCompaniesData();
                showAlert('市場資料同步完成', 'success');
              }
            }, 3000);
          }
        } else {
          const qd = d.last_quote_date && String(d.last_quote_date).length === 8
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

/* ─── 市場資料同步、排程控制與單股即時更新 ─── */
let _masterSyncPollInterval = null;

function openMasterSyncModal() {
  const modal = document.getElementById('mops-batch-modal');
  if (modal) modal.classList.remove('hidden');
  if (typeof updateApiConnectionPanelUi === 'function') updateApiConnectionPanelUi();
  loadSchedulerStatus();
  if (!(typeof isReadOnlyPublishedMode !== 'undefined' && isReadOnlyPublishedMode)) {
    pollMasterSyncStatus();
  }
}

function closeMasterSyncModal() {
  const modal = document.getElementById('mops-batch-modal');
  if (modal) modal.classList.add('hidden');
  if (_masterSyncPollInterval) {
    clearInterval(_masterSyncPollInterval);
    _masterSyncPollInterval = null;
  }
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
      })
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
    showAlert(autoScan ? '已啟動完整同步（完成後自動重算市場掃描）' : '已啟動完整同步＋補齊財報', 'success');
    if (!_masterSyncPollInterval) {
      _masterSyncPollInterval = setInterval(pollMasterSyncStatus, 1000);
    }
  } catch (e) {
    showAlert(`啟動失敗：${e.message}`, 'error');
    if (btnStart) btnStart.disabled = false;
    if (btnStop) btnStop.disabled = true;
  }
}

async function stopMasterMarketSync() {
  const btnStop = document.getElementById('btn-stop-mops-batch');
  if (btnStop) btnStop.disabled = true;
  try {
    const resp = await fetch(`${API}/market/sync/stop`, { method: 'POST' });
    const json = await resp.json();
    showAlert(json.message || '已發送中斷指令', 'info');
  } catch (e) {
    showAlert(`停止失敗：${e.message}`, 'error');
  }
}

async function pollMasterSyncStatus() {
  try {
    const resp = await fetch(`${API}/market/sync/status`);
    const json = await resp.json();
    if (resp.ok && json.data) {
      const d = json.data;
      const statusText = document.getElementById('mops-status-text');
      const percentText = document.getElementById('mops-percent-text');
      const barFill = document.getElementById('mops-bar-fill');
      const curStock = document.getElementById('mops-cur-stock');
      const doneCount = document.getElementById('mops-done-count');
      const successCount = document.getElementById('mops-success-count');
      const speedVal = document.getElementById('mops-speed-val');
      const etaVal = document.getElementById('mops-eta-val');
      const logConsole = document.getElementById('mops-log-console');
      const btnStart = document.getElementById('btn-start-mops-batch');
      const btnStop = document.getElementById('btn-stop-mops-batch');

      if (statusText) statusText.textContent = d.status_text || '準備就緒';
      const pct = d.percent || 0;
      if (percentText) percentText.textContent = `${pct.toFixed(1)}%`;
      if (barFill) barFill.style.width = `${pct}%`;
      if (curStock) curStock.textContent = d.current_stock ? `${d.current_stock} ${d.current_name || ''}` : '—';
      if (doneCount) doneCount.textContent = `${d.current_index || 0} / ${d.total_stocks || 0}`;
      if (successCount) successCount.textContent = `${d.success_count || 0}`;
      if (speedVal) speedVal.textContent = `${d.speed_sps || 0} 檔/秒`;

      if (etaVal) {
        if (d.is_running && d.eta_seconds > 0) {
          const mins = Math.floor(d.eta_seconds / 60);
          const secs = Math.floor(d.eta_seconds % 60);
          etaVal.textContent = `${mins}分${secs < 10 ? '0' : ''}${secs}秒`;
        } else {
          etaVal.textContent = d.is_running ? '估算中...' : '已完成';
        }
      }

      if (logConsole && d.recent_logs && d.recent_logs.length) {
        logConsole.innerHTML = d.recent_logs.map(l => `<div>${escapeHtml(l)}</div>`).join('');
        logConsole.scrollTop = logConsole.scrollHeight;
      }

      if (d.is_running) {
        if (btnStart) {
          btnStart.disabled = true;
          btnStart.textContent = d.auto_scan_status === 'running' ? '自動掃描中...' : '同步中...';
        }
        if (btnStop) btnStop.disabled = d.auto_scan_status === 'running';
        if (!_masterSyncPollInterval) {
          _masterSyncPollInterval = setInterval(pollMasterSyncStatus, 1000);
        }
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
      const btnScan = document.getElementById('btn-scan-start');
      const scanText = document.getElementById('scan-btn-text');
      if (btnScan && scanText) {
        if (d.is_running && d.auto_scan_status !== 'running') {
          btnScan.disabled = true;
          scanText.textContent = '完整同步中（已暫鎖）';
        } else if (!d.is_running && !d.scanner_running && scanText.textContent === '完整同步中（已暫鎖）') {
          btnScan.disabled = false;
          scanText.textContent = '開始掃描';
        }
      }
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
    showAlert(`${sid} 數據已更新`, 'success');
  } catch (e) {
    showAlert(`同步失敗：${e.message}`, 'error');
    runAutoValuation();
  } finally {
    if (btn) btn.disabled = false;
    if (icon) icon.textContent = '';
    if (text) text.textContent = '同步財報';
  }
}

