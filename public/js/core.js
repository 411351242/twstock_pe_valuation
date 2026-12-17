const API_STORAGE_KEY = 'twstock_api_base';
const SNAPSHOT_URL = './public/snapshot.json';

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

function isStaticGithubPagesHost() {
  const host = String(window.location.hostname || '').toLowerCase();
  return host.endsWith('.github.io') || window.location.protocol === 'file:';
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
let isSnapshotMode = isStaticGithubPagesHost() && !getStoredApiBase();
let _snapshotPromise = null;
let _snapshotCache = null;

function isOfflineSnapshotMode() {
  return isSnapshotMode;
}

async function detectApiConnectionMode() {
  const stored = getStoredApiBase();
  if (isStaticGithubPagesHost() && !stored) {
    isSnapshotMode = true;
    return false;
  }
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
    isSnapshotMode = false;
    return true;
  } catch {
    isSnapshotMode = true;
    return false;
  }
}

async function getSnapshotData() {
  if (_snapshotCache) return _snapshotCache;
  if (!_snapshotPromise) {
    _snapshotPromise = fetch(SNAPSHOT_URL)
      .then((resp) => {
        if (!resp.ok) throw new Error(`無法載入離線快照 (${resp.status})`);
        return resp.json();
      })
      .then((data) => {
        _snapshotCache = data;
        return data;
      })
      .catch((err) => {
        _snapshotPromise = null;
        throw err;
      });
  }
  return _snapshotPromise;
}

function updateApiConnectionPanelUi() {
  const input = document.getElementById('input-api-base-url');
  const line = document.getElementById('api-conn-status-line');
  const stored = getStoredApiBase();
  if (input && !input.matches(':focus')) {
    input.value = stored ? stored.replace(/\/api$/, '') : '';
  }
  if (line) {
    if (isSnapshotMode) {
      const metaDate = _snapshotCache?.meta?.last_quote_date;
      const dateLabel = metaDate && String(metaDate).length === 8
        ? `${metaDate.slice(0, 4)}-${metaDate.slice(4, 6)}-${metaDate.slice(6, 8)}`
        : (_snapshotCache?.meta?.generated_at || '');
      line.textContent = stored
        ? `自架後端連線失敗，已自動切換為離線快照 (${dateLabel})`
        : `目前使用內建離線快照瀏覽 (${dateLabel || '靜態展示'})`;
    } else {
      line.textContent = stored
        ? `已連線至自架後端：${stored.replace(/\/api$/, '')}`
        : `已連線至本機 / 同源後端伺服器`;
    }
  }
}

async function saveCustomApiBase() {
  const input = document.getElementById('input-api-base-url');
  const raw = String(input?.value || '').trim();
  const normalized = normalizeApiBase(raw);
  if (!normalized) {
    showAlert('請輸入有效的 http:// 或 https:// 後端伺服器網址', 'warning');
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
    showAlert(`已連線至自架後端：${normalized.replace(/\/api$/, '')}`, 'success');
  } else {
    showAlert('無法連上該後端位址（請確認伺服器已啟動並允許 CORS），已維持離線快照模式', 'warning');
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
  isSnapshotMode = true;
  await getSnapshotData().catch(() => null);
  updateApiConnectionPanelUi();
  showAlert('已切換為內建離線快照瀏覽模式', 'info');
  await checkDbStatus();
  await loadCompaniesData();
  await loadWatchlist();
  await runAutoValuation();
}

function buildFallbackValuationFromScan(stockId, snapshot) {
  const sid = String(stockId || '').trim();
  const comp = (snapshot?.companies || []).find((c) => c.stock_id === sid);
  const scanRow = (snapshot?.scan?.results || []).find((r) => r.stock_id === sid);
  if (!scanRow && !comp) return null;

  const con = scanRow?.price_range_conservative || { price_lower: 0, price_upper: 0 };
  const cls = scanRow?.classification || { tier: 0, label: '快照摘要' };
  const mode = scanRow?.valuation_mode || comp?.valuation_mode || 'PE';
  const curPrice = Number(scanRow?.price_current || 0);
  const name = scanRow?.company_name || comp?.company_name || sid;
  const indName = scanRow?.industry || comp?.industry_name || '—';

  return {
    status: '完成',
    stock_id: sid,
    company_name: name,
    valuation_mode: mode,
    price_current: curPrice,
    eps_this_year: scanRow?.eps_this_year ?? null,
    eps_next_year: scanRow?.eps_next_year ?? null,
    revenue_growth_rate: scanRow?.revenue_growth_rate != null ? Number(scanRow.revenue_growth_rate) / 100 : 0,
    avg_net_margin: scanRow?.avg_net_margin != null ? Number(scanRow.avg_net_margin) / 100 : 0,
    cash_div: scanRow?.cash_div ?? 0,
    best_risk_reward: scanRow?.best_risk_reward ?? 0,
    price_range_conservative: con,
    price_range_static_pe: con,
    classification: cls,
    is_snapshot_summary: true,
    company_history: {
      cpa_firm: '離線快照摘要',
      listed_years: null,
      setup_years: null,
    },
    financial_evaluation: {
      market_cap_billion: 0,
      is_large_cap: false,
      cash_flow_matrix: { category: '快照摘要', label: '請連線自架後端檢視完整財報' },
      industry_comparison: {
        industry_name: indName,
        benchmark_source: 'snapshot_summary',
        peer_count: 0,
      },
      dupont: {},
      checklist: [],
      mops_data_status: 'snapshot_summary',
    },
    pe_table: [],
    pb_table: [],
    monthly_revenues: [],
    eps_history: [],
    valuation_stages: [],
  };
}

function filterSnapshotScanResults(snapshot, params) {
  const rawList = Array.isArray(snapshot?.scan?.results) ? snapshot.scan.results : [];
  const rrMin = Number(params.get('rr_threshold') ?? 1.5);
  const ind = String(params.get('industry') || '').trim();
  const tier = String(params.get('tier') || '').trim();
  const mode = String(params.get('mode') || 'ALL').toUpperCase();
  const minGrowthRaw = params.get('min_growth');
  const minGrowth = minGrowthRaw !== null && minGrowthRaw !== '' ? Number(minGrowthRaw) : null;
  const search = String(params.get('search') || '').trim().toLowerCase();
  const includePb = params.get('include_pb') === '1' || mode === 'PB';
  const sortBy = params.get('sort_by') || 'best_risk_reward';
  const sortDir = params.get('sort_dir') === 'asc' ? 1 : -1;

  const filtered = rawList.filter((r) => {
    const vMode = r.valuation_mode || 'PE';
    if (!includePb && vMode === 'PB') return false;
    if (mode !== 'ALL' && vMode !== mode) return false;
    if (Number(r.best_risk_reward || 0) < rrMin) return false;
    if (ind && r.industry !== ind) return false;
    if (tier !== '' && String(r.tier ?? r.classification?.tier ?? '') !== tier) return false;
    if (minGrowth !== null && Number.isFinite(minGrowth) && Number(r.revenue_growth_rate ?? -999) < minGrowth) return false;
    if (search) {
      const sid = String(r.stock_id || '').toLowerCase();
      const name = String(r.company_name || '').toLowerCase();
      if (!sid.includes(search) && !name.includes(search)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    const av = a[sortBy] ?? a.classification?.[sortBy] ?? '';
    const bv = b[sortBy] ?? b.classification?.[sortBy] ?? '';
    if (typeof av === 'string' || typeof bv === 'string') {
      return String(av).localeCompare(String(bv)) * sortDir;
    }
    return (Number(av || 0) - Number(bv || 0)) * sortDir;
  });

  return {
    is_scanning: false,
    cache_hit: true,
    data_version: '離線快照',
    total_scanned: snapshot?.scan?.total_scanned || rawList.length,
    completed_at: snapshot?.scan?.completed_at || snapshot?.meta?.generated_at || '',
    results: filtered,
  };
}

function exportSnapshotScanCsv(rows) {
  const safeCell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const headers = ['代號', '名稱', '產業', '模式', '股價', '今年EPS', '明年EPS', '營收成長(%)', '淨利率(%)', '盈虧比', '評級'];
  const lines = [
    headers.map(safeCell).join(','),
    ...rows.map((r) =>
      [
        r.stock_id,
        r.company_name,
        r.industry,
        r.valuation_mode || 'PE',
        r.price_current,
        r.eps_this_year,
        r.eps_next_year,
        r.revenue_growth_rate,
        r.avg_net_margin,
        r.best_risk_reward,
        r.classification?.label || '',
      ]
        .map(safeCell)
        .join(',')
    ),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `twse_snapshot_scan_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const LOCAL_WL_KEY = 'twstock_watchlist_v1';
const LOCAL_WL_SEEDED_KEY = 'twstock_watchlist_seeded_v1';

function getLocalWatchlistRaw() {
  try {
    const seeded = localStorage.getItem(LOCAL_WL_SEEDED_KEY);
    const raw = localStorage.getItem(LOCAL_WL_KEY);
    if (!seeded && !raw) {
      const defaults = [
        { stock_id: '2330', note: '半導體權值龍頭（範例）', target_buy_price: 950 },
        { stock_id: '2317', note: 'AI 伺服器組裝（範例）', target_buy_price: 180 },
      ];
      localStorage.setItem(LOCAL_WL_KEY, JSON.stringify(defaults));
      localStorage.setItem(LOCAL_WL_SEEDED_KEY, '1');
      return defaults;
    }
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalWatchlistRaw(items) {
  try {
    localStorage.setItem(LOCAL_WL_KEY, JSON.stringify(items));
    localStorage.setItem(LOCAL_WL_SEEDED_KEY, '1');
  } catch {
    // ignore
  }
}

function buildSnapshotEnrichedWatchlist(snapshot) {
  const rawItems = getLocalWatchlistRaw();
  const compMap = new Map((snapshot?.companies || []).map((c) => [c.stock_id, c]));
  const scanMap = new Map((snapshot?.scan?.results || []).map((r) => [r.stock_id, r]));
  const valMap = snapshot?.valuations || {};

  return rawItems.map((item) => {
    const sid = item.stock_id;
    const comp = compMap.get(sid);
    const val = valMap[sid];
    const scan = scanMap.get(sid);
    const con = val?.price_range_conservative || scan?.price_range_conservative || {};
    const cls = val?.classification || scan?.classification || {};
    const priceCurrent = val?.price_current ?? scan?.price_current ?? null;
    const targetBuy = item.target_buy_price != null ? Number(item.target_buy_price) : null;
    const isHit = targetBuy !== null && priceCurrent !== null && priceCurrent > 0 && priceCurrent <= targetBuy;
    return {
      stock_id: sid,
      company_name: comp?.company_name || scan?.company_name || sid,
      industry_name: comp?.industry_name || scan?.industry || '—',
      note: item.note || '',
      target_buy_price: targetBuy,
      target_hit: isHit,
      valuation_mode: val?.valuation_mode || scan?.valuation_mode || comp?.valuation_mode || 'PE',
      price_current: priceCurrent,
      price_lower_con: con.price_lower ?? null,
      price_upper_con: con.price_upper ?? null,
      best_risk_reward: val?.best_risk_reward ?? scan?.best_risk_reward ?? null,
      classification_label: cls.label || '—',
      classification_tier: cls.tier ?? 0,
    };
  });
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
    if (isSnapshotMode) {
      const snap = await getSnapshotData();
      allCompanies = snap.companies || [];
    } else {
      const resp = await fetch(`${API}/companies`);
      const json = await resp.json();
      if (!resp.ok || !json.data) throw new Error('API 無法取得公司清單');
      allCompanies = json.data;
    }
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
  if (isSnapshotMode) {
    showAlert('目前為離線快照模式，請點擊右上角「資料同步」設定自架後端網址以同步最新財報', 'warning');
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

async function runAutoValuation() {
  const stockId = (document.getElementById('input-stock-id')?.value || '').trim();
  if (!stockId) return;

  setLoading(true);
  clearAlert();

  try {
    let data = null;
    if (isSnapshotMode) {
      const snap = await getSnapshotData();
      data = snap.valuations?.[stockId] || buildFallbackValuationFromScan(stockId, snap);
      if (!data) {
        const featured = (snap.meta?.featured_valuation_ids || ['2330', '2317', '2454']).slice(0, 5).join('、');
        throw new Error(`離線快照未收錄 ${stockId}，請切換至精選標的（如 ${featured}）或設定自架後端`);
      }
      if (data.is_snapshot_summary) {
        const featured = (snap.meta?.featured_valuation_ids || ['2330', '2317', '2454']).slice(0, 4).join('、');
        showAlert(`離線快照模式：${stockId} 顯示掃描摘要；完整圖表可查閱 ${featured} 等精選標的或於「資料同步」連線後端`, 'info');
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
  await detectApiConnectionMode();
  if (isSnapshotMode) {
    await getSnapshotData().catch(() => null);
  }
  updateApiConnectionPanelUi();
  await checkDbStatus();
  await loadCompaniesData();
  await loadWatchlist();
  runAutoValuation();
});
