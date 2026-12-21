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

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await limiter.run(async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms: ${url}`)), timeoutMs);
        try {
          return await fetch(url, {
            ...init,
            signal: init.signal ?? controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
      });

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
      lastError = err instanceof Error ? err : new Error(String(err));
      if (init.signal?.aborted) {
        limiter.failures += 1;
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

