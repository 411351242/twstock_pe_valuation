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

async function detectApiConnectionMode() {
  API = resolveDefaultApiBase();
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
    if (!isBackendConnected) {
      line.textContent = stored
        ? `後端連線失敗：${stored.replace(/\/api$/, '')}`
        : '後端連線失敗';
    } else {
      line.textContent = stored
        ? `已連線：${stored.replace(/\/api$/, '')}`
        : '已連線至本機後端';
    }
  }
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
  await runAutoValuation();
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
  await runAutoValuation();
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
    loadCachedScanIfAvailable();
  } else if (tab === 'watchlist') {
    if (tabWatchlist) tabWatchlist.classList.remove('hidden');
    loadWatchlist();
  }
}

/* ─── 載入公司資料、產業聯動與模糊搜尋 ─── */
async function loadCompaniesData() {
  try {
    const resp = await fetch(`${API}/companies`);
    const json = await resp.json();
    if (!resp.ok || !json.data) throw new Error('API 無法取得公司清單');
    allCompanies = json.data;
    const peEligibleCount = allCompanies.filter((c) => c.valuation_mode !== 'PB').length;
    const countEl = document.getElementById('scan-header-count');
    if (countEl) countEl.textContent = `${peEligibleCount}`;
    const btnTxtEl = document.getElementById('scan-btn-text');
    if (btnTxtEl) {
      btnTxtEl.textContent = `開始掃描 (${peEligibleCount} 檔)`;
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

async function runAutoValuation() {
  const stockId = (document.getElementById('input-stock-id')?.value || '').trim();
  if (!stockId) return;

  setLoading(true);
  clearAlert();

  try {
    const resp = await fetch(`${API}/valuation/${encodeURIComponent(stockId)}`);
    const json = await resp.json();

    if (!resp.ok || json.error) {
      throw new Error(json.error || `HTTP ${resp.status}`);
    }
    const data = json.data;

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
  await detectApiConnectionMode();
  updateApiConnectionPanelUi();
  if (!isBackendConnected) {
    showAlert('後端 API 無法連線，請確認伺服器狀態', 'error');
  }
  await checkDbStatus();
  await loadCompaniesData();
  await loadWatchlist();
  runAutoValuation();
});
