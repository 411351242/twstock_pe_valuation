import { parseListedYearsAgo, resolveDesiredHistoryDepth } from './completeness.js';
import { AnnualPriceRow, getCompanyList, store } from './store.js';
import { isMopsBatchRunning, isScannerWorkflowRunning } from './syncCoordinator.js';
import { fetchAnnualPricesViaYfinanceBatch, isYfinanceBlocked } from './yfinanceFallback.js';

const STARTUP_DELAY_MS = 12_000;
const STEP_INTERVAL_MS = 4_000;
const PAUSE_RETRY_MS = 10_000;
const COOLDOWN_RETRY_MS = 60_000;
const IDLE_RECHECK_MS = 30 * 60 * 1000;
const BATCH_SIZE = 150;
const MAX_QUEUE_PER_PASS = 600;

let startupTimer: NodeJS.Timeout | null = null;
let stepTimer: NodeJS.Timeout | null = null;
let running = false;
let stopRequested = false;
const attemptedStockIds = new Set<string>();

function mergeAnnualRows(existing: AnnualPriceRow[], incoming: AnnualPriceRow[]): AnnualPriceRow[] {
  const merged = new Map<number, AnnualPriceRow>(existing.map((r) => [r.year, { ...r }]));
  for (const row of incoming) {
    const cur = merged.get(row.year);
    if (cur) {
      merged.set(row.year, {
        ...cur,
        price_high: Math.max(cur.price_high || 0, row.price_high),
        price_low: cur.price_low > 0 ? Math.min(cur.price_low, row.price_low) : row.price_low,
        avg_close: row.avg_close > 0 ? row.avg_close : cur.avg_close,
        adj_avg_close:
          row.adj_avg_close && row.adj_avg_close > 0 ? row.adj_avg_close : cur.adj_avg_close,
        adj_close_end:
          row.adj_close_end && row.adj_close_end > 0 ? row.adj_close_end : cur.adj_close_end,
        trade_volume: Math.max(cur.trade_volume || 0, row.trade_volume),
      });
    } else {
      merged.set(row.year, row);
    }
  }
  return Array.from(merged.values())
    .sort((a, b) => b.year - a.year)
    .slice(0, 12);
}

/**
 * 找出本地資料庫尚缺歷年年度股價（< desiredPriceYears 或缺少去年）的上市標的清單，優先處理自選清單與高市值標的。
 */
export function findStocksNeedingAnnualPrices(excludeIds: Set<string> = new Set()): string[] {
  const companies = getCompanyList();
  if (!companies.length) return [];

  const watchlistIds = new Set(store.db.getWatchlist().map((w) => w.stock_id));
  const priorYear = new Date().getFullYear() - 1;

  const candidates: Array<{ stock_id: string; isWatch: boolean; marketCap: number }> = [];
  for (const c of companies) {
    if (excludeIds.has(c.stock_id)) continue;
    const rows = store.annualPrices.get(c.stock_id) ?? [];
    const depth = resolveDesiredHistoryDepth(c.stock_id);
    const hasPrior = rows.some((r) => r.year === priorYear && r.price_high > 0);
    if (rows.length >= depth.desiredPriceYears && hasPrior) continue;

    const cp = store.dailyBwibbu.get(c.stock_id)?.close_price ?? 0;
    const marketCap = cp > 0 && c.shares_outstanding > 0 ? cp * c.shares_outstanding : 0;
    candidates.push({
      stock_id: c.stock_id,
      isWatch: watchlistIds.has(c.stock_id),
      marketCap,
    });
  }

  candidates.sort((a, b) => {
    if (a.isWatch !== b.isWatch) return a.isWatch ? -1 : 1;
    if (b.marketCap !== a.marketCap) return b.marketCap - a.marketCap;
    return a.stock_id.localeCompare(b.stock_id);
  });

  return candidates.map((x) => x.stock_id);
}

function scheduleNext(delayMs: number): void {
  if (stopRequested || !running) return;
  if (stepTimer) clearTimeout(stepTimer);
  stepTimer = setTimeout(() => {
    void runBackgroundPriceTick();
  }, delayMs);
  stepTimer.unref();
}

async function runBackgroundPriceTick(): Promise<void> {
  if (stopRequested || !running) return;

  if (isMopsBatchRunning() || isScannerWorkflowRunning() || store.isSyncing) {
    scheduleNext(PAUSE_RETRY_MS);
    return;
  }

  if (isYfinanceBlocked()) {
    scheduleNext(COOLDOWN_RETRY_MS);
    return;
  }

  const companies = getCompanyList();
  if (!companies.length) {
    scheduleNext(PAUSE_RETRY_MS);
    return;
  }

  try {
    const queue = findStocksNeedingAnnualPrices(attemptedStockIds);
    if (!queue.length) {
      store.db.upsertSyncCheckpoint({
        run_key: 'bg_price_filler',
        status: 'completed',
        phase: 'idle',
        phase_label: '背景年度股價預補',
        processed_count: attemptedStockIds.size,
        total_count: attemptedStockIds.size,
        message: '目前全市場年度股價已無待預補標的',
        completed_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      });
      scheduleNext(IDLE_RECHECK_MS);
      return;
    }

    const batch = queue.slice(0, MAX_QUEUE_PER_PASS);
    const priorYear = new Date().getFullYear() - 1;
    const desiredYears = batch.reduce(
      (max, sid) => Math.max(max, resolveDesiredHistoryDepth(sid).desiredPriceYears),
      8
    );

    const yfRes = await fetchAnnualPricesViaYfinanceBatch(batch, desiredYears, {
      batchSize: BATCH_SIZE,
      retries: 2,
      batchTimeoutMs: 120_000,
      onBatch: (batchMap, meta) => {
        if (stopRequested) return;
        const chunkRows: AnnualPriceRow[] = [];
        for (const sid of meta.completedIds) {
          attemptedStockIds.add(sid);
          const comp = store.companies.get(sid);
          const existing = store.annualPrices.get(sid) ?? [];
          const incoming = batchMap.get(sid) ?? [];
          const nextList = mergeAnnualRows(existing, incoming);
          store.annualPrices.set(sid, nextList);
          chunkRows.push(...nextList);

          const depth = resolveDesiredHistoryDepth(sid);
          const hasPriorNow = nextList.some((r) => r.year === priorYear && r.price_high > 0);
          const listedYears = parseListedYearsAgo(comp?.listed_date);
          if (nextList.length >= depth.minPriceYears && hasPriorNow) {
            store.db.upsertStockDataFlag({
              stock_id: sid,
              dimension: 'annual_prices',
              reason_code: 'ok',
              source: 'yfinance',
              detail: `已補齊 ${nextList.length} 年年度股價`,
            });
          } else if (listedYears !== null && listedYears < 3.5) {
            store.db.upsertStockDataFlag({
              stock_id: sid,
              dimension: 'annual_prices',
              reason_code: 'new_listing',
              source: 'yfinance',
              detail: `掛牌約 ${listedYears.toFixed(1)} 年（現有 ${nextList.length} 年）`,
            });
          } else {
            store.db.upsertStockDataFlag({
              stock_id: sid,
              dimension: 'annual_prices',
              reason_code: nextList.length <= 1 ? 'no_source_history' : 'partial_data',
              source: 'yfinance',
              detail: `現有 ${nextList.length}/${depth.minPriceYears} 年年度股價`,
              increment_retry: true,
            });
          }
        }
        for (const sid of meta.missingIds) {
          attemptedStockIds.add(sid);
          const comp = store.companies.get(sid);
          const listedYears = parseListedYearsAgo(comp?.listed_date);
          store.db.upsertStockDataFlag({
            stock_id: sid,
            dimension: 'annual_prices',
            reason_code: listedYears !== null && listedYears < 3.5 ? 'new_listing' : 'no_source_history',
            source: 'yfinance',
            detail: 'yfinance 暫無歷年年度交易資料',
            increment_retry: true,
          });
        }
        if (chunkRows.length > 0) {
          store.db.upsertAnnualPrices(chunkRows);
          store.bumpBenchmarkVersion();
          store.db.checkpointWal('PASSIVE');
        }
      },
    });

    if (!yfRes.available) {
      store.db.upsertSyncCheckpoint({
        run_key: 'bg_price_filler',
        status: 'failed',
        phase: 'bg_annual_prices',
        phase_label: '背景年度股價預補',
        message: yfRes.error || 'yfinance 套件尚未安裝',
      });
      scheduleNext(IDLE_RECHECK_MS);
      return;
    }

    const lastSid = yfRes.lastStockId || batch[batch.length - 1];
    const lastName = store.companies.get(lastSid)?.short_name || lastSid;
    const remainingCount = Math.max(0, queue.length - yfRes.completedIds.length - yfRes.missingIds.length);
    store.db.upsertSyncCheckpoint({
      run_key: 'bg_price_filler',
      status: remainingCount === 0 ? 'completed' : yfRes.rateLimited || yfRes.timedOut ? 'aborted' : 'running',
      phase: 'bg_annual_prices',
      phase_label: '背景年度股價預補',
      last_stock_id: lastSid,
      last_stock_name: lastName,
      processed_count: attemptedStockIds.size,
      total_count: attemptedStockIds.size + remainingCount,
      message:
        yfRes.error ||
        `已處理 ${attemptedStockIds.size} 檔，剩餘 ${remainingCount} 檔待預補`,
    });

    if (yfRes.rateLimited || yfRes.timedOut) {
      scheduleNext(COOLDOWN_RETRY_MS);
    } else {
      scheduleNext(STEP_INTERVAL_MS);
    }
  } catch (err) {
    console.warn('[BgPriceFiller] Step failed:', (err as Error).message);
    scheduleNext(PAUSE_RETRY_MS);
  }
}

export function startBackgroundAnnualPriceFiller(): void {
  if (running) return;
  running = true;
  stopRequested = false;

  startupTimer = setTimeout(() => {
    void runBackgroundPriceTick();
  }, STARTUP_DELAY_MS);
  startupTimer.unref();
}

export function stopBackgroundAnnualPriceFiller(): void {
  stopRequested = true;
  running = false;
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (stepTimer) {
    clearTimeout(stepTimer);
    stepTimer = null;
  }
}
