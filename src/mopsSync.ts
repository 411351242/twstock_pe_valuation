import { ensureComprehensiveFinancialHistory } from './financialHistoryFetcher.js';
import { fetchMopsHistoryForStock, hasFreshLatestMopsQuarter } from './mopsFetcher.js';
import { runFullMarketScan } from './scanner.js';
import { getCompanyList, getMopsReports, MopsReportRow, store, syncAllTwseData } from './store.js';
import { isMopsBatchRunning, isScannerWorkflowRunning, setMopsBatchRunning } from './syncCoordinator.js';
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
  scanner_running: boolean;
  auto_scan_after_sync: boolean;
  auto_scan_status: 'idle' | 'running' | 'completed' | 'aborted' | 'failed';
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
  scanner_running: false,
  auto_scan_after_sync: false,
  auto_scan_status: 'idle',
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

export function isBatchMopsCrawlerRunning(): boolean {
  return crawlerState.is_running || isMopsBatchRunning();
}

export function getCrawlerStatus(): CrawlerState {
  const st: CrawlerState = {
    ...crawlerState,
    scanner_running: isScannerWorkflowRunning(),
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
  auto_scan_after_sync?: boolean;
  include_pb?: boolean;
}): { started: boolean; conflict?: 'sync' | 'scan'; message?: string } {
  if (crawlerState.is_running || isMopsBatchRunning()) {
    return {
      started: false,
      conflict: 'sync',
      message: '完整同步已在執行中，請勿重複啟動',
    };
  }
  if (isScannerWorkflowRunning()) {
    return {
      started: false,
      conflict: 'scan',
      message: '市場掃描執行中，請待掃描完成後再啟動完整同步',
    };
  }

  stopRequested = false;
  startedEpochMs = Date.now();
  setMopsBatchRunning(true);
  const workerCount = Math.min(4, Math.max(1, Number(opts.concurrency ?? 3)));
  const shouldAutoScan = Boolean(opts.auto_scan_after_sync);
  const totalSteps = shouldAutoScan ? 3 : 2;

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
    status_text: '正在準備完整同步＋補齊財報...',
    recent_logs: [],
    scanner_running: false,
    auto_scan_after_sync: shouldAutoScan,
    auto_scan_status: 'idle',
  });

  void (async () => {
    logMsg(`完整同步＋補齊財報啟動（併發度: ${workerCount}${shouldAutoScan ? ' · 完成後自動重算市場掃描' : ''}）...`);
    let completedCleanly = false;
    try {
      if (opts.sync_twse_first !== false && !opts.stock_ids?.length) {
        logMsg(`【步驟 1/${totalSteps}】等待／執行 TWSE 完整市場同步（基本資料/股價/月營收/季報/股利/年價）...`);
        crawlerState.status_text = `【步驟 1/${totalSteps}】正在執行 TWSE 完整市場同步...`;
        const twseRes = await syncAllTwseData({ waitForExisting: true });
        const twseErrors = Array.isArray(twseRes.errors) ? twseRes.errors.map(String) : [];
        if (twseRes.waited_for_existing) {
          logMsg(`【步驟 1/${totalSteps}】已等待前次背景同步完成並接續。`);
        }
        if (twseRes.skipped) {
          logMsg(`【步驟 1/${totalSteps}】警告：TWSE 同步被略過（${twseErrors.join('；') || '已有同步執行中'}）。`);
        } else if (!twseRes.critical_quote_ok) {
          logMsg(`【步驟 1/${totalSteps}】警告：關鍵日行情未更新成功${twseErrors.length ? `（${twseErrors.join('；')}）` : ''}。`);
        } else if (twseErrors.length > 0) {
          logMsg(`【步驟 1/${totalSteps}】TWSE 完整同步完成，但有 ${twseErrors.length} 項部分失敗（${twseErrors.slice(0, 2).join('；')}）。`);
        } else {
          logMsg(`【步驟 1/${totalSteps}】TWSE 完整市場數據已更新成功（基準日 ${String(twseRes.last_quote_date || '最新')}）。`);
        }
      }

      if (stopRequested) {
        logMsg('收到使用者中斷指令，停止更新。');
        crawlerState.status_text = '已手動中斷';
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
        `【步驟 2/${totalSteps}】優先佇列排序完成：共 ${total} 檔（自選優先 ${watchlistIds.size} 檔 · 待補最新季報 ${needSyncCount} 檔 · 已最新略過 ${freshCount} 檔）`
      );
      crawlerState.status_text = `【步驟 2/${totalSteps}】開始檢查/補齊 ${total} 檔標的 MOPS 季報...`;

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
          `MOPS 季報補齊完成！成功: ${crawlerState.success_count} 檔（略過已最新: ${skippedFresh} 檔），缺漏/失敗: ${crawlerState.error_count} 檔，新增季報: ${crawlerState.new_quarters_count} 季`
        );
        completedCleanly = true;
        crawlerState.percent = 100.0;
        if (!shouldAutoScan) {
          crawlerState.status_text = '完整同步＋補齊財報完成';
          crawlerState.completed_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
        }
      }
    } catch (err) {
      logMsg(`批次更新異常中止: ${(err as Error).message}`);
      crawlerState.status_text = `執行失敗: ${(err as Error).message}`;
    } finally {
      setMopsBatchRunning(false);
    }

    if (completedCleanly && shouldAutoScan && !stopRequested) {
      crawlerState.auto_scan_status = 'running';
      crawlerState.status_text = `【步驟 3/3】正在自動重算全市場掃描排行...`;
      logMsg('【步驟 3/3】資料已更新，開始自動重算全市場掃描排行...');
      try {
        const scanRes = await runFullMarketScan({
          include_pb: Boolean(opts.include_pb),
          force: false,
        });
        if (scanRes.aborted) {
          crawlerState.auto_scan_status = 'aborted';
          logMsg(`【步驟 3/3】自動市場掃描中止並回滾：${scanRes.abort_reason || scanRes.error_code || '未知原因'}`);
          crawlerState.status_text = '同步完成，但自動市場掃描已中止';
        } else {
          crawlerState.auto_scan_status = 'completed';
          logMsg(`【步驟 3/3】自動市場掃描完成（共 ${scanRes.total_scanned} 檔 · 符合 ${scanRes.total_passed} 檔 · ${scanRes.cache_hit ? '快取' : '重算'}）`);
          crawlerState.status_text = '完整同步＋自動市場掃描完成';
        }
      } catch (scanErr) {
        crawlerState.auto_scan_status = 'failed';
        logMsg(`【步驟 3/3】自動市場掃描失敗：${(scanErr as Error).message}`);
        crawlerState.status_text = '同步完成，但自動市場掃描失敗';
      }
      crawlerState.completed_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
    }

    crawlerState.is_running = false;
  })();

  return { started: true };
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
