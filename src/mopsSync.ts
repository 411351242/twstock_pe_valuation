import { ensureComprehensiveFinancialHistory } from './financialHistoryFetcher.js';
import { fetchMopsHistoryForStock, hasFreshLatestMopsQuarter } from './mopsFetcher.js';
import { getCompanyList, getMopsReports, MopsReportRow, store, syncAllTwseData } from './store.js';
import { peValuation } from './valuationEngine.js';

export interface CrawlerState {
  is_running: boolean;
  total_stocks: number;
  current_index: number;
  current_stock: string;
  current_name: string;
  percent: number;
  success_count: number;
  error_count: number;
  new_quarters_count: number;
  started_at: string | null;
  completed_at: string | null;
  elapsed_seconds: number;
  eta_seconds: number;
  speed_sps: number;
  status_text: string;
  recent_logs: string[];
}

export interface MopsSyncTarget {
  stock_id: string;
  company_name: string;
  market_cap?: number;
  is_watchlist?: boolean;
  needs_sync?: boolean;
}

const crawlerState: CrawlerState = {
  is_running: false,
  total_stocks: 0,
  current_index: 0,
  current_stock: '',
  current_name: '',
  percent: 0.0,
  success_count: 0,
  error_count: 0,
  new_quarters_count: 0,
  started_at: null,
  completed_at: null,
  elapsed_seconds: 0.0,
  eta_seconds: 0.0,
  speed_sps: 0.0,
  status_text: '未啟動',
  recent_logs: [],
};

let stopRequested = false;
let startedEpochMs = 0;

function logMsg(msg: string): void {
  const timeStr = new Date().toTimeString().slice(0, 8);
  crawlerState.recent_logs.push(`[${timeStr}] ${msg}`);
  if (crawlerState.recent_logs.length > 30) {
    crawlerState.recent_logs.shift();
  }
}

export function getCrawlerStatus(): CrawlerState {
  const st: CrawlerState = {
    ...crawlerState,
    recent_logs: [...crawlerState.recent_logs],
  };
  if (st.is_running && startedEpochMs > 0) {
    const elapsed = (Date.now() - startedEpochMs) / 1000;
    st.elapsed_seconds = Math.round(elapsed * 10) / 10;
    if (st.current_index > 0 && elapsed > 0.5) {
      const sps = st.current_index / elapsed;
      st.speed_sps = Math.round(sps * 100) / 100;
      const rem = Math.max(0, st.total_stocks - st.current_index);
      st.eta_seconds = Math.round(rem / sps);
    }
  }
  return st;
}

/**
 * 建立 MOPS 優先同步佇列：
 * 1. 自選清單且尚缺最新季度財報的標的優先
 * 2. 自選清單其餘標的
 * 3. 全市場尚缺最新季度財報標的（依市值由大到小排序，權值股優先）
 * 4. 已具備最新完整 4 季實報之標的（可快速略過）
 */
export function buildMopsSyncQueue(
  targets: Array<{ stock_id: string; company_name: string; market_cap?: number }>,
  opts: {
    watchlistIds?: Set<string>;
    mopsReportsByStock?: Map<string, MopsReportRow[]>;
    targetQuarters?: number;
    now?: Date;
  } = {}
): MopsSyncTarget[] {
  const watchlistIds = opts.watchlistIds ?? new Set<string>();
  const reportsMap = opts.mopsReportsByStock ?? store.mopsReports;
  const targetQuarters = opts.targetQuarters ?? 4;
  const now = opts.now ?? new Date();

  const annotated: MopsSyncTarget[] = targets.map((t) => {
    const reports = reportsMap.get(t.stock_id) ?? [];
    const fresh = hasFreshLatestMopsQuarter(reports, targetQuarters, now);
    return {
      stock_id: t.stock_id,
      company_name: t.company_name,
      market_cap: Number.isFinite(t.market_cap) ? Number(t.market_cap) : 0,
      is_watchlist: watchlistIds.has(t.stock_id),
      needs_sync: !fresh,
    };
  });

  const priorityRank = (item: MopsSyncTarget): number => {
    if (item.is_watchlist && item.needs_sync) return 0;
    if (item.is_watchlist) return 1;
    if (item.needs_sync) return 2;
    return 3;
  };

  return annotated.sort((a, b) => {
    const ra = priorityRank(a);
    const rb = priorityRank(b);
    if (ra !== rb) return ra - rb;
    const capDiff = (b.market_cap ?? 0) - (a.market_cap ?? 0);
    if (capDiff !== 0) return capDiff;
    return a.stock_id.localeCompare(b.stock_id);
  });
}

export function startBatchMopsCrawler(opts: {
  stock_ids?: string[] | null;
  sync_twse_first?: boolean;
  concurrency?: number;
}): boolean {
  if (crawlerState.is_running) return false;

  stopRequested = false;
  startedEpochMs = Date.now();
  const workerCount = Math.min(4, Math.max(1, Number(opts.concurrency ?? 3)));

  Object.assign(crawlerState, {
    is_running: true,
    total_stocks: 0,
    current_index: 0,
    current_stock: '',
    current_name: '',
    percent: 0.0,
    success_count: 0,
    error_count: 0,
    new_quarters_count: 0,
    started_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    completed_at: null,
    elapsed_seconds: 0.0,
    eta_seconds: 0.0,
    speed_sps: 0.0,
    status_text: '正在準備全市場一鍵全自動更新...',
    recent_logs: [],
  });

  void (async () => {
    logMsg(`全市場全自動更新啟動（Worker Pool 併發度: ${workerCount}）...`);
    try {
      if (opts.sync_twse_first !== false && !opts.stock_ids?.length) {
        logMsg('【步驟 1/2】同步 TWSE 市場資料集（RWD 盤後最新股價/本益比/月營收/財報/股利）...');
        crawlerState.status_text = '【步驟 1/2】正在同步 TWSE 全市場最新數據...';
        await syncAllTwseData();
        logMsg('【步驟 1/2】TWSE 市場數據已成功更新。');
      }

      if (stopRequested) {
        logMsg('收到使用者中斷指令，停止更新。');
        crawlerState.status_text = '已手動中斷';
        crawlerState.is_running = false;
        return;
      }

      const rawTargets = opts.stock_ids?.length
        ? opts.stock_ids.map((sid) => {
            const cleanId = String(sid).trim();
            const comp = store.companies.get(cleanId);
            const cp = store.dailyBwibbu.get(cleanId)?.close_price ?? 0;
            return {
              stock_id: cleanId,
              company_name: comp?.short_name || '',
              market_cap: cp && comp?.shares_outstanding ? cp * comp.shares_outstanding : 0,
            };
          })
        : getCompanyList().map((c) => {
            const cp = store.dailyBwibbu.get(c.stock_id)?.close_price ?? 0;
            return {
              stock_id: c.stock_id,
              company_name: c.short_name || c.company_name,
              market_cap: cp && c.shares_outstanding ? cp * c.shares_outstanding : 0,
            };
          });

      const watchlistIds = new Set(store.db.getWatchlist().map((w) => w.stock_id));
      const targets = buildMopsSyncQueue(rawTargets, { watchlistIds, targetQuarters: 4 });
      const total = targets.length;
      const needSyncCount = targets.filter((t) => t.needs_sync).length;
      const freshCount = total - needSyncCount;

      crawlerState.total_stocks = total;
      logMsg(
        `【步驟 2/2】優先佇列排序完成：共 ${total} 檔（自選優先 ${watchlistIds.size} 檔 · 待補最新季報 ${needSyncCount} 檔 · 已最新略過 ${freshCount} 檔）`
      );
      crawlerState.status_text = `【步驟 2/2】開始檢查/補齊 ${total} 檔標的 MOPS 季報...`;

      let cursor = 0;
      let skippedFresh = 0;

      const worker = async () => {
        while (!stopRequested) {
          const idx = cursor;
          cursor += 1;
          if (idx >= total) break;

          const item = targets[idx];
          crawlerState.current_stock = item.stock_id;
          crawlerState.current_name = item.company_name;

          const existing = store.mopsReports.get(item.stock_id) ?? [];
          if (hasFreshLatestMopsQuarter(existing, 4)) {
            skippedFresh += 1;
            crawlerState.success_count += 1;
          } else {
            try {
              // Use quarterConcurrency=1 inside multi-worker pool so HostRateLimiter paces MOPS evenly
              const res = await fetchMopsHistoryForStock(item.stock_id, 4, false, 1);
              crawlerState.new_quarters_count += res.newlyAdded;
              if (res.synced.length > 0 || getMopsReports(item.stock_id).length > 0) {
                crawlerState.success_count += 1;
              } else {
                crawlerState.error_count += 1;
              }
            } catch {
              crawlerState.error_count += 1;
            }
          }

          crawlerState.current_index += 1;
          crawlerState.percent = Math.round((crawlerState.current_index / total) * 1000) / 10;
          crawlerState.status_text = `正在處理 (${crawlerState.current_index}/${total}) ${item.stock_id} ${item.company_name}`;
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (stopRequested) {
        logMsg('收到使用者中斷指令，批次更新安全停止。');
        crawlerState.status_text = '已手動中斷';
      } else {
        logMsg(
          `全市場財報與行情更新完成！成功: ${crawlerState.success_count} 檔（快速略過已最新: ${skippedFresh} 檔），缺漏/失敗: ${crawlerState.error_count} 檔，新增季報: ${crawlerState.new_quarters_count} 季`
        );
        crawlerState.status_text = '全市場更新完成';
        crawlerState.percent = 100.0;
        crawlerState.completed_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
      }
    } catch (err) {
      logMsg(`批次更新異常中止: ${(err as Error).message}`);
      crawlerState.status_text = `執行失敗: ${(err as Error).message}`;
    } finally {
      crawlerState.is_running = false;
    }
  })();

  return true;
}

export function stopBatchMopsCrawler(): void {
  stopRequested = true;
  logMsg('正在請求停止批次更新...');
}

const singleSyncInFlight = new Map<string, Promise<Record<string, unknown>>>();

// 單檔即時同步任務（含 in-flight 去重，避免重複觸發同一標的 MOPS 抓取）
export async function syncSingleStockAllData(stockId: string): Promise<Record<string, unknown>> {
  const sid = stockId.trim();
  const existingPromise = singleSyncInFlight.get(sid);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<Record<string, unknown>> => {
    const beforeCount = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated).length;
    await ensureComprehensiveFinancialHistory(sid, true);

    // 若缺少日行情或月營收則補齊（輕量同步即可補齊當日行情與月營收；若為空資料庫會自動升級 full）
    if (!store.dailyBwibbu.has(sid) || !store.monthlyRevenues.has(sid)) {
      await syncAllTwseData();
    }

    const realReports = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated);
    const reports = realReports.length > 0 ? realReports : getMopsReports(sid);
    const newlyAdded = Math.max(0, realReports.length - beforeCount);
    const valRes = peValuation({ stock_id: sid });

    return {
      stock_id: sid,
      mops_quarters_synced: realReports.length,
      newly_added_quarters: newlyAdded,
      records_count: reports.length,
      has_real_mops: realReports.length > 0,
      valuation: valRes,
      updated_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    };
  })();

  singleSyncInFlight.set(sid, task);
  try {
    return await task;
  } finally {
    singleSyncInFlight.delete(sid);
  }
}
