import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { AnnualPriceRow } from './store.js';

const execFileAsync = promisify(execFile);

export interface YfinanceAvailability {
  available: boolean;
  python_bin: string | null;
  version: string | null;
  reason: string;
  checked_at: string;
}

export interface YfinanceLatestPriceRow {
  stock_id: string;
  date: string;
  close_price: number;
  adj_close?: number;
  trade_volume: number;
}

export interface YfinanceUnifiedPriceRow {
  stock_id: string;
  latest: YfinanceLatestPriceRow | null;
  annual: AnnualPriceRow[];
}

export interface YfinanceBatchMeta {
  completedIds: string[];
  missingIds: string[];
  lastStockId: string;
  chunkIndex: number;
  totalChunks: number;
}

export interface YfinanceBatchResult<T> {
  rowsByStock: Map<string, T>;
  missingIds: string[];
  completedIds: string[];
  skippedIds: string[];
  lastStockId: string;
  available: boolean;
  rateLimited: boolean;
  timedOut: boolean;
  aborted?: boolean;
  error?: string;
}

export interface YfinanceBatchOptions<T> {
  batchSize?: number;
  retries?: number;
  batchTimeoutMs?: number;
  /** Optional total ceiling in ms (0 or undefined = no forced cutoff, let single Python process finish all chunks). */
  maxTotalMs?: number;
  interBatchDelayMs?: number;
  years?: number;
  period?: string;
  bypassCooldown?: boolean;
  signal?: AbortSignal;
  onBatch?: (batchRows: Map<string, T>, meta: YfinanceBatchMeta) => void;
}

const SCRIPT_PATH = path.resolve(process.cwd(), 'scripts', 'yfinance_annual_prices.py');

let yfBlockedUntilMs = 0;
let yfLastBlockReason = '';

function nowIso(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

const VENV_DIR = path.resolve(process.cwd(), '.venv');
const REQUIREMENTS_PATH = path.resolve(process.cwd(), 'requirements.txt');
let bootstrapPromise: Promise<boolean> | null = null;
let lastBootstrapAttemptMs = 0;

function getPythonCandidates(): string[] {
  const envPy = String(process.env.PYTHON_BIN || '').trim();
  const venvBins = [
    path.join(VENV_DIR, 'bin', 'python3'),
    path.join(VENV_DIR, 'bin', 'python'),
    path.join(VENV_DIR, 'Scripts', 'python.exe'),
  ].filter((p) => fs.existsSync(p));
  const list = [...(envPy ? [envPy] : []), ...venvBins, 'python3', 'python'];
  return Array.from(new Set(list));
}

export function isYfinanceBlocked(nowMs = Date.now()): boolean {
  return yfBlockedUntilMs > nowMs;
}

export function getYfinanceBlockInfo(nowMs = Date.now()): {
  blocked: boolean;
  retry_after_seconds: number;
  reason: string;
} {
  if (yfBlockedUntilMs <= nowMs) {
    return { blocked: false, retry_after_seconds: 0, reason: '' };
  }
  return {
    blocked: true,
    retry_after_seconds: Math.max(1, Math.ceil((yfBlockedUntilMs - nowMs) / 1000)),
    reason: yfLastBlockReason,
  };
}

export function tripYfinanceCircuitBreaker(
  cooldownMs = 5 * 60 * 1000,
  reason = 'yfinance rate-limited (429)'
): void {
  const wasBlocked = isYfinanceBlocked();
  const target = Date.now() + Math.max(10_000, cooldownMs);
  if (target > yfBlockedUntilMs) {
    yfBlockedUntilMs = target;
    yfLastBlockReason = reason;
    if (!wasBlocked) {
      console.info(
        `[yfinance] ${reason}，已暫停重試 ${Math.round(
          cooldownMs / 60000
        )} 分鐘並保留已同步進度`
      );
    }
  }
}

export function resetYfinanceCircuitBreaker(): void {
  yfBlockedUntilMs = 0;
  yfLastBlockReason = '';
}

/**
 * 動態偵測執行環境是否具備 Python 與 yfinance 套件（不快取資料、不拋錯）。
 */
export async function probeYfinanceAvailability(): Promise<YfinanceAvailability> {
  const checked_at = nowIso();
  if (!fs.existsSync(SCRIPT_PATH)) {
    return {
      available: false,
      python_bin: null,
      version: null,
      reason: '缺少 scripts/yfinance_annual_prices.py 腳本',
      checked_at,
    };
  }

  let foundPython: string | null = null;
  let lastErr = '';

  for (const bin of getPythonCandidates()) {
    try {
      const { stdout } = await execFileAsync(
        bin,
        ['-c', 'import yfinance as yf; print(getattr(yf, "__version__", "installed"))'],
        { timeout: 6000, maxBuffer: 64 * 1024 }
      );
      const ver = String(stdout ?? '').trim() || 'installed';
      return {
        available: true,
        python_bin: bin,
        version: ver,
        reason: `已就緒 (yfinance ${ver})`,
        checked_at,
      };
    } catch (err) {
      const e = err as NodeJS.ErrnoException & { stderr?: string };
      if (e?.code === 'ENOENT') continue;
      if (!foundPython) foundPython = bin;
      const errText = String(e?.stderr || e?.message || '').trim();
      if (errText) lastErr = errText;
      // Continue checking remaining candidates (e.g. system python3 vs .venv)
    }
  }

  if (!foundPython) {
    return {
      available: false,
      python_bin: null,
      version: null,
      reason: '環境未安裝 Python，無法使用 yfinance 取得股價',
      checked_at,
    };
  }

  const missingPkg = /ModuleNotFoundError|No module named/i.test(lastErr);
  return {
    available: false,
    python_bin: foundPython,
    version: null,
    reason: missingPkg
      ? '已安裝 Python，但尚未安裝 yfinance 套件（請安裝 requirements.txt）'
      : `yfinance 無法載入（${lastErr.slice(0, 80) || '未知錯誤'}）`,
    checked_at,
  };
}

/**
 * 若執行環境具備 Python 但尚未建立 .venv／安裝 yfinance，於首次同步時自動從 requirements.txt 補齊。
 */
async function ensureYfinanceVenvInstalled(basePython: string): Promise<boolean> {
  if (!fs.existsSync(REQUIREMENTS_PATH)) return false;
  if (bootstrapPromise) return bootstrapPromise;
  if (Date.now() - lastBootstrapAttemptMs < 5 * 60 * 1000) return false;

  lastBootstrapAttemptMs = Date.now();
  bootstrapPromise = (async () => {
    const venvPy = process.platform === 'win32'
      ? path.join(VENV_DIR, 'Scripts', 'python.exe')
      : path.join(VENV_DIR, 'bin', 'python');
    const getPipTmp = path.join(process.cwd(), '.venv_get_pip.py');
    try {
      console.info('[yfinance] 偵測到環境尚未安裝 yfinance，正在自動建立 .venv 並安裝 requirements.txt...');
      if (!fs.existsSync(venvPy)) {
        try {
          await execFileAsync(basePython, ['-m', 'venv', VENV_DIR], { timeout: 60_000 });
        } catch {
          await execFileAsync(basePython, ['-m', 'venv', '--without-pip', VENV_DIR], { timeout: 60_000 });
        }
      }
      if (!fs.existsSync(venvPy)) return false;

      let hasPip = false;
      try {
        await execFileAsync(venvPy, ['-m', 'pip', '--version'], { timeout: 10_000 });
        hasPip = true;
      } catch {
        hasPip = false;
      }
      if (!hasPip) {
        try {
          await execFileAsync(venvPy, ['-m', 'ensurepip', '--upgrade'], { timeout: 60_000 });
          hasPip = true;
        } catch {
          const resp = await fetch('https://bootstrap.pypa.io/get-pip.py');
          if (!resp.ok) return false;
          fs.writeFileSync(getPipTmp, await resp.text(), 'utf8');
          await execFileAsync(venvPy, [getPipTmp], { timeout: 120_000 });
        }
      }

      await execFileAsync(
        venvPy,
        ['-m', 'pip', 'install', '--no-cache-dir', '-r', REQUIREMENTS_PATH],
        { timeout: 180_000, maxBuffer: 1024 * 1024 }
      );
      await execFileAsync(venvPy, ['-c', 'import yfinance'], { timeout: 10_000 });
      console.info('[yfinance] .venv 與 yfinance 安裝完成');
      return true;
    } catch (err) {
      console.warn('[yfinance] 自動安裝 yfinance 失敗:', (err as Error).message);
      return false;
    } finally {
      try {
        if (fs.existsSync(getPipTmp)) fs.unlinkSync(getPipTmp);
      } catch {
        // ignore
      }
      bootstrapPromise = null;
    }
  })();

  return bootstrapPromise;
}

export function parseLatestPricePayload(sid: string, raw: any): YfinanceLatestPriceRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const close = Number(raw.close_price);
  const date = String(raw.date ?? '').replace(/\D/g, '');
  if (!Number.isFinite(close) || close <= 0 || date.length !== 8) return null;
  const rawAdj = Number(raw.adj_close);
  return {
    stock_id: sid,
    date,
    close_price: Math.round(close * 10000) / 10000,
    adj_close: Number.isFinite(rawAdj) && rawAdj > 0 ? Math.round(rawAdj * 10000) / 10000 : undefined,
    trade_volume: Math.max(0, Math.round(Number(raw.trade_volume) || 0)),
  };
}

export function parseAnnualPricePayload(sid: string, raw: any): AnnualPriceRow[] | null {
  if (!Array.isArray(raw)) return null;
  const valid: AnnualPriceRow[] = [];
  for (const r of raw) {
    const yr = Number(r?.year);
    const hi = Number(r?.price_high);
    const lo = Number(r?.price_low);
    if (!Number.isInteger(yr) || !Number.isFinite(hi) || !Number.isFinite(lo) || hi <= 0 || lo <= 0) {
      continue;
    }
    const avg = Number(r?.avg_close);
    const adjAvg = Number(r?.adj_avg_close);
    const adjEnd = Number(r?.adj_close_end);
    valid.push({
      stock_id: String(r?.stock_id || sid),
      year: yr,
      year_tw: String(r?.year_tw ?? yr - 1911),
      price_high: hi,
      price_low: lo,
      avg_close: Number.isFinite(avg) && avg > 0 ? avg : Math.round(((hi + lo) / 2) * 100) / 100,
      adj_avg_close: Number.isFinite(adjAvg) && adjAvg > 0 ? adjAvg : undefined,
      adj_close_end: Number.isFinite(adjEnd) && adjEnd > 0 ? adjEnd : undefined,
      trade_volume: Math.max(0, Math.round(Number(r?.trade_volume) || 0)),
    });
  }
  return valid.length > 0 ? valid : null;
}

function parseJsonLine(line: string): Record<string, any> | null {
  const text = line.trim();
  if (!text || !text.startsWith('{')) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 單一 Python 子進程 + `yf.download(..., threads=True)` 分大塊串流抓取：
 * 每個大塊完成即刻透過 NDJSON stdout 回傳，立即逐批寫入 SQLite，移除 45 秒強制截斷。
 */
async function runStreamingYfinance<T>(
  mode: 'latest' | 'annual' | 'both',
  stockIds: string[],
  parseItem: (sid: string, raw: any) => T | null,
  opts: YfinanceBatchOptions<T> = {}
): Promise<YfinanceBatchResult<T>> {
  const cleanIds = Array.from(new Set(stockIds.map((s) => s.trim()).filter(Boolean)));
  const rowsByStock = new Map<string, T>();
  const missingIds: string[] = [];
  const completedIds: string[] = [];
  const skippedIds: string[] = [];
  let lastStockId = '';
  let rateLimited = false;
  let timedOut = false;
  let aborted = false;
  let lastError: string | undefined;

  if (!cleanIds.length) {
    return {
      rowsByStock,
      missingIds,
      completedIds,
      skippedIds,
      lastStockId,
      available: true,
      rateLimited: false,
      timedOut: false,
    };
  }

  if (opts.signal?.aborted) {
    return {
      rowsByStock,
      missingIds,
      completedIds,
      skippedIds: cleanIds,
      lastStockId: cleanIds[0],
      available: true,
      rateLimited: false,
      timedOut: false,
      aborted: true,
      error: '已手動中止 yfinance 價格同步',
    };
  }

  if (!opts.bypassCooldown && isYfinanceBlocked()) {
    const info = getYfinanceBlockInfo();
    return {
      rowsByStock,
      missingIds,
      completedIds,
      skippedIds: cleanIds,
      lastStockId: cleanIds[0],
      available: true,
      rateLimited: true,
      timedOut: false,
      error: `yfinance 限流冷卻中（約 ${Math.ceil(info.retry_after_seconds / 60)} 分鐘後重試）`,
    };
  }

  let probe = await probeYfinanceAvailability();
  if ((!probe.available || !probe.python_bin) && probe.python_bin && fs.existsSync(REQUIREMENTS_PATH)) {
    const installed = await ensureYfinanceVenvInstalled(probe.python_bin);
    if (installed) {
      probe = await probeYfinanceAvailability();
    }
  }
  if (!probe.available || !probe.python_bin) {
    return {
      available: false,
      rowsByStock,
      missingIds,
      completedIds,
      skippedIds: cleanIds,
      lastStockId: cleanIds[0],
      rateLimited: false,
      timedOut: false,
      error: probe.reason,
    };
  }

  const defaultChunkSize = mode === 'latest' ? 250 : 150;
  const chunkSize = Math.max(1, Math.min(500, opts.batchSize ?? defaultChunkSize));
  const retries = Math.max(0, Math.min(3, opts.retries ?? 2));
  const perChunkTimeoutMs = Math.max(15_000, opts.batchTimeoutMs ?? 120_000);
  const maxPySeconds = Math.max(15, Math.floor(perChunkTimeoutMs / 1000));
  const maxTotalMs = opts.maxTotalMs && opts.maxTotalMs > 0 ? opts.maxTotalMs : 0;

  const args = [
    SCRIPT_PATH,
    '--mode',
    mode,
    '--symbols-stdin',
    '--stream',
    '--chunk-size',
    String(chunkSize),
    '--retries',
    String(retries),
    '--max-seconds',
    String(maxPySeconds),
  ];
  if (mode === 'annual' || mode === 'both') {
    args.push('--years', String(Math.max(1, Math.min(15, opts.years ?? 8))));
  } else {
    args.push('--period', opts.period ?? '10d');
  }

  const processedSet = new Set<string>();
  let consecutiveRateLimits = 0;

  await new Promise<void>((resolve) => {
    const child = spawn(probe.python_bin!, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stderrBuf = '';
    let settled = false;
    let totalTimer: NodeJS.Timeout | null = null;
    let inactivityTimer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = null;
      }
      if (inactivityTimer) {
        clearTimeout(inactivityTimer);
        inactivityTimer = null;
      }
      opts.signal?.removeEventListener('abort', onAbort);
    };

    const terminateChild = () => {
      if (!child.killed) {
        try {
          child.kill('SIGTERM');
          setTimeout(() => {
            if (!child.killed) {
              try {
                child.kill('SIGKILL');
              } catch {
                // ignore
              }
            }
          }, 1500).unref();
        } catch {
          // ignore
        }
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const resetInactivityTimer = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        timedOut = true;
        lastError = lastError || `yfinance 單批無回應超過 ${Math.round(perChunkTimeoutMs / 1000)} 秒，已保留已完成進度`;
        terminateChild();
      }, perChunkTimeoutMs + 15_000);
      inactivityTimer.unref();
    };

    const onAbort = () => {
      aborted = true;
      lastError = '已收到中止指令，保留已寫入 SQLite 的價格進度';
      terminateChild();
    };

    if (opts.signal) {
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    if (maxTotalMs > 0) {
      totalTimer = setTimeout(() => {
        timedOut = true;
        lastError = lastError || `已達單次時間上限（${Math.round(maxTotalMs / 1000)} 秒），剩餘標的留待續抓`;
        terminateChild();
      }, maxTotalMs);
      totalTimer.unref();
    }

    resetInactivityTimer();

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-2000);
    });

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });

    rl.on('line', (line: string) => {
      resetInactivityTimer();
      const parsed = parseJsonLine(line);
      if (!parsed) return;

      if (parsed.type === 'chunk') {
        const chunkIds: string[] = Array.isArray(parsed.chunk_ids)
          ? parsed.chunk_ids.map((s: unknown) => String(s).trim()).filter(Boolean)
          : [];
        const dataObj = parsed.data && typeof parsed.data === 'object' ? parsed.data : {};
        const batchMap = new Map<string, T>();
        const batchCompleted: string[] = [];
        const batchMissing: string[] = [];

        for (const sid of chunkIds) {
          processedSet.add(sid);
          const val = parseItem(sid, dataObj[sid]);
          if (val !== null) {
            rowsByStock.set(sid, val);
            batchMap.set(sid, val);
            completedIds.push(sid);
            batchCompleted.push(sid);
          } else {
            missingIds.push(sid);
            batchMissing.push(sid);
          }
        }
        if (chunkIds.length > 0) {
          lastStockId = chunkIds[chunkIds.length - 1];
        }

        if (batchMap.size > 0 || batchMissing.length > 0) {
          try {
            opts.onBatch?.(batchMap, {
              completedIds: batchCompleted,
              missingIds: batchMissing,
              lastStockId,
              chunkIndex: Number(parsed.chunk_index) || 1,
              totalChunks: Number(parsed.total_chunks) || 1,
            });
          } catch (cbErr) {
            console.warn('[yfinance] onBatch callback error:', (cbErr as Error).message);
          }
        }

        if (parsed.rate_limited) {
          rateLimited = true;
          consecutiveRateLimits += batchMap.size === 0 ? 1 : 0;
          if (batchMap.size === 0) {
            lastError = String(parsed.error || 'Yahoo Finance 限流 (429)');
          }
        } else if (batchMap.size > 0) {
          consecutiveRateLimits = 0;
          resetYfinanceCircuitBreaker();
        } else if (parsed.error) {
          lastError = String(parsed.error);
        }

        if (consecutiveRateLimits >= 2) {
          tripYfinanceCircuitBreaker(5 * 60 * 1000, 'Yahoo Finance 429 限流');
          lastError = 'Yahoo Finance 連續限流 (429)，已暫停並保存已完成進度';
          terminateChild();
        }
      } else if (parsed.type === 'done') {
        if (parsed.rate_limited) rateLimited = true;
        if (parsed.error && !lastError) lastError = String(parsed.error);
      } else if (parsed.error && !parsed.type) {
        lastError = String(parsed.error);
      }
    });

    child.on('error', (err) => {
      lastError = err.message;
      finish();
    });

    child.on('close', (code) => {
      rl.close();
      if (code !== 0 && !aborted && !timedOut && !lastError && stderrBuf.trim()) {
        lastError = stderrBuf.trim().slice(0, 300);
      }
      finish();
    });

    try {
      child.stdin.write(cleanIds.join('\n'));
      child.stdin.end();
    } catch {
      // ignore if child exited early
    }
  });

  for (const sid of cleanIds) {
    if (!processedSet.has(sid)) {
      skippedIds.push(sid);
    }
  }

  return {
    rowsByStock,
    missingIds,
    completedIds,
    skippedIds,
    lastStockId,
    available: true,
    rateLimited,
    timedOut,
    aborted,
    error: lastError,
  };
}

/**
 * 透過單一 Python 進程 + 多執行緒 yf.download 批次取得最新收盤價（僅上市 .TW），並串流逐批回呼寫入 SQLite。
 */
export async function fetchLatestPricesViaYfinanceBatch(
  stockIds: string[],
  opts: YfinanceBatchOptions<YfinanceLatestPriceRow> = {}
): Promise<YfinanceBatchResult<YfinanceLatestPriceRow>> {
  return runStreamingYfinance<YfinanceLatestPriceRow>(
    'latest',
    stockIds,
    parseLatestPricePayload,
    opts
  );
}

/**
 * 透過單一 Python 進程 + 多執行緒 yf.download 批次取得歷年年度股價（同時保存未還原與還原權息價格），逐批回呼寫入 SQLite。
 */
export async function fetchAnnualPricesViaYfinanceBatch(
  stockIds: string[],
  yearsOrOpts: number | YfinanceBatchOptions<AnnualPriceRow[]> = 8,
  maybeOpts: YfinanceBatchOptions<AnnualPriceRow[]> = {}
): Promise<YfinanceBatchResult<AnnualPriceRow[]>> {
  const years = typeof yearsOrOpts === 'number' ? yearsOrOpts : yearsOrOpts.years ?? 8;
  const opts = typeof yearsOrOpts === 'number' ? maybeOpts : yearsOrOpts;

  return runStreamingYfinance<AnnualPriceRow[]>(
    'annual',
    stockIds,
    parseAnnualPricePayload,
    { ...opts, years }
  );
}

/**
 * 單次多執行緒下載同時產出最新收盤價與多年期年度股價（供全市場同步免重複下載）。
 */
export async function fetchUnifiedPricesViaYfinanceBatch(
  stockIds: string[],
  yearsOrOpts: number | YfinanceBatchOptions<YfinanceUnifiedPriceRow> = 8,
  maybeOpts: YfinanceBatchOptions<YfinanceUnifiedPriceRow> = {}
): Promise<YfinanceBatchResult<YfinanceUnifiedPriceRow>> {
  const years = typeof yearsOrOpts === 'number' ? yearsOrOpts : yearsOrOpts.years ?? 8;
  const opts = typeof yearsOrOpts === 'number' ? maybeOpts : yearsOrOpts;

  return runStreamingYfinance<YfinanceUnifiedPriceRow>(
    'both',
    stockIds,
    (sid, raw) => {
      if (!raw || typeof raw !== 'object') return null;
      const latest = parseLatestPricePayload(sid, raw.latest);
      const annual = parseAnnualPricePayload(sid, raw.annual) ?? [];
      if (!latest && annual.length === 0) return null;
      return { stock_id: sid, latest, annual };
    },
    { ...opts, years }
  );
}
