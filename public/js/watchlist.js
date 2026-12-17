/* ─── 自選觀察清單 (SQLite 持久化 + 即時估值整合) ─── */

function isStockInWatchlist(stockId) {
  const sid = String(stockId || '').trim();
  return watchlistItems.some((item) => item.stock_id === sid);
}

function updateWatchlistButtonState() {
  const btn = document.getElementById('btn-toggle-watchlist');
  const icon = document.getElementById('watchlist-btn-icon');
  const text = document.getElementById('watchlist-btn-text');
  const activeSid = (document.getElementById('input-stock-id')?.value || '').trim();
  const saved = isStockInWatchlist(activeSid);

  if (btn) {
    if (saved) btn.classList.add('saved');
    else btn.classList.remove('saved');
  }
  if (icon) icon.textContent = saved ? '★' : '☆';
  if (text) text.textContent = saved ? '已追蹤' : '追蹤';

  const navBadge = document.getElementById('watchlist-nav-count');
  if (navBadge) {
    navBadge.textContent = watchlistItems.length > 0 ? `(${watchlistItems.length})` : '';
  }
}

async function loadWatchlist() {
  try {
    if (typeof isOfflineSnapshotMode === 'function' && isOfflineSnapshotMode()) {
      const snap = await getSnapshotData();
      watchlistItems = buildSnapshotEnrichedWatchlist(snap);
      updateWatchlistButtonState();
      renderWatchlistTable();
      return;
    }
    const resp = await fetch(`${API}/watchlist`);
    const json = await resp.json();
    if (resp.ok && Array.isArray(json.data)) {
      watchlistItems = json.data;
      updateWatchlistButtonState();
      renderWatchlistTable();
    }
  } catch (err) {
    console.warn('載入觀察清單失敗:', err);
  }
}

async function toggleActiveStockWatchlist() {
  const sid = (document.getElementById('input-stock-id')?.value || '').trim();
  if (!sid) {
    showAlert('請先輸入或選擇股票代號', 'warning');
    return;
  }

  if (isStockInWatchlist(sid)) {
    await removeWatchlistStock(sid);
    return;
  }

  const conLower = currentValuationData?.stock_id === sid
    ? Number(currentValuationData?.price_range_conservative?.price_lower || 0)
    : 0;
  const suggestedTarget = Number.isFinite(conLower) && conLower > 0 ? Math.round(conLower * 10) / 10 : null;
  await saveWatchlistStock(sid, '', suggestedTarget);
}

async function saveWatchlistStock(stockId, note = '', targetBuyPrice = null) {
  const sid = String(stockId || '').trim();
  if (!sid) return;
  try {
    if (typeof isOfflineSnapshotMode === 'function' && isOfflineSnapshotMode()) {
      const items = getLocalWatchlistRaw();
      const idx = items.findIndex((x) => x.stock_id === sid);
      const cleanTarget = targetBuyPrice != null && Number.isFinite(Number(targetBuyPrice)) && Number(targetBuyPrice) > 0
        ? Math.round(Number(targetBuyPrice) * 100) / 100
        : null;
      const entry = { stock_id: sid, note: String(note || '').trim().slice(0, 200), target_buy_price: cleanTarget };
      if (idx >= 0) items[idx] = entry;
      else items.unshift(entry);
      saveLocalWatchlistRaw(items);
      const snap = await getSnapshotData();
      watchlistItems = buildSnapshotEnrichedWatchlist(snap);
      updateWatchlistButtonState();
      renderWatchlistTable();
      showAlert(`已將 ${sid} 儲存至瀏覽器自選清單`, 'success');
      return;
    }

    const resp = await fetch(`${API}/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stock_id: sid,
        note,
        target_buy_price: targetBuyPrice,
      }),
    });
    const json = await resp.json();
    if (!resp.ok || json.error) {
      throw new Error(json.error || '加入觀察清單失敗');
    }
    watchlistItems = json.data || [];
    updateWatchlistButtonState();
    renderWatchlistTable();
    showAlert(`已將 ${sid} 更新至自選觀察清單`, 'success');
  } catch (err) {
    showAlert(`觀察清單操作失敗：${err.message}`, 'error');
  }
}

async function addWatchlistFromTab() {
  const sidInput = document.getElementById('wl-input-stock');
  const targetInput = document.getElementById('wl-input-target');
  const noteInput = document.getElementById('wl-input-note');
  const sid = (sidInput?.value || '').trim();
  if (!sid) {
    showAlert('請輸入欲追蹤的股票代號', 'warning');
    return;
  }
  const targetVal = targetInput?.value !== '' ? Number(targetInput.value) : null;
  const noteVal = (noteInput?.value || '').trim();
  await saveWatchlistStock(sid, noteVal, targetVal);
  if (sidInput) sidInput.value = '';
  if (targetInput) targetInput.value = '';
  if (noteInput) noteInput.value = '';
}

async function editWatchlistEntryPrompt(stockId) {
  const item = watchlistItems.find((x) => x.stock_id === stockId);
  if (!item) return;
  const targetInput = document.getElementById(`wl-target-${stockId}`);
  const noteInput = document.getElementById(`wl-note-${stockId}`);
  const newTarget = targetInput && targetInput.value !== '' ? Number(targetInput.value) : null;
  const newNote = noteInput ? noteInput.value.trim() : item.note;
  await saveWatchlistStock(stockId, newNote, newTarget);
}

async function removeWatchlistStock(stockId) {
  const sid = String(stockId || '').trim();
  if (!sid) return;
  try {
    if (typeof isOfflineSnapshotMode === 'function' && isOfflineSnapshotMode()) {
      const items = getLocalWatchlistRaw().filter((x) => x.stock_id !== sid);
      saveLocalWatchlistRaw(items);
      const snap = await getSnapshotData();
      watchlistItems = buildSnapshotEnrichedWatchlist(snap);
      updateWatchlistButtonState();
      renderWatchlistTable();
      showAlert(`已將 ${sid} 從瀏覽器自選清單移除`, 'info');
      return;
    }

    const resp = await fetch(`${API}/watchlist/${encodeURIComponent(sid)}`, {
      method: 'DELETE',
    });
    const json = await resp.json();
    if (!resp.ok || json.error) {
      throw new Error(json.error || '移除失敗');
    }
    watchlistItems = json.data || [];
    updateWatchlistButtonState();
    renderWatchlistTable();
    showAlert(`已將 ${sid} 從觀察清單移除`, 'info');
  } catch (err) {
    showAlert(`移除失敗：${err.message}`, 'error');
  }
}

function selectStockFromWatchlist(stockId) {
  if (!stockId) return;
  switchTab('single');
  const input = document.getElementById('input-stock-id');
  if (input) input.value = stockId;
  hideAutocomplete();
  runAutoValuation();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderWatchlistTable() {
  const tbody = document.getElementById('watchlist-table-body');
  const sumTotal = document.getElementById('wl-stat-total');
  const sumHit = document.getElementById('wl-stat-hit');
  const sumBestRr = document.getElementById('wl-stat-best-rr');

  if (sumTotal) sumTotal.textContent = `${watchlistItems.length} 檔`;
  const hitCount = watchlistItems.filter((x) => x.target_hit).length;
  if (sumHit) sumHit.textContent = `${hitCount} 檔`;
  const maxRr = watchlistItems.reduce((m, x) => Math.max(m, Number(x.best_risk_reward || 0)), 0);
  if (sumBestRr) sumBestRr.textContent = maxRr > 0 ? `${maxRr.toFixed(2)}x` : '—';

  if (!tbody) return;
  if (!watchlistItems.length) {
    tbody.innerHTML =
      '<tr><td colspan="9" class="empty-cell">尚無追蹤標的</td></tr>';
    return;
  }

  const fmt = (v, dp = 1) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(dp));

  tbody.innerHTML = watchlistItems
    .map((item) => {
      const modeTag =
        item.valuation_mode === 'PB'
          ? '<span style="margin-left:5px;font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(249,115,22,0.16);color:#fb923c;border:1px solid rgba(249,115,22,0.35);">PB</span>'
          : '';
      const hitBadge = item.target_hit
        ? '<div style="font-size:10.5px;color:var(--emerald);margin-top:2px;">已達買價</div>'
        : '';
      const sidEsc = escapeHtml(item.stock_id);
      const nameEsc = escapeHtml(item.company_name);
      const indEsc = escapeHtml(item.industry_name);
      const clsEsc = escapeHtml(item.classification_label || '—');
      const safeNote = escapeHtml(item.note || '');
      const rangeStr =
        item.price_lower_con != null && item.price_upper_con != null
          ? `$${fmt(item.price_lower_con)} ~ $${fmt(item.price_upper_con)}`
          : '—';

      return `
        <tr>
          <td onclick="selectStockFromWatchlist('${sidEsc}')" style="cursor:pointer;color:var(--orange-lite);font-weight:700;">${sidEsc}</td>
          <td onclick="selectStockFromWatchlist('${sidEsc}')" style="cursor:pointer;font-weight:600;color:var(--text);">${nameEsc}${modeTag}<div style="font-size:11px;color:var(--text-muted);">${indEsc}</div></td>
          <td class="pos">$${fmt(item.price_current)}</td>
          <td>${rangeStr}</td>
          <td class="pos" style="font-weight:800;">${item.best_risk_reward != null ? fmt(item.best_risk_reward, 2) : '—'}</td>
          <td><span class="badge tier-${Number(item.classification_tier) || 0}">${clsEsc}</span></td>
          <td>
            <input id="wl-target-${sidEsc}" type="number" step="0.5" value="${item.target_buy_price ?? ''}" placeholder="目標價"
              style="width:92px;height:32px;background:var(--bg-inset);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:0 8px;font-size:12px;" />
            ${hitBadge}
          </td>
          <td>
            <input id="wl-note-${sidEsc}" type="text" value="${safeNote}" placeholder="備註..."
              style="width:140px;height:32px;background:var(--bg-inset);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:0 8px;font-size:12px;" />
          </td>
          <td style="white-space:nowrap;">
            <button type="button" class="btn-secondary btn-compact" onclick="editWatchlistEntryPrompt('${sidEsc}')">儲存</button>
            <button type="button" class="btn-danger btn-compact" onclick="removeWatchlistStock('${sidEsc}')" style="margin-left:4px;">移除</button>
          </td>
        </tr>
      `;
    })
    .join('');
}
