import { TARGET_FETCH_QUARTERS, evaluateStockCompleteness } from './completeness.js';
import { ensureComprehensiveFinancialHistory } from './financialHistoryFetcher.js';
import { syncBatchMopsMonthlyRevenues, syncBatchMopsQuarterlyFinancials } from './mopsBatchFetcher.js';
import { getFilingSeasonStatus } from './mopsCalendar.js';
import { evaluateStockMopsNeed } from './mopsFetcher.js';
import { getScanStatus, runFullMarketScan } from './scanner.js';
import { CompanyRow, getCompanyList, getMopsReports, MopsReportRow, store, syncAllTwseData } from './store.js';
import { isMopsBatchRunning, isScannerWorkflowRunning, setMopsBatchRunning } from './syncCoordinator.js';
import { peValuation } from './valuationEngine.js';

export type WorkflowPhase =
  | 'idle'
  | 'twse_base'
  | 'batch_revenue'
  | 'batch_financials'
  | 'stock_gap_fill'
  | 'local_scan'
  | 'completed'
  | 'aborted'
  | 'failed';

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
  speed_sps: number;
  status_text: string;
  recent_logs: string[];
  scanner_running: boolean;
  auto_scan_after_sync: boolean;
  auto_scan_status: 'idle' | 'running' | 'completed' | 'aborted' | 'failed';
  workflow_phase: WorkflowPhase;
  phase_index: number;
  total_phases: number;
  phase_label: string;
  phase_current: number;
  phase_total: number;
  phase_percent: number;
}

export interface MopsSyncTarget {
  stock_id: string;
  company_name: string;
  market_cap?: number;
  is_watchlist?: boolean;
  needs_sync?: boolean;
  needs_probe?: boolean;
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
  speed_sps: 0.0,
  status_text: '未啟動',
  recent_logs: [],
  scanner_running: false,
  auto_scan_after_sync: false,
  auto_scan_status: 'idle',
  workflow_phase: 'idle',
  phase_index: 0,
  total_phases: 4,
  phase_label: '準備就緒',
  phase_current: 0,
  phase_total: 0,
  phase_percent: 0,
};

let stopRequested = false;
let startedEpochMs = 0;
let gapPhaseStartedEpochMs = 0;
let activeSyncAbort: AbortController | null = null;

function logMsg(msg: string): void {
  const timeStr = new Date().toTimeString().slice(0, 8);
  crawlerState.recent_logs.push(`[${timeStr}] ${msg}`);
  if (crawlerState.recent_logs.length > 60) {
    crawlerState.recent_logs.shift();
  }
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

export function isBatchMopsCrawlerRunning(): boolean {
  return crawlerState.is_running || isMopsBatchRunning();
}

function persistFullSyncCheckpoint(
  status: 'idle' | 'running' | 'completed' | 'aborted' | 'failed',
  extraMessage?: string
): void {
  try {
    store.db.upsertSyncCheckpoint({
      run_key: 'full_market_sync',
      run_id: crawlerState.started_at || '',
      status,
      phase: crawlerState.workflow_phase,
      phase_label: crawlerState.phase_label,
      last_stock_id: crawlerState.current_stock,
      last_stock_name: crawlerState.current_name,
      processed_count: crawlerState.phase_current || crawlerState.current_index,
      total_count: crawlerState.phase_total || crawlerState.total_stocks,
      success_count: crawlerState.success_count,
      error_count: crawlerState.error_count,
      message: extraMessage || crawlerState.status_text,
      started_at: crawlerState.started_at,
      completed_at: crawlerState.completed_at,
    });
    if (status === 'completed' || status === 'aborted' || status === 'failed') {
      store.db.checkpointWal();
    }
  } catch {
    // non-fatal checkpoint guard
  }
}

export function getCrawlerStatus(): CrawlerState {
  const st: CrawlerState = {
    ...crawlerState,
    scanner_running: isScannerWorkflowRunning(),
    recent_logs: [...crawlerState.recent_logs],
  };
  if (st.is_running && startedEpochMs > 0) {
    const elapsed = (Date.now() - startedEpochMs) / 1000;
    st.elapsed_seconds = round1(elapsed);
    if (st.workflow_phase === 'stock_gap_fill' && gapPhaseStartedEpochMs > 0 && st.phase_current > 0) {
      const gapElapsed = (Date.now() - gapPhaseStartedEpochMs) / 1000;
      if (gapElapsed > 0.3) {
        st.speed_sps = Math.round((st.phase_current / gapElapsed) * 100) / 100;
      }
    } else if (st.current_index > 0 && elapsed > 0.5) {
      st.speed_sps = Math.round((st.current_index / elapsed) * 100) / 100;
    }
  }
  return st;
}

/**
 * 建立資料同步優先佇列：
 * 0. 自選清單：尚未達完整標準（或有逾期未補財報）之標的（最高優先）
 * 1. 自選清單：處於申報視窗之標的
 * 2. 自選清單：已完整標的
 * 3. 全市場：尚未達完整標準之標的（依市值降冪，權值股優先）
 * 4. 全市場：處於申報視窗可試抓者（依市值降冪）
 * 5. 全市場：已完整且最新
 */
export function buildMopsSyncQueue(
  targets: Array<{ stock_id: string; company_name: string; market_cap?: number }>,
  opts: {
    watchlistIds?: Set<string>;
    mopsReportsByStock?: Map<string, MopsReportRow[]>;
    companiesByStock?: Map<string, Partial<CompanyRow>>;
    targetQuarters?: number;
    now?: Date;
    checkFullCompleteness?: boolean;
  } = {}
): MopsSyncTarget[] {
  const watchlistIds = opts.watchlistIds ?? new Set<string>();
  const reportsMap = opts.mopsReportsByStock ?? store.mopsReports;
  const companiesMap = opts.companiesByStock ?? store.companies;
  const targetQuarters = opts.targetQuarters ?? TARGET_FETCH_QUARTERS;
  const now = opts.now ?? new Date();
  const checkFullCompleteness = Boolean(opts.checkFullCompleteness);

  const annotated: MopsSyncTarget[] = targets.map((t) => {
    const reports = reportsMap.get(t.stock_id) ?? [];
    const comp = companiesMap.get(t.stock_id) ?? null;
    const need = evaluateStockMopsNeed(t.stock_id, reports, targetQuarters, now, comp);
    const fullCheck = checkFullCompleteness ? evaluateStockCompleteness(t.stock_id, now) : null;
    const needsSync = fullCheck
      ? !fullCheck.complete || need.needs_overdue_sync
      : need.needs_overdue_sync;
    return {
      stock_id: t.stock_id,
      company_name: t.company_name,
      market_cap: Number.isFinite(t.market_cap) ? Number(t.market_cap) : 0,
      is_watchlist: watchlistIds.has(t.stock_id),
      needs_sync: needsSync,
      needs_probe: need.needs_in_window_probe,
    };
  });

  const priorityRank = (item: MopsSyncTarget): number => {
    if (item.is_watchlist && item.needs_sync) return 0;
    if (item.is_watchlist && item.needs_probe) return 1;
    if (item.is_watchlist) return 2;
    if (item.needs_sync) return 3;
    if (item.needs_probe) return 4;
    return 5;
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
  activeSyncAbort = new AbortController();
  startedEpochMs = Date.now();
  gapPhaseStartedEpochMs = 0;
  setMopsBatchRunning(true);
  const workerCount = Math.min(2, Math.max(1, Number(opts.concurrency ?? 2)));
  const shouldAutoScan = Boolean(opts.auto_scan_after_sync);
  const isTargetedSubset = Boolean(opts.stock_ids?.length && opts.stock_ids.length <= 20);
  const totalPhases = isTargetedSubset ? (shouldAutoScan ? 2 : 1) : shouldAutoScan ? 5 : 4;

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
    speed_sps: 0.0,
    status_text: '正在準備整批同步（市場行情、月營收與季度財報）...',
    recent_logs: [],
    scanner_running: false,
    auto_scan_after_sync: shouldAutoScan,
    auto_scan_status: 'idle',
    workflow_phase: isTargetedSubset ? 'stock_gap_fill' : 'twse_base',
    phase_index: 1,
    total_phases: totalPhases,
    phase_label: isTargetedSubset ? '逐股補齊檢核' : 'TWSE 基礎表',
    phase_current: 0,
    phase_total: 0,
    phase_percent: 0,
  });
  persistFullSyncCheckpoint('running', crawlerState.status_text);

  void (async () => {
    logMsg(
      isTargetedSubset
        ? `指定標的同步啟動（共 ${opts.stock_ids?.length ?? 0} 檔 · 併發度 ${workerCount}）`
        : `全市場整批同步啟動（月營收 + 季度財報 + 缺漏股價補齊${
            shouldAutoScan ? ' · 完成後重算市場掃描' : ''
          }）`
    );
    let completedCleanly = false;
    try {
      if (!isTargetedSubset) {
        // Phase 1: TWSE market base tables
        crawlerState.workflow_phase = 'twse_base';
        crawlerState.phase_index = 1;
        crawlerState.phase_label = 'TWSE 基礎行情';
        crawlerState.phase_current = 0;
        crawlerState.phase_total = 1;
        crawlerState.phase_percent = 10;

        if (opts.sync_twse_first !== false) {
          logMsg(`【步驟 1/${totalPhases}】同步 TWSE 全市場基礎資料與批量股價...`);
          crawlerState.status_text = `【步驟 1/${totalPhases}】正在同步 TWSE 公司資料與 yfinance 批量股價...`;
          let lastLoggedChunk = 0;
          const twseRes = await syncAllTwseData({
            waitForExisting: true,
            signal: activeSyncAbort.signal,
            onPriceProgress: (info) => {
              const totalChunks = Math.max(1, info.totalChunks || 1);
              const chunkIdx = Math.max(1, Math.min(totalChunks, info.chunkIndex || 1));
              const chunkPct = round1((chunkIdx / totalChunks) * 100);
              crawlerState.phase_current = chunkIdx;
              crawlerState.phase_total = totalChunks;
              crawlerState.phase_percent = chunkPct;
              crawlerState.percent = round1(5 * (chunkIdx / totalChunks));
              crawlerState.current_stock = info.lastStockId || '';
              crawlerState.current_name =
                info.phase === 'unified'
                  ? 'yfinance 整合股價'
                  : info.phase === 'annual'
                  ? 'yfinance 年度股價'
                  : 'yfinance 最新股價';
              crawlerState.status_text = `【步驟 1/${totalPhases}】yfinance 批量寫入股價 第 ${chunkIdx}/${totalChunks} 批（已處理 ${info.processed}/${info.total} 檔）`;
              if (chunkIdx !== lastLoggedChunk && (chunkIdx === 1 || chunkIdx === totalChunks || chunkIdx % 2 === 0)) {
                lastLoggedChunk = chunkIdx;
                logMsg(
                  `【步驟 1/${totalPhases}】股價批次 ${chunkIdx}/${totalChunks} 已寫入 SQLite（${info.processed}/${info.total} 檔）`
                );
              }
            },
          });
          if (!stopRequested) {
            const twseErrors = Array.isArray(twseRes.errors) ? twseRes.errors.map(String) : [];
            if (twseRes.waited_for_existing) {
              logMsg(`【步驟 1/${totalPhases}】已等待前次背景同步完成並接續。`);
            }
            if (twseRes.skipped) {
              logMsg(`【步驟 1/${totalPhases}】警告：TWSE 同步被略過（${twseErrors.join('；') || '已有同步執行中'}）。`);
            } else if (!twseRes.critical_quote_ok) {
              logMsg(`【步驟 1/${totalPhases}】警告：日行情未更新成功${twseErrors.length ? `（${twseErrors.join('；')}）` : ''}。`);
            } else if (twseErrors.length > 0) {
              logMsg(`【步驟 1/${totalPhases}】TWSE 基礎資料已保存（${twseErrors.length} 項次要項目失敗）。`);
            } else {
              logMsg(
                `【步驟 1/${totalPhases}】TWSE 全市場基礎資料已更新（基準日 ${String(
                  twseRes.last_quote_date || '最新'
                )} · 上市公司 ${String(twseRes.companies_count ?? 0)} 檔）。`
              );
            }
          }
        }
        if (stopRequested) {
          crawlerState.workflow_phase = 'aborted';
          logMsg('收到使用者中斷指令，停止更新（已寫入批次股價皆已保存）。');
          crawlerState.status_text = '已手動中斷（已同步股價已保存）';
          persistFullSyncCheckpoint('aborted');
          return;
        }
        if (crawlerState.phase_total <= 1) {
          crawlerState.phase_current = 1;
        } else {
          crawlerState.phase_current = crawlerState.phase_total;
        }
        crawlerState.phase_percent = 100;
        crawlerState.percent = 5.0;

        if (stopRequested) {
          crawlerState.workflow_phase = 'aborted';
          logMsg('收到使用者中斷指令，停止更新。');
          crawlerState.status_text = '已手動中斷（TWSE 基礎資料已保存）';
          return;
        }

        // Phase 2: Batch Monthly Revenues by month (t21sc03 domestic + KY)
        crawlerState.workflow_phase = 'batch_revenue';
        crawlerState.phase_index = 2;
        crawlerState.phase_label = '整批月營收 (36M)';
        crawlerState.phase_current = 0;
        crawlerState.phase_total = 36;
        crawlerState.phase_percent = 0;
        crawlerState.status_text = `【步驟 2/${totalPhases}】正在整批下載 MOPS 近 36 個月全市場月營收...`;
        logMsg(`【步驟 2/${totalPhases}】啟動依「月份」整批抓取全市場月營收（跳過已完整歷史月份）...`);

        const revRes = await syncBatchMopsMonthlyRevenues({
          months: 36,
          concurrency: 3,
          isCancelled: () => stopRequested,
          onProgress: (ev) => {
            const pPct = ev.total > 0 ? round1((ev.current / ev.total) * 100) : 100;
            crawlerState.phase_current = ev.current;
            crawlerState.phase_total = ev.total;
            crawlerState.phase_percent = pPct;
            crawlerState.percent = round1(5 + 23 * (ev.total > 0 ? ev.current / ev.total : 1));
            crawlerState.current_stock = '';
            crawlerState.current_name = ev.label;
            crawlerState.status_text = `【步驟 2/${totalPhases}】整批寫入月營收 ${ev.current}/${ev.total} · ${ev.label}`;
          },
        });
        logMsg(
          `【步驟 2/${totalPhases}】整批月營收完成並已持久化（抓取 ${revRes.fetchedMonths} 個月 · 已齊跳過 ${revRes.skippedMonths} 個月 · 寫入 ${revRes.committedRows} 筆）。`
        );
        crawlerState.percent = 28.0;
        crawlerState.phase_percent = 100;

        if (stopRequested) {
          crawlerState.workflow_phase = 'aborted';
          logMsg('收到使用者中斷指令，已同步月營收皆已保存。');
          crawlerState.status_text = '已手動中斷（已抓取月營收已保存）';
          return;
        }

        // Phase 3: Batch Quarterly Three Statements by quarter (ajax_t163sb04 / 05 / 20)
        crawlerState.workflow_phase = 'batch_financials';
        crawlerState.phase_index = 3;
        crawlerState.phase_label = '整批三大財報 (20Q)';
        crawlerState.phase_current = 0;
        crawlerState.phase_total = 20;
        crawlerState.phase_percent = 0;
        crawlerState.status_text = `【步驟 3/${totalPhases}】正在依季度整批抓取 MOPS 全市場三大財報彙總表（損益／資產負債／現金流）...`;
        logMsg(`【步驟 3/${totalPhases}】啟動依「季度」整批抓取近 20 季全市場三大報表彙總...`);

        const finRes = await syncBatchMopsQuarterlyFinancials({
          quarters: 20,
          isCancelled: () => stopRequested,
          onProgress: (ev) => {
            const pPct = ev.total > 0 ? round1((ev.current / ev.total) * 100) : 100;
            crawlerState.phase_current = ev.current;
            crawlerState.phase_total = ev.total;
            crawlerState.phase_percent = pPct;
            crawlerState.percent = round1(28 + 44 * (ev.total > 0 ? ev.current / ev.total : 1));
            crawlerState.new_quarters_count = ev.committedRows;
            crawlerState.current_stock = '';
            crawlerState.current_name = ev.label;
            crawlerState.status_text = `【步驟 3/${totalPhases}】整批寫入季度財報 ${ev.current}/${ev.total} · ${ev.label}`;
          },
        });
        crawlerState.new_quarters_count = finRes.committedRows;
        logMsg(
          `【步驟 3/${totalPhases}】整批三大財報完成並已持久化（抓取 ${finRes.fetchedQuarters} 季 · 已齊跳過 ${finRes.skippedQuarters} 季 · 寫入 ${finRes.committedRows} 筆季報）。`
        );
        crawlerState.percent = 72.0;
        crawlerState.phase_percent = 100;

        if (stopRequested) {
          crawlerState.workflow_phase = 'aborted';
          logMsg('收到使用者中斷指令，已抓取三大財報皆已保存。');
          crawlerState.status_text = '已手動中斷（已抓取財報已保存）';
          return;
        }
      }

      // Phase 4 (or Phase 1 for targeted subset): Residual missing stock repair (yfinance annual price + edge missing quarters)
      const gapPhaseIdx = isTargetedSubset ? 1 : 4;
      const gapStartPct = isTargetedSubset ? 0 : 72;
      const gapEndPct = shouldAutoScan ? (isTargetedSubset ? 88 : 92) : 100;
      const gapWeight = gapEndPct - gapStartPct;

      crawlerState.workflow_phase = 'stock_gap_fill';
      crawlerState.phase_index = gapPhaseIdx;
      crawlerState.phase_label = '缺漏股價與明細補齊';
      gapPhaseStartedEpochMs = Date.now();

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

      const now = new Date();
      const seasonStatus = getFilingSeasonStatus(now);
      const watchlistIds = new Set(store.db.getWatchlist().map((w) => w.stock_id));
      const targets = buildMopsSyncQueue(rawTargets, {
        watchlistIds,
        targetQuarters: TARGET_FETCH_QUARTERS,
        now,
        checkFullCompleteness: true,
      });
      const total = targets.length;
      const residualTargets = targets.filter((t) => t.needs_sync || t.needs_probe);
      const readyCount = total - residualTargets.length;
      const needSyncCount = targets.filter((t) => t.needs_sync).length;
      const probeCount = targets.filter((t) => !t.needs_sync && t.needs_probe).length;

      crawlerState.total_stocks = total;
      crawlerState.current_index = readyCount;
      crawlerState.success_count = readyCount;
      crawlerState.phase_current = 0;
      crawlerState.phase_total = residualTargets.length;
      crawlerState.phase_percent = residualTargets.length === 0 ? 100 : 0;

      logMsg(
        `【步驟 ${gapPhaseIdx}/${totalPhases}】${seasonStatus.season_label} · 整批寫入後全市場 ${total} 檔已達標 ${readyCount} 檔（待補歷史股價/餘缺 ${needSyncCount} 檔 · 視窗試抓 ${probeCount} 檔）`
      );

      if (residualTargets.length === 0) {
        crawlerState.current_index = total;
        crawlerState.success_count = total;
        crawlerState.phase_percent = 100;
        crawlerState.percent = gapEndPct;
        logMsg(`【步驟 ${gapPhaseIdx}/${totalPhases}】全市場 ${total} 檔皆已達完整掃描標準，無需額外逐股補抓。`);
        completedCleanly = true;
        if (!shouldAutoScan) {
          crawlerState.workflow_phase = 'completed';
          crawlerState.status_text = '完整同步完成（資料已達掃描完整標準）';
          crawlerState.completed_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
        }
      } else {
        crawlerState.status_text = `【步驟 ${gapPhaseIdx}/${totalPhases}】正在補齊剩餘 ${residualTargets.length} 檔年度股價與零星季報...`;

        let cursor = 0;
        const totalResidual = residualTargets.length;
        let residualRepaired = 0;

        const worker = async () => {
          while (!stopRequested) {
            const idx = cursor;
            cursor += 1;
            if (idx >= totalResidual) break;

            const item = residualTargets[idx];
            crawlerState.current_stock = item.stock_id;
            crawlerState.current_name = item.company_name;

            try {
              const res = await ensureComprehensiveFinancialHistory(item.stock_id, false, {
                includeShareholding: false,
                batchMode: true,
              });
              crawlerState.new_quarters_count += res.newlyAddedQuarters;
              const afterCheck = evaluateStockCompleteness(item.stock_id);
              if (afterCheck.complete || res.newlyAddedQuarters > 0) {
                crawlerState.success_count += 1;
                residualRepaired += 1;
              } else {
                crawlerState.error_count += 1;
                logMsg(`[仍缺漏] ${item.stock_id} ${item.company_name}：${afterCheck.missing_fields.join('、')}`);
              }
            } catch (err) {
              crawlerState.error_count += 1;
              logMsg(`[補齊失敗] ${item.stock_id} ${item.company_name}：${(err as Error).message}`);
            }

            crawlerState.current_index += 1;
            crawlerState.phase_current += 1;
            const pPct = round1((crawlerState.phase_current / totalResidual) * 100);
            crawlerState.phase_percent = pPct;
            crawlerState.percent = round1(gapStartPct + gapWeight * (crawlerState.phase_current / totalResidual));
            crawlerState.status_text = `【步驟 ${gapPhaseIdx}/${totalPhases}】補齊剩餘缺漏 (${crawlerState.phase_current}/${totalResidual}) · ${item.stock_id} ${item.company_name}`;

            if (crawlerState.phase_current % 10 === 0 || crawlerState.phase_current === totalResidual) {
              persistFullSyncCheckpoint('running');
            }
            if (crawlerState.phase_current % 25 === 0 || crawlerState.phase_current === totalResidual) {
              const progressNote = `餘缺補齊進度 ${crawlerState.phase_current}/${totalResidual}（全市場累計達標 ${crawlerState.success_count}/${total} · 尚缺 ${crawlerState.error_count} 檔）`;
              logMsg(progressNote);
              console.log(`[DataSync] ${progressNote}`);
            }
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => worker()));

        if (stopRequested) {
          crawlerState.workflow_phase = 'aborted';
          logMsg(`收到中斷指令，已停止（已補齊資料皆已保存）。`);
          crawlerState.status_text = '已手動中斷（已同步部分已保存）';
          persistFullSyncCheckpoint('aborted');
        } else {
          logMsg(
            `全市場同步完成！總達標/更新: ${crawlerState.success_count}/${total} 檔（餘缺補齊: ${residualRepaired} 檔），新股/異常仍缺: ${crawlerState.error_count} 檔`
          );
          completedCleanly = true;
          crawlerState.percent = gapEndPct;
          crawlerState.phase_percent = 100;
          if (!shouldAutoScan) {
            crawlerState.workflow_phase = 'completed';
            crawlerState.status_text = '全市場資料同步完成';
            crawlerState.completed_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
            persistFullSyncCheckpoint('completed');
          }
        }
      }
    } catch (err) {
      if (stopRequested) {
        crawlerState.workflow_phase = 'aborted';
        logMsg('收到使用者中斷指令，已停止更新（已寫入資料皆已保存）。');
        crawlerState.status_text = '已手動中斷（已同步部分已保存）';
        persistFullSyncCheckpoint('aborted');
      } else {
        crawlerState.workflow_phase = 'failed';
        logMsg(`批次更新異常中止: ${(err as Error).message}`);
        crawlerState.status_text = `執行失敗: ${(err as Error).message}`;
        persistFullSyncCheckpoint('failed');
      }
    } finally {
      activeSyncAbort = null;
      setMopsBatchRunning(false);
    }

    if (completedCleanly && shouldAutoScan && !stopRequested) {
      const scanPhaseIdx = totalPhases;
      const scanStartPct = isTargetedSubset ? 88 : 92;
      crawlerState.workflow_phase = 'local_scan';
      crawlerState.phase_index = scanPhaseIdx;
      crawlerState.phase_label = '市場掃描';
      crawlerState.phase_current = 0;
      crawlerState.phase_total = crawlerState.total_stocks || 0;
      crawlerState.phase_percent = 0;
      crawlerState.auto_scan_status = 'running';
      crawlerState.status_text = `【步驟 ${scanPhaseIdx}/${totalPhases}】正在重算全市場掃描排行...`;
      logMsg(`【步驟 ${scanPhaseIdx}/${totalPhases}】開始市場掃描計算與排序...`);

      const mirrorTimer = setInterval(() => {
        const s = getScanStatus();
        if (s.is_scanning) {
          const sPct = typeof s.percent === 'number' ? s.percent : 0;
          crawlerState.phase_current = s.current || 0;
          crawlerState.phase_total = s.total || crawlerState.total_stocks || 0;
          crawlerState.phase_percent = round1(sPct);
          crawlerState.percent = round1(scanStartPct + ((100 - scanStartPct) * sPct) / 100);
          crawlerState.current_stock = s.current_stock || '';
          crawlerState.current_name = s.current_name || '';
          if (s.status_text) {
            crawlerState.status_text = `【步驟 ${scanPhaseIdx}/${totalPhases}】${s.status_text}`;
          }
        }
      }, 200);

      try {
        const scanRes = await runFullMarketScan({
          include_pb: Boolean(opts.include_pb),
        });
        clearInterval(mirrorTimer);
        if (scanRes.aborted) {
          crawlerState.auto_scan_status = 'aborted';
          crawlerState.workflow_phase = 'failed';
          logMsg(`【步驟 ${scanPhaseIdx}/${totalPhases}】市場掃描中止：${scanRes.abort_reason || scanRes.error_code || '未知原因'}`);
          crawlerState.status_text = '同步完成，但市場掃描失敗';
        } else {
          crawlerState.auto_scan_status = 'completed';
          crawlerState.workflow_phase = 'completed';
          crawlerState.phase_percent = 100;
          crawlerState.percent = 100.0;
          logMsg(
            `【步驟 ${scanPhaseIdx}/${totalPhases}】市場掃描完成（完整 ${scanRes.complete_count}/${scanRes.total_scanned} 檔 · 符合 ${scanRes.total_passed} 檔 · 缺漏 ${scanRes.missing_count} 檔）`
          );
          crawlerState.status_text = '完整同步＋市場掃描完成';
        }
      } catch (scanErr) {
        clearInterval(mirrorTimer);
        crawlerState.auto_scan_status = 'failed';
        crawlerState.workflow_phase = 'failed';
        logMsg(`【步驟 ${scanPhaseIdx}/${totalPhases}】市場掃描失敗：${(scanErr as Error).message}`);
        crawlerState.status_text = '同步完成，但市場掃描失敗';
      }
      crawlerState.completed_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
      persistFullSyncCheckpoint(
        crawlerState.workflow_phase === 'completed' ? 'completed' : 'failed'
      );
    }

    try {
      store.db.scheduleTextSnapshotExport(1500);
    } catch (snapErr) {
      console.warn('[DB Snapshot] Post-batch schedule warning:', (snapErr as Error).message);
    }

    crawlerState.is_running = false;
  })();

  return { started: true };
}

export function stopBatchMopsCrawler(): void {
  stopRequested = true;
  if (activeSyncAbort && !activeSyncAbort.signal.aborted) {
    activeSyncAbort.abort();
  }
  logMsg('正在請求停止批次更新...');
}

const singleSyncInFlight = new Map<string, Promise<Record<string, unknown>>>();

// 單檔即時同步任務（含 in-flight 去重，供個股估值頁使用）
export async function syncSingleStockAllData(stockId: string): Promise<Record<string, unknown>> {
  const sid = stockId.trim();
  const existingPromise = singleSyncInFlight.get(sid);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<Record<string, unknown>> => {
    const beforeCount = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated).length;
    await ensureComprehensiveFinancialHistory(sid, true);

    if (!store.dailyBwibbu.has(sid) || !store.monthlyRevenues.has(sid)) {
      await syncAllTwseData();
    }

    const realReports = (store.mopsReports.get(sid) ?? []).filter((r) => !r.is_estimated);
    const reports = realReports.length > 0 ? realReports : getMopsReports(sid);
    const newlyAdded = Math.max(0, realReports.length - beforeCount);
    const valRes = peValuation({ stock_id: sid });
    store.db.checkpointWal();

    return {
      stock_id: sid,
      mops_quarters_synced: realReports.length,
      newly_added_quarters: newlyAdded,
      records_count: reports.length,
      has_real_mops: realReports.length > 0,
      completeness: evaluateStockCompleteness(sid),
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
