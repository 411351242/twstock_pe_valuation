const API_STORAGE_KEY = 'twstock_api_base';

function normalizeApiBase(rawUrl) {
  const s = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) return '';
  return s.endsWith('/api') ? s : `${s}/api`;
}

(function initApiQueryOverride() {
  try {
    const params = new URLSearchParams(window.location.search);
    const apiParam = params.get('api');
    if (apiParam) {
      const normalized = normalizeApiBase(apiParam);
      if (normalized) {
        localStorage.setItem(API_STORAGE_KEY, normalized);
      }
    }
  } catch {
    // ignore storage/URL errors
  }
})();

function getStoredApiBase() {
  try {
    return normalizeApiBase(localStorage.getItem(API_STORAGE_KEY) || '');
  } catch {
    return '';
  }
}

function resolveDefaultApiBase() {
  const stored = getStoredApiBase();
  if (stored) return stored;
  if (window.location.protocol.startsWith('http') && window.location.host) {
    return `${window.location.origin}/api`;
  }
  return 'http://127.0.0.1:3000/api';
}

let API = resolveDefaultApiBase();
let isBackendConnected = true;
let isReadOnlyPublishedMode = false;
let publishedManifest = null;

function isValidPublishedManifest(m) {
  if (!m || typeof m !== 'object') return false;
  const sv = Number(m.schema_version);
  if (sv !== 2 && sv !== 3) return false;
  if (m.market !== 'TWSE') return false;
  if (m.source !== 'strict_full_market_publish') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(m.benchmark_date_iso || ''))) return false;
  const missCount = Number(m.missing_count ?? 999);
  const missRatio = Number(m.missing_ratio ?? 1);
  if (!Number.isFinite(missCount) || !Number.isFinite(missRatio)) return false;
  if (missCount > 50 || missRatio > 0.05) return false;
  return true;
}

async function fetchPublishedJson(relPath) {
  const resp = await fetch(`./public/published/${relPath}`, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return await resp.json();
}

async function detectReadOnlyPublishedBundle() {
  try {
    const resp = await fetch('./public/published/manifest.json', { cache: 'no-store' });
    if (!resp.ok) return false;
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) return false;
    const manifest = await resp.json();
    if (!isValidPublishedManifest(manifest)) return false;
    publishedManifest = manifest;
    isReadOnlyPublishedMode = true;
    return true;
  } catch {
    return false;
  }
}

async function detectApiConnectionMode() {
  API = resolveDefaultApiBase();
  isReadOnlyPublishedMode = false;
  publishedManifest = null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(`${API}/health`, { signal: controller.signal });
    clearTimeout(timer);
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (!resp.ok || !ct.includes('application/json')) {
      throw new Error('Backend unavailable');
    }
    const json = await resp.json();
    if (!json || !json.success) {
      throw new Error('Invalid health payload');
    }
    isBackendConnected = true;
    return true;
  } catch {
    isBackendConnected = false;
    await detectReadOnlyPublishedBundle();
    return false;
  }
}

function updateApiConnectionPanelUi() {
  const input = document.getElementById('input-api-base-url');
  const line = document.getElementById('api-conn-status-line');
  const stored = getStoredApiBase();
  if (input && !input.matches(':focus')) {
    input.value = stored ? stored.replace(/\/api$/, '') : '';
  }
  if (line) {
    if (isReadOnlyPublishedMode && publishedManifest) {
      line.textContent = `唯讀發布模式 · 基準日 ${publishedManifest.benchmark_date_iso}`;
    } else if (!isBackendConnected) {
      line.textContent = stored
        ? `後端連線失敗：${stored.replace(/\/api$/, '')}`
        : '後端連線失敗';
    } else {
      line.textContent = stored
        ? `已連線：${stored.replace(/\/api$/, '')}`
        : '已連線至即時服務';
    }
  }
}

function filterAndSortPublishedRows(rows, params) {
  const rrThreshold = Number.isFinite(Number(params.get('rr_threshold')))
    ? Number(params.get('rr_threshold'))
    : 1.5;
  const indFilter = String(params.get('industry') || '').trim();
  const modeFilter = String(params.get('mode') || 'ALL').toUpperCase();
  const searchFilter = String(params.get('search') || '').trim().toLowerCase();
  const minGrowthRaw = params.get('min_growth');
  const minGrowth = minGrowthRaw !== null && minGrowthRaw !== '' && Number.isFinite(Number(minGrowthRaw))
    ? Number(minGrowthRaw)
    : null;
  const minYieldRaw = params.get('min_yield');
  const minYield = minYieldRaw !== null && minYieldRaw !== '' && Number.isFinite(Number(minYieldRaw))
    ? Number(minYieldRaw)
    : null;
  const stockIdsRaw = String(params.get('stock_ids') || '').trim();
  const stockIdList = stockIdsRaw
    ? stockIdsRaw.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
    : [];
  const stockIdSet = stockIdList.length > 0 ? new Set(stockIdList) : null;
  const allowedTiers = new Set(
    String(params.get('tier') || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .map(Number)
  );

  const filtered = (Array.isArray(rows) ? rows : []).filter((r) => {
    const rr = Number(r.best_risk_reward ?? r['最佳盈虧比'] ?? 0);
    if (rr < rrThreshold) return false;
    if (stockIdSet) {
      const sid = String(r.stock_id ?? r['股票代號'] ?? '').trim();
      if (!stockIdSet.has(sid)) return false;
    }
    if (modeFilter === 'PE' || modeFilter === 'PB') {
      const m = String(r.valuation_mode ?? r['估值模式'] ?? 'PE').toUpperCase();
      if (m !== modeFilter) return false;
    }
    if (indFilter && indFilter !== 'ALL') {
      const indCode = String(r.industry_code ?? '');
      const indName = String(r.industry ?? r['產業別'] ?? '');
      if (indCode !== indFilter && !indName.includes(indFilter)) return false;
    }
    if (allowedTiers.size > 0) {
      const t = Number(r.tier ?? r['分類等級'] ?? 0);
      if (!allowedTiers.has(t)) return false;
    }
    if (minGrowth !== null) {
      const g = Number(r.revenue_growth_rate ?? r['營收成長率(%)'] ?? -999);
      if (g < minGrowth) return false;
    }
    if (minYield !== null) {
      const rawYield = r.div_yield ?? r['殖利率(%)'];
      const pCur = Number(r.price_current ?? r['目前股價'] ?? 0);
      const cDiv = Number(r.cash_div ?? r['現金股利'] ?? 0);
      const dy = rawYield !== undefined && rawYield !== null && Number.isFinite(Number(rawYield))
        ? Number(rawYield)
        : pCur > 0 ? (cDiv / pCur) * 100 : 0;
      if (dy < minYield) return false;
    }
    if (searchFilter) {
      const sid = String(r.stock_id ?? r['股票代號'] ?? '').toLowerCase();
      const name = String(r.company_name ?? r['公司名稱'] ?? '').toLowerCase();
      const ind = String(r.industry ?? r['產業別'] ?? '').toLowerCase();
      if (!sid.includes(searchFilter) && !name.includes(searchFilter) && !ind.includes(searchFilter)) return false;
    }
    return true;
  });

  const sortBy = params.get('sort_by') || 'best_risk_reward';
  const sortDir = params.get('sort_dir') === 'asc' ? 1 : -1;
  const getNumericVal = (row) => {
    if (sortBy === 'div_yield' && row.div_yield === undefined && row['殖利率(%)'] === undefined) {
      const p = Number(row.price_current ?? row['目前股價'] ?? 0);
      const d = Number(row.cash_div ?? row['現金股利'] ?? 0);
      return p > 0 ? (d / p) * 100 : 0;
    }
    return Number(row[sortBy] ?? 0);
  };
  filtered.sort((a, b) => {
    if (sortBy === 'stock_id') {
      return String(a.stock_id ?? '').localeCompare(String(b.stock_id ?? '')) * sortDir;
    }
    const va = getNumericVal(a);
    const vb = getNumericVal(b);
    if (va !== vb) return (va - vb) * sortDir;
    return Number(b.best_risk_reward ?? 0) - Number(a.best_risk_reward ?? 0);
  });
  return filtered;
}

function escapePublishedCsvCell(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '';
  let s = String(val);
  const trimmedStart = s.trimStart();
  const isNumericString = /^-?\d+(\.\d+)?$/.test(trimmedStart);
  if (!isNumericString && trimmedStart.length > 0 && ['=', '+', '-', '@', '\t', '\r'].includes(trimmedStart[0])) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function formatPublishedScanCsv(rows) {
  const headers = [
    '股票代號', '公司名稱', '產業別', '估值模式', '目前股價', '現金股利', '殖利率(%)',
    '今年預估EPS', '明年預估EPS', '營收成長率(%)', '平均淨利率(%)',
    '保守股價下限', '保守股價上限', '不動股價下限', '不動股價上限',
    '保守盈虧比', '不動盈虧比', '最佳盈虧比', '分類', '分類等級',
  ];
  const lines = [headers.map(escapePublishedCsvCell).join(',')];
  for (const r of rows) {
    const p = Number(r.price_current ?? r['目前股價'] ?? 0);
    const d = Number(r.cash_div ?? r['現金股利'] ?? 0);
    const dy = r.div_yield ?? r['殖利率(%)'] ?? (p > 0 ? Math.round((d / p) * 10000) / 100 : 0);
    lines.push([
      r.stock_id ?? r['股票代號'], r.company_name ?? r['公司名稱'], r.industry ?? r['產業別'],
      r.valuation_mode ?? r['估值模式'] ?? 'PE', r.price_current ?? r['目前股價'], r.cash_div ?? r['現金股利'], dy,
      r.eps_this_year ?? r['今年預估EPS'], r.eps_next_year ?? r['明年預估EPS'],
      r.revenue_growth_rate ?? r['營收成長率(%)'], r.avg_net_margin ?? r['平均淨利率(%)'],
      r.price_lower_con ?? r['股價下限（保守）'], r.price_upper_con ?? r['股價上限（保守）'],
      r.price_lower_sta ?? r['股價下限（不動）'], r.price_upper_sta ?? r['股價上限（不動）'],
      r.risk_reward_con ?? r['盈虧比（保守）'], r.risk_reward_sta ?? r['盈虧比（不動）'],
      r.best_risk_reward ?? r['最佳盈虧比'], r['分類'] ?? r.classification?.label ?? '',
      r.tier ?? r['分類等級'] ?? '',
    ].map(escapePublishedCsvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

async function saveCustomApiBase() {
  const input = document.getElementById('input-api-base-url');
  const raw = String(input?.value || '').trim();
  const normalized = normalizeApiBase(raw);
  if (!normalized) {
    showAlert('請輸入有效的 http:// 或 https:// 後端網址', 'warning');
    return;
  }
  try {
    localStorage.setItem(API_STORAGE_KEY, normalized);
  } catch {
    // ignore
  }
  API = normalized;
  const connected = await detectApiConnectionMode();
  updateApiConnectionPanelUi();
  if (connected) {
    showAlert(`已連線：${normalized.replace(/\/api$/, '')}`, 'success');
  } else {
    showAlert('無法連上該後端位址，請確認服務已啟動', 'error');
  }
  await checkDbStatus();
  await loadCompaniesData();
  await loadWatchlist();
  if ((document.getElementById('input-stock-id')?.value || '').trim()) {
    await runAutoValuation();
  } else {
    syncEmptyStockViewStates();
  }
}

async function resetCustomApiBase() {
  try {
    localStorage.removeItem(API_STORAGE_KEY);
  } catch {
    // ignore
  }
  API = resolveDefaultApiBase();
  await detectApiConnectionMode();
  updateApiConnectionPanelUi();
  await checkDbStatus();
  await loadCompaniesData();
  await loadWatchlist();
  if ((document.getElementById('input-stock-id')?.value || '').trim()) {
    await runAutoValuation();
  } else {
    syncEmptyStockViewStates();
  }
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 全域應用狀態與圖表實體
let chartPERiver = null;
let chartMonthlyRev = null;
let chartEPSTrend = null;
let chartIndCompare = null;
let activeDistMetric = 'net_margin';
let scanProgressTimer = null;
let allCompanies = [];
let currentValuationData = null;
let watchlistItems = [];

let currentScale = '50w'; // 'month' | 'week' | '50w'

let chartStackedArea = null;
let chartDualAxis = null;
let chartGroupedDoughnut = null;
let chartSuperMajor = null;
let chartGroupedDelta = null;
let currentShareholdingData = null;

function switchTab(tab) {
  const navTabs = document.querySelectorAll('#main-nav-tabs .nav-tab');
  navTabs.forEach((b) => {
    if (b.dataset.tab === tab) b.classList.add('active');
    else b.classList.remove('active');
  });

  const tabSingle = document.getElementById('tab-single');
  const tabShareholding = document.getElementById('tab-shareholding');
  const tabScan = document.getElementById('tab-scan');
  const tabWatchlist = document.getElementById('tab-watchlist');

  if (tabSingle) tabSingle.classList.add('hidden');
  if (tabShareholding) tabShareholding.classList.add('hidden');
  if (tabScan) tabScan.classList.add('hidden');
  if (tabWatchlist) tabWatchlist.classList.add('hidden');

  if (tab === 'single') {
    if (tabSingle) tabSingle.classList.remove('hidden');
  } else if (tab === 'shareholding') {
    if (tabShareholding) tabShareholding.classList.remove('hidden');
    loadShareholdingData();
  } else if (tab === 'scan') {
    if (tabScan) tabScan.classList.remove('hidden');
    loadScanStatusIfAvailable();
  } else if (tab === 'watchlist') {
    if (tabWatchlist) tabWatchlist.classList.remove('hidden');
    loadWatchlist();
  }
}

/* ─── 載入公司資料、產業聯動與模糊搜尋 ─── */
async function loadCompaniesData() {
  try {
    let data = null;
    if (isReadOnlyPublishedMode) {
      data = await fetchPublishedJson('companies.json');
    } else {
      const resp = await fetch(`${API}/companies`);
      const json = await resp.json();
      if (!resp.ok || !json.data) throw new Error('無法取得公司清單');
      data = json.data;
    }
    allCompanies = Array.isArray(data) ? data : [];
    const peEligibleCount = allCompanies.filter((c) => c.valuation_mode !== 'PB').length;
    const countEl = document.getElementById('scan-header-count');
    if (countEl) countEl.textContent = `${peEligibleCount}`;
    const btnTxtEl = document.getElementById('scan-btn-text');
    if (btnTxtEl) {
      btnTxtEl.textContent = isReadOnlyPublishedMode
        ? `瀏覽發布結果 (${peEligibleCount} 檔)`
        : `開始市場掃描 (${peEligibleCount} 檔)`;
    }
    initIndustryDropdown();
  } catch (e) {
    console.error('載入上市公司清單失敗', e);
  }
}

function initIndustryDropdown() {
  const indSelect = document.getElementById('select-industry');
  const indMap = {};
  allCompanies.forEach((c) => {
    if (c.industry_name) {
      indMap[c.industry_name] = c.industry_code;
    }
  });

  const indNames = Object.keys(indMap).sort();
  if (indSelect) {
    indSelect.innerHTML =
      '<option value="">全部產業 (' +
      indNames.length +
      ' 類)</option>' +
      indNames.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
  }

  const scanIndSelect = document.getElementById('scan-filter-industry');
  if (scanIndSelect) {
    scanIndSelect.innerHTML =
      '<option value="">全部產業 (' +
      indNames.length +
      ' 類)</option>' +
      indNames.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
  }

  onIndustrySelect('');
}

function onIndustrySelect(indName) {
  const stockSelect = document.getElementById('select-stock-by-industry');
  if (!stockSelect) return;
  const filtered = indName ? allCompanies.filter((c) => c.industry_name === indName) : allCompanies;

  if (!filtered.length) {
    stockSelect.innerHTML = '<option value="">無可選標的</option>';
    return;
  }

  stockSelect.innerHTML =
    `<option value="">選擇標的 (${filtered.length} 檔)</option>` +
    filtered
      .map(
        (c) => {
          const sidEsc = escapeHtml(c.stock_id);
          const nameEsc = escapeHtml(c.company_name);
          const indEsc = escapeHtml(c.industry_name);
          return `<option value="${sidEsc}">${sidEsc} ${nameEsc} (${indEsc}${
            c.valuation_mode === 'PB' ? ' · PB模式' : ''
          })</option>`;
        }
      )
      .join('');
}

function onIndustryStockSelect(stockId) {
  if (!stockId) return;
  const input = document.getElementById('input-stock-id');
  if (input) input.value = stockId;
  hideAutocomplete();
  runAutoValuation();
}

function onStockInput(query) {
  const q = String(query || '').trim().toLowerCase();
  const box = document.getElementById('autocomplete-box');
  if (!box) return;

  if (!q) {
    box.classList.add('hidden');
    return;
  }

  const scored = [];
  allCompanies.forEach((c) => {
    const sid = String(c.stock_id || '').toLowerCase();
    const name = String(c.company_name || '').toLowerCase();
    const full = String(c.full_name || '').toLowerCase();

    let score = 0;
    if (sid === q || name === q) score = 100;
    else if (sid.startsWith(q)) score = 80;
    else if (name.startsWith(q)) score = 60;
    else if (sid.includes(q)) score = 40;
    else if (name.includes(q) || full.includes(q)) score = 20;

    if (score > 0) {
      scored.push({
        score,
        numId: parseInt(c.stock_id, 10) || 999999,
        company: c,
      });
    }
  });

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.numId - b.numId));
  const matches = scored.map((x) => x.company).slice(0, 25);

  if (!matches.length) {
    box.innerHTML = '<div class="autocomplete-item" style="color:var(--text-muted);padding:10px 14px;">無符合標的</div>';
    box.classList.remove('hidden');
    return;
  }

  box.innerHTML = matches
    .map(
      (c) => {
        const sidEsc = escapeHtml(c.stock_id);
        const nameEsc = escapeHtml(c.company_name);
        const indEsc = escapeHtml(c.industry_name);
        return `
    <div class="autocomplete-item" onclick="selectStockFromAutocomplete('${sidEsc}')">
      <div>
        <span class="stock-id-tag">${sidEsc}</span> &nbsp;
        <span style="color:var(--text);font-weight:600;">${nameEsc}</span>
      </div>
      <span class="stock-ind-tag">${indEsc}${c.valuation_mode === 'PB' ? ' · PB模式' : ''}</span>
    </div>
  `;
      }
    )
    .join('');

  box.classList.remove('hidden');
}

function selectStockFromAutocomplete(stockId) {
  const input = document.getElementById('input-stock-id');
  if (input) input.value = stockId;
  hideAutocomplete();
  runAutoValuation();
}

function hideAutocomplete() {
  const box = document.getElementById('autocomplete-box');
  if (box) box.classList.add('hidden');
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('#input-stock-id') && !e.target.closest('#autocomplete-box')) {
    hideAutocomplete();
  }
});

function setLoading(loading) {
  const btn = document.getElementById('btn-valuate');
  const txt = document.getElementById('btn-text');
  const spin = document.getElementById('btn-spinner');
  if (btn) btn.disabled = loading;
  if (txt && spin) {
    if (loading) {
      txt.textContent = '計算中...';
      spin.classList.remove('hidden');
    } else {
      txt.textContent = '估值';
      spin.classList.add('hidden');
    }
  }
}

// 同步單一標的 MOPS iXBRL 季報並重新觸發估值計算
async function syncMopsForActiveStock() {
  if (isReadOnlyPublishedMode) {
    showAlert('唯讀發布模式無法即時同步 MOPS 財報', 'warning');
    return;
  }
  const stockId = (document.getElementById('input-stock-id')?.value || '').trim();
  if (!stockId) {
    showAlert('請先輸入股票代號', 'warning');
    return;
  }
  showAlert(`正在同步 ${stockId} MOPS 四大財務報表...`, 'info');
  try {
    const resp = await fetch(`${API}/stock/sync/${encodeURIComponent(stockId)}`, { method: 'POST' });
    const json = await resp.json();
    if (!resp.ok || json.error) {
      throw new Error(json.error || 'MOPS 同步失敗');
    }
    const syncedCount = json.data?.mops_quarters_synced ?? json.data?.records_count ?? json.records_count ?? '';
    showAlert(`${stockId} 已同步 ${syncedCount} 季財報，重算估值中...`, 'success');
    await runAutoValuation();
  } catch (err) {
    showAlert(`MOPS 同步失敗：${err.message}`, 'error');
  }
}

function syncEmptyStockViewStates() {
  const sid = (document.getElementById('input-stock-id')?.value || '').trim();
  const hasStockResult = Boolean(sid) && Boolean(currentValuationData && currentValuationData.stock_id === sid);
  const singleEmpty = document.getElementById('single-empty-state');
  const resultArea = document.getElementById('result-area');
  if (singleEmpty) singleEmpty.classList.toggle('hidden', hasStockResult);
  if (resultArea) resultArea.classList.toggle('hidden', !hasStockResult);

  const hasShData = Boolean(sid) && Boolean(currentShareholdingData && String(currentShareholdingData.stock_id || '') === sid);
  const shEmpty = document.getElementById('sh-empty-state');
  const shContent = document.getElementById('sh-content-area');
  if (shEmpty && !hasShData) {
    shEmpty.classList.remove('hidden');
  }
  if (shContent && !hasShData) {
    shContent.classList.add('hidden');
  }
}

function focusStockSearchInput() {
  switchTab('single');
  const inp = document.getElementById('input-stock-id');
  if (inp) {
    inp.focus();
    inp.select();
  }
}

async function runAutoValuation(userTriggered = false) {
  const stockId = (document.getElementById('input-stock-id')?.value || '').trim();
  if (!stockId) {
    currentValuationData = null;
    syncEmptyStockViewStates();
    if (userTriggered) {
      showAlert('請先輸入或選擇欲分析的股票代號或名稱', 'warning');
      focusStockSearchInput();
    }
    return;
  }

  setLoading(true);
  clearAlert();

  try {
    let data = null;
    if (isReadOnlyPublishedMode) {
      try {
        data = await fetchPublishedJson(`valuations/${encodeURIComponent(stockId)}.json`);
      } catch {
        const bDate = publishedManifest?.benchmark_date_iso || '';
        throw new Error(`此標的不在本期已發布結果中${bDate ? `（基準日 ${bDate}）` : ''}`);
      }
    } else {
      const resp = await fetch(`${API}/valuation/${encodeURIComponent(stockId)}`);
      const json = await resp.json();
      if (!resp.ok || json.error) {
        throw new Error(json.error || `HTTP ${resp.status}`);
      }
      data = json.data;
    }

    if (data.status === '跳過' || data.status === '錯誤') {
      const qwBanner = document.getElementById('quality-warnings-banner');
      if (qwBanner) {
        qwBanner.innerHTML = '';
        qwBanner.className = 'quality-warnings-banner hidden';
      }
      showAlert(`估值無法完成：${data.reason}`, 'error');
      return;
    }

    renderResult(data);
    renderTrendCharts(data);
    const shTab = document.getElementById('tab-shareholding');
    if (shTab && !shTab.classList.contains('hidden')) {
      loadShareholdingData();
    }
  } catch (e) {
    showAlert(`請求失敗：${e.message}`, 'error');
  } finally {
    setLoading(false);
  }
}

function showAlert(msg, type = 'info') {
  const area = document.getElementById('alert-area');
  if (!area) return;
  const safeType = ['info', 'error', 'success', 'warning'].includes(type) ? type : 'info';
  area.innerHTML = `<div class="alert ${safeType}">${escapeHtml(msg)}</div>`;
  setTimeout(() => {
    if (area) area.innerHTML = '';
  }, 5000);
}

function clearAlert() {
  const area = document.getElementById('alert-area');
  if (area) area.innerHTML = '';
}

window.addEventListener('DOMContentLoaded', async () => {
  const stockInput = document.getElementById('input-stock-id');
  if (stockInput) {
    stockInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        hideAutocomplete();
        runAutoValuation(true);
      }
    });
  }
  syncEmptyStockViewStates();
  await detectApiConnectionMode();
  updateApiConnectionPanelUi();
  if (!isBackendConnected && !isReadOnlyPublishedMode) {
    showAlert('目前無法連線至資料服務，請稍後再試', 'error');
  }
  await checkDbStatus();
  await loadCompaniesData();
  await loadWatchlist();
  if (typeof initWorkflowProgressPoller === 'function') {
    await initWorkflowProgressPoller();
  }
  if ((document.getElementById('input-stock-id')?.value || '').trim()) {
    runAutoValuation();
  }
});
