import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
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

const SCRIPT_PATH = path.resolve(process.cwd(), 'scripts', 'yfinance_annual_prices.py');

function nowIso(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function getPythonCandidates(): string[] {
  const envPy = String(process.env.PYTHON_BIN || '').trim();
  const list = envPy ? [envPy, 'python3', 'python'] : ['python3', 'python'];
  return Array.from(new Set(list));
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
        { timeout: 4000, maxBuffer: 64 * 1024 }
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
      foundPython = bin;
      lastErr = String(e?.stderr || e?.message || '').trim();
      break;
    }
  }

  if (!foundPython) {
    return {
      available: false,
      python_bin: null,
      version: null,
      reason: '環境未安裝 Python，已略過 yfinance 備援',
      checked_at,
    };
  }

  const missingPkg = /ModuleNotFoundError|No module named/i.test(lastErr);
  return {
    available: false,
    python_bin: foundPython,
    version: null,
    reason: missingPkg
      ? '已安裝 Python，但尚未安裝 yfinance 套件（自動略過備援，改由 TWSE FMNPTK 補齊）'
      : `yfinance 無法載入（${lastErr.slice(0, 80) || '未知錯誤'}）`,
    checked_at,
  };
}

/**
 * 透過 Python yfinance 批次補齊年度股價；若環境未安裝套件或呼叫失敗，回傳空 Map 並附帶原因，不拋出例外中斷主流程。
 */
export async function fetchAnnualPricesViaYfinanceBatch(
  stockIds: string[],
  years = 8
): Promise<{ rowsByStock: Map<string, AnnualPriceRow[]>; available: boolean; error?: string }> {
  const cleanIds = Array.from(new Set(stockIds.map((s) => s.trim()).filter(Boolean)));
  const rowsByStock = new Map<string, AnnualPriceRow[]>();
  if (!cleanIds.length) {
    return { rowsByStock, available: true };
  }

  const probe = await probeYfinanceAvailability();
  if (!probe.available || !probe.python_bin) {
    return { rowsByStock, available: false, error: probe.reason };
  }

  try {
    const { stdout } = await execFileAsync(
      probe.python_bin,
      [SCRIPT_PATH, '--symbols', cleanIds.join(','), '--years', String(Math.max(3, Math.min(12, years)))],
      { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }
    );
    const parsed = JSON.parse(String(stdout || '{}')) as {
      data?: Record<string, AnnualPriceRow[]>;
      error?: string;
    };
    if (parsed.error) {
      return { rowsByStock, available: true, error: parsed.error };
    }
    const data = parsed.data ?? {};
    for (const [sid, list] of Object.entries(data)) {
      if (!Array.isArray(list)) continue;
      const valid = list.filter(
        (r) =>
          Number.isInteger(Number(r?.year)) &&
          Number(r?.price_high) > 0 &&
          Number(r?.price_low) > 0
      );
      if (valid.length > 0) {
        rowsByStock.set(sid, valid);
      }
    }
    return { rowsByStock, available: true };
  } catch (err) {
    return {
      rowsByStock,
      available: true,
      error: (err as Error).message,
    };
  }
}
