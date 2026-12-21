import {
  startBackgroundAnnualPriceFiller,
  stopBackgroundAnnualPriceFiller,
} from './backgroundPriceFiller.js';
import { getFilingSeasonStatus, hasCrossedStatutoryDeadlineSince } from './mopsCalendar.js';
import { store, SyncMode, syncTwseData } from './store.js';
import { isYfinanceBlocked } from './yfinanceFallback.js';

export interface SchedulerConfig {
  enabled: boolean;
  post_market_hour: number;
  post_market_minute: number;
  stale_hours: number;
}

interface SchedulerMeta {
  last_run_date: string | null;
  last_run_at: string | null;
  last_run_reason: string | null;
  last_run_mode?: SyncMode | null;
  last_run_ok?: boolean;
  last_run_quote_date?: string | null;
}

const DEFAULT_CONFIG: SchedulerConfig = {
  enabled: true,
  post_market_hour: 15,
  post_market_minute: 15,
  stale_hours: 24,
};

let timerHandle: NodeJS.Timeout | null = null;
let startupTimerHandle: NodeJS.Timeout | null = null;

function getTaipeiParts(now = new Date()): {
  dateStr: string;
  weekday: number; // 0=Sun..6=Sat
  hour: number;
  minute: number;
  isoLike: string;
} {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = parseInt(get('hour'), 10) % 24;
  const minute = parseInt(get('minute'), 10);
  const second = get('second');
  const wdMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    dateStr: `${year}-${month}-${day}`,
    weekday: wdMap[get('weekday')] ?? 1,
    hour,
    minute,
    isoLike: `${year}-${month}-${day} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${second}`,
  };
}

function loadConfig(): SchedulerConfig {
  try {
    const raw = store.db.getMeta('scheduler_config');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SchedulerConfig>;
      return {
        enabled: parsed.enabled ?? DEFAULT_CONFIG.enabled,
        post_market_hour: Number.isFinite(parsed.post_market_hour) ? Number(parsed.post_market_hour) : DEFAULT_CONFIG.post_market_hour,
        post_market_minute: Number.isFinite(parsed.post_market_minute) ? Number(parsed.post_market_minute) : DEFAULT_CONFIG.post_market_minute,
        stale_hours: Number.isFinite(parsed.stale_hours) ? Number(parsed.stale_hours) : DEFAULT_CONFIG.stale_hours,
      };
    }
  } catch {
    // fallback to default
  }
  return { ...DEFAULT_CONFIG };
}

function loadMeta(): SchedulerMeta {
  try {
    const raw = store.db.getMeta('scheduler_last_run');
    if (raw) return JSON.parse(raw) as SchedulerMeta;
  } catch {
    // ignore
  }
  return { last_run_date: null, last_run_at: null, last_run_reason: null };
}

function saveMeta(meta: SchedulerMeta): void {
  try {
    store.db.setMeta('scheduler_last_run', JSON.stringify(meta));
  } catch {
    // ignore non-fatal
  }
}

export function updateSchedulerConfig(patch: Partial<SchedulerConfig>): SchedulerConfig {
  const cur = loadConfig();
  const next: SchedulerConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    post_market_hour:
      patch.post_market_hour !== undefined
        ? Math.min(23, Math.max(0, Number(patch.post_market_hour)))
        : cur.post_market_hour,
    post_market_minute:
      patch.post_market_minute !== undefined
        ? Math.min(59, Math.max(0, Number(patch.post_market_minute)))
        : cur.post_market_minute,
    stale_hours:
      patch.stale_hours !== undefined
        ? Math.min(168, Math.max(1, Number(patch.stale_hours)))
        : cur.stale_hours,
  };
  store.db.setMeta('scheduler_config', JSON.stringify(next));
  return next;
}

function getNextScheduledWindow(cfg: SchedulerConfig): string {
  const tp = getTaipeiParts();
  const afterWindow =
    tp.hour > cfg.post_market_hour ||
    (tp.hour === cfg.post_market_hour && tp.minute >= cfg.post_market_minute);
  const timeStr = `${String(cfg.post_market_hour).padStart(2, '0')}:${String(cfg.post_market_minute).padStart(2, '0')} (台北時間)`;
  if (tp.weekday >= 1 && tp.weekday <= 5 && !afterWindow) {
    return `今日 ${tp.dateStr} ${timeStr}`;
  }
  return `下一個交易日 ${timeStr}`;
}

export function decideScheduledSyncMode(
  lastFullSyncTime: string,
  nowMs = Date.now(),
  fullSyncIntervalDays?: number,
  hasEmptyCore = false
): SyncMode {
  if (hasEmptyCore || !lastFullSyncTime || lastFullSyncTime === '從未同步') {
    return 'full';
  }
  const parsedMs = Date.parse(lastFullSyncTime.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(parsedMs)) return 'full';

  if (hasCrossedStatutoryDeadlineSince(parsedMs, nowMs)) {
    return 'full';
  }

  const effectiveIntervalDays =
    typeof fullSyncIntervalDays === 'number' && Number.isFinite(fullSyncIntervalDays)
      ? fullSyncIntervalDays
      : getFilingSeasonStatus(new Date(nowMs)).recommended_full_sync_interval_days;

  const ageDays = (nowMs - parsedMs) / (1000 * 60 * 60 * 24);
  return ageDays >= effectiveIntervalDays ? 'full' : 'light';
}

export function shouldRecordSchedulerRun(syncResult: Record<string, unknown>): boolean {
  return Boolean(syncResult.critical_quote_ok);
}

export function getSchedulerStatus(): Record<string, unknown> {
  const cfg = loadConfig();
  const meta = loadMeta();
  const tp = getTaipeiParts();
  const season = getFilingSeasonStatus();
  return {
    enabled: cfg.enabled,
    post_market_hour: cfg.post_market_hour,
    post_market_minute: cfg.post_market_minute,
    post_market_time: `${String(cfg.post_market_hour).padStart(2, '0')}:${String(cfg.post_market_minute).padStart(2, '0')}`,
    stale_hours: cfg.stale_hours,
    taipei_now: tp.isoLike,
    next_scheduled_window: cfg.enabled ? getNextScheduledWindow(cfg) : '已停用',
    last_scheduled_run_at: meta.last_run_at,
    last_run_reason: meta.last_run_reason,
    last_run_mode: meta.last_run_mode ?? null,
    last_run_ok: meta.last_run_ok ?? null,
    last_quote_date: store.lastQuoteDate || store.refreshLastQuoteDate(),
    last_sync_time: store.lastSyncTime,
    last_full_sync_time: store.lastFullSyncTime,
    is_syncing: store.isSyncing,
    filing_season: season,
  };
}

/**
 * 評估並執行排程分層同步：
 * 1. force=true 手動觸發（預設輕量即時同步，可指定 mode='full'）
 * 2. 台北時間週一～週五已過盤後時間窗（預設 15:15）且當日尚未成功完成同步
 * 3. distance(now, store.lastSyncTime [UTC]) >= stale_hours
 * 若全市場完整同步超過 7 天未執行則自動升級為 full；日常盤後則執行 light（數秒內完成）。
 * 僅當關鍵日行情同步成功（critical_quote_ok=true）才標記當日排程完成，否則保留於下次週期自動重試。
 */
export async function evaluateAndRunScheduledSync(
  force = false,
  requestedMode?: SyncMode
): Promise<{ triggered: boolean; reason: string; sync_mode?: SyncMode; critical_quote_ok?: boolean }> {
  const cfg = loadConfig();
  if (!force && !cfg.enabled) {
    return { triggered: false, reason: 'scheduler_disabled' };
  }
  if (store.isSyncing) {
    return { triggered: false, reason: 'already_syncing' };
  }

  const tp = getTaipeiParts();
  const meta = loadMeta();
  let reason = '';

  if (force) {
    reason = 'manual_scheduler_trigger';
  } else {
    const isWeekday = tp.weekday >= 1 && tp.weekday <= 5;
    const pastWindow =
      tp.hour > cfg.post_market_hour ||
      (tp.hour === cfg.post_market_hour && tp.minute >= cfg.post_market_minute);
    const todayDigits = tp.dateStr.replace(/-/g, '');
    const ranTodayOk = meta.last_run_date === tp.dateStr && meta.last_run_ok !== false;
    const quoteMissingToday =
      isWeekday &&
      pastWindow &&
      (!store.lastQuoteDate || store.lastQuoteDate < todayDigits) &&
      meta.last_run_quote_date !== todayDigits;

    if (isWeekday && pastWindow && (!ranTodayOk || (quoteMissingToday && meta.last_run_date !== tp.dateStr))) {
      reason = `post_market_window (${tp.dateStr})`;
    } else {
      const lastSyncMs = store.lastSyncTime && store.lastSyncTime !== '從未同步'
        ? Date.parse(store.lastSyncTime.replace(' ', 'T') + 'Z')
        : 0;
      const ageHours = lastSyncMs > 0 ? (Date.now() - lastSyncMs) / (1000 * 60 * 60) : Infinity;
      if (ageHours >= cfg.stale_hours) {
        reason = `stale_data_refresh (${Number.isFinite(ageHours) ? Math.round(ageHours) + 'h' : 'never_synced'})`;
      }
    }
  }

  if (!reason) {
    return { triggered: false, reason: 'up_to_date' };
  }

  if (!force && isYfinanceBlocked()) {
    return { triggered: false, reason: 'yfinance_cooldown' };
  }

  const syncMode: SyncMode =
    requestedMode ??
    decideScheduledSyncMode(
      store.lastFullSyncTime,
      Date.now(),
      undefined,
      store.companies.size === 0 || store.annualPrices.size === 0
    );

  const seasonInfo = getFilingSeasonStatus();
  console.log(
    `[Scheduler] Triggering background TWSE sync (${reason}, mode=${syncMode}, season=${seasonInfo.season_label})...`
  );
  const result = await syncTwseData(syncMode, { force });
  const ok = shouldRecordSchedulerRun(result);

  if (ok) {
    saveMeta({
      last_run_date: tp.dateStr,
      last_run_at: tp.isoLike,
      last_run_reason: reason,
      last_run_mode: (result.sync_mode as SyncMode) ?? syncMode,
      last_run_ok: true,
      last_run_quote_date: String(result.last_quote_date || ''),
    });
  } else if (!result.twse_unreachable) {
    console.warn(`[Scheduler] Critical quote sync failed during (${reason}); keeping schedule eligible for retry.`);
  }

  return {
    triggered: true,
    reason,
    sync_mode: (result.sync_mode as SyncMode) ?? syncMode,
    critical_quote_ok: ok,
  };
}

export function startAutoSyncScheduler(): void {
  if (timerHandle || startupTimerHandle) return;

  // Non-blocking startup freshness check after 5s
  startupTimerHandle = setTimeout(() => {
    void evaluateAndRunScheduledSync(false).catch((err) => {
      console.warn('[Scheduler] Startup check failed:', (err as Error).message);
    });
  }, 5000);
  startupTimerHandle.unref();

  // Check every 15 minutes for post-market window or stale refresh
  timerHandle = setInterval(() => {
    void evaluateAndRunScheduledSync(false).catch((err) => {
      console.warn('[Scheduler] Periodic check failed:', (err as Error).message);
    });
  }, 15 * 60 * 1000);
  timerHandle.unref();

  // Gently backfill multi-year annual prices in background without blocking daily usage
  startBackgroundAnnualPriceFiller();
}

export function stopAutoSyncScheduler(): void {
  stopBackgroundAnnualPriceFiller();
  if (startupTimerHandle) {
    clearTimeout(startupTimerHandle);
    startupTimerHandle = null;
  }
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
}
