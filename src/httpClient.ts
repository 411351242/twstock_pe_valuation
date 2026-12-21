/**
 * Host 級別併發限流與指數退避重試客戶端：
 * 針對 TWSE / MOPS / TDCC / twsthr.info 各自套用併發數與最小請求間隔，
 * 遇到 HTTP 429 時依 Retry-After 套用全域 Cooldown 並進行帶隨機抖動的退避重試。
 */
export interface HostLimiterConfig {
  maxConcurrent: number;
  minSpacingMs: number;
}

export interface HostTelemetry {
  host: string;
  active: number;
  queued: number;
  total_requests: number;
  retries: number;
  rate_limited_429: number;
  failures: number;
  cooldown_until: string | null;
}

const DEFAULT_HOST_PROFILES: Record<string, HostLimiterConfig> = {
  'mopsov.twse.com.tw': { maxConcurrent: 3, minSpacingMs: 100 },
  'openapi.twse.com.tw': { maxConcurrent: 3, minSpacingMs: 80 },
  'www.twse.com.tw': { maxConcurrent: 2, minSpacingMs: 260 },
  'openapi.tdcc.com.tw': { maxConcurrent: 1, minSpacingMs: 250 },
  'twsthr.info': { maxConcurrent: 1, minSpacingMs: 500 },
};

const FALLBACK_PROFILE: HostLimiterConfig = { maxConcurrent: 3, minSpacingMs: 100 };

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export class HostRateLimiter {
  private readonly host: string;
  private readonly maxConcurrent: number;
  private readonly minSpacingMs: number;
  private activeCount = 0;
  private lastLaunchMs = 0;
  private cooldownUntilMs = 0;
  private queue: Array<() => void> = [];

  public totalRequests = 0;
  public retries = 0;
  public rateLimited429 = 0;
  public failures = 0;

  constructor(host: string, config: HostLimiterConfig) {
    this.host = host;
    this.maxConcurrent = Math.max(1, config.maxConcurrent);
    this.minSpacingMs = Math.max(0, config.minSpacingMs);
  }

  public applyCooldown(ms: number): void {
    const target = Date.now() + Math.max(0, ms);
    if (target > this.cooldownUntilMs) {
      this.cooldownUntilMs = target;
    }
  }

  public async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquireSlot();
    this.totalRequests += 1;
    try {
      const now = Date.now();
      const cooldownWait = Math.max(0, this.cooldownUntilMs - now);
      const spacingWait = Math.max(0, this.lastLaunchMs + this.minSpacingMs - now);
      const waitMs = Math.max(cooldownWait, spacingWait);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      this.lastLaunchMs = Date.now();
      return await fn();
    } finally {
      this.releaseSlot();
    }
  }

  private acquireSlot(): Promise<void> {
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.activeCount += 1;
        resolve();
      });
    });
  }

  private releaseSlot(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    const next = this.queue.shift();
    if (next) next();
  }

  public getStats(): HostTelemetry {
    return {
      host: this.host,
      active: this.activeCount,
      queued: this.queue.length,
      total_requests: this.totalRequests,
      retries: this.retries,
      rate_limited_429: this.rateLimited429,
      failures: this.failures,
      cooldown_until:
        this.cooldownUntilMs > Date.now() ? new Date(this.cooldownUntilMs).toISOString() : null,
    };
  }
}

const limiters = new Map<string, HostRateLimiter>();

export function getHostLimiter(hostOrUrl: string): HostRateLimiter {
  let host = hostOrUrl;
  try {
    if (hostOrUrl.includes('://')) {
      host = new URL(hostOrUrl).hostname;
    }
  } catch {
    host = hostOrUrl;
  }
  const existing = limiters.get(host);
  if (existing) return existing;
  const profile = DEFAULT_HOST_PROFILES[host] ?? FALLBACK_PROFILE;
  const created = new HostRateLimiter(host, profile);
  limiters.set(host, created);
  return created;
}

export function getHttpClientStats(): HostTelemetry[] {
  return Array.from(limiters.values()).map((l) => l.getStats());
}

export interface FetchRetryOptions {
  timeoutMs?: number;
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  hostKey?: string;
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const sec = Number(headerVal);
  if (Number.isFinite(sec) && sec >= 0) {
    return Math.min(30_000, Math.round(sec * 1000));
  }
  const ts = Date.parse(headerVal);
  if (Number.isFinite(ts)) {
    return Math.min(30_000, Math.max(0, ts - Date.now()));
  }
  return null;
}

export function describeFetchError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: { code?: unknown; message?: unknown } }).cause;
  const code = cause?.code ? String(cause.code) : '';
  const causeMsg = cause?.message ? String(cause.message) : '';
  if (code && causeMsg) return `${err.message} (${code}: ${causeMsg})`;
  if (code) return `${err.message} (${code})`;
  if (causeMsg) return `${err.message} (${causeMsg})`;
  return err.message;
}

export function isConnectTimeoutError(err: unknown): boolean {
  const text = describeFetchError(err).toUpperCase();
  return (
    text.includes('UND_ERR_CONNECT_TIMEOUT') ||
    text.includes('CONNECT TIMEOUT') ||
    text.includes('ETIMEDOUT') ||
    text.includes('ECONNREFUSED') ||
    text.includes('EHOSTUNREACH') ||
    text.includes('ENOTFOUND') ||
    text.includes('EAI_AGAIN')
  );
}

export function isTwseHostUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'openapi.twse.com.tw' || host === 'www.twse.com.tw' || host === 'twse.com.tw';
  } catch {
    return false;
  }
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: FetchRetryOptions = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRetries = Math.max(0, options.retries ?? 2);
  const baseDelayMs = Math.max(50, options.baseDelayMs ?? 350);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 6_000);
  const limiter = getHostLimiter(options.hostKey || url);
  const twseHost = isTwseHostUrl(url);

  if (twseHost && isTwseBlocked()) {
    throw new Error('TWSE host cooldown active (recent connection timeout)');
  }

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await limiter.run(async () => {
        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(new Error(`Timeout after ${timeoutMs}ms: ${url}`)),
          timeoutMs
        );
        const signal = init.signal
          ? AbortSignal.any([init.signal, controller.signal])
          : controller.signal;
        try {
          return await fetch(url, {
            ...init,
            signal,
          });
        } finally {
          clearTimeout(timer);
        }
      });

      if (twseHost) {
        resetTwseCircuitBreaker();
      }

      if (resp.status === 429 || (resp.status >= 500 && resp.status <= 504)) {
        if (resp.status === 429) {
          limiter.rateLimited429 += 1;
          const retryAfter = parseRetryAfterMs(resp.headers.get('retry-after')) ?? 1500;
          limiter.applyCooldown(retryAfter);
        }
        if (attempt < maxRetries) {
          limiter.retries += 1;
          const jitter = Math.floor(Math.random() * 180);
          const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt + jitter);
          await sleep(delay);
          continue;
        }
      }

      if (!resp.ok) {
        limiter.failures += 1;
      }
      return resp;
    } catch (err) {
      const rawErr = err instanceof Error ? err : new Error(String(err));
      const detail = describeFetchError(rawErr);
      lastError = new Error(detail);
      (lastError as { cause?: unknown }).cause = (rawErr as { cause?: unknown }).cause ?? rawErr;

      if (init.signal?.aborted) {
        limiter.failures += 1;
        break;
      }
      // Do not hammer an unreachable TWSE host with repeated retries on connect timeout
      if (twseHost && isConnectTimeoutError(rawErr)) {
        limiter.failures += 1;
        tripTwseCircuitBreaker(undefined, detail);
        break;
      }
      if (attempt < maxRetries) {
        limiter.retries += 1;
        const jitter = Math.floor(Math.random() * 180);
        const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt + jitter);
        await sleep(delay);
        continue;
      }
      limiter.failures += 1;
    }
  }

  throw lastError ?? new Error(`Request failed after retries: ${url}`);
}

let finmindBlockedUntilMs = 0;

export function isFinMindBlocked(nowMs = Date.now()): boolean {
  return finmindBlockedUntilMs > nowMs;
}

export function tripFinMindCircuitBreaker(
  cooldownMs = 20 * 60 * 1000,
  reason = 'FinMind rate-limited or IP banned'
): void {
  const target = Date.now() + Math.max(10_000, cooldownMs);
  if (target > finmindBlockedUntilMs) {
    finmindBlockedUntilMs = target;
    console.warn(
      `[FinMind] Circuit breaker tripped (${reason}); cooling down for ${Math.round(
        cooldownMs / 60000
      )} min`
    );
  }
}

export function resetFinMindCircuitBreaker(): void {
  finmindBlockedUntilMs = 0;
}

let twseBlockedUntilMs = 0;
let twseLastBlockReason = '';

export function isTwseBlocked(nowMs = Date.now()): boolean {
  return twseBlockedUntilMs > nowMs;
}

export function getTwseBlockInfo(nowMs = Date.now()): {
  blocked: boolean;
  retry_after_seconds: number;
  reason: string;
} {
  if (twseBlockedUntilMs <= nowMs) {
    return { blocked: false, retry_after_seconds: 0, reason: '' };
  }
  return {
    blocked: true,
    retry_after_seconds: Math.max(1, Math.ceil((twseBlockedUntilMs - nowMs) / 1000)),
    reason: twseLastBlockReason,
  };
}

export function tripTwseCircuitBreaker(
  cooldownMs = 15 * 60 * 1000,
  reason = 'TWSE host unreachable'
): void {
  const wasBlocked = isTwseBlocked();
  const target = Date.now() + Math.max(10_000, cooldownMs);
  if (target > twseBlockedUntilMs) {
    twseBlockedUntilMs = target;
    const shortReason = isConnectTimeoutError(new Error(reason))
      ? '連線逾時（TWSE 暫時無法連通）'
      : reason.slice(0, 120);
    twseLastBlockReason = shortReason;
    if (!wasBlocked) {
      console.info(
        `[TWSE] ${shortReason}，已暫停重試 ${Math.round(
          cooldownMs / 60000
        )} 分鐘並保留本地資料庫既有資料`
      );
    }
  }
}

export function resetTwseCircuitBreaker(): void {
  twseBlockedUntilMs = 0;
  twseLastBlockReason = '';
}

