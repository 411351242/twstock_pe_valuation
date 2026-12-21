import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeFetchError,
  getTwseBlockInfo,
  isConnectTimeoutError,
  isTwseBlocked,
  isTwseHostUrl,
  resetTwseCircuitBreaker,
  tripTwseCircuitBreaker,
} from '../src/httpClient.js';

test('describeFetchError unwraps cause codes and detects connect timeouts accurately', () => {
  const err = new TypeError('fetch failed');
  (err as { cause?: { code: string; message: string } }).cause = {
    code: 'UND_ERR_CONNECT_TIMEOUT',
    message: 'Connect Timeout Error',
  };

  const desc = describeFetchError(err);
  assert.equal(desc.includes('fetch failed'), true);
  assert.equal(desc.includes('UND_ERR_CONNECT_TIMEOUT'), true);
  assert.equal(isConnectTimeoutError(err), true);
  assert.equal(isConnectTimeoutError(new Error('HTTP 500')), false);
});

test('isTwseHostUrl matches official TWSE API hosts only', () => {
  assert.equal(isTwseHostUrl('https://openapi.twse.com.tw/v1/opendata/t187ap03_L'), true);
  assert.equal(isTwseHostUrl('https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?response=json'), true);
  assert.equal(isTwseHostUrl('https://api.finmindtrade.com/api/v4/data'), false);
  assert.equal(isTwseHostUrl('not-a-url'), false);
});

test('TWSE circuit breaker trips, reports retry window, and resets cleanly', () => {
  resetTwseCircuitBreaker();
  assert.equal(isTwseBlocked(), false);
  assert.equal(getTwseBlockInfo().blocked, false);

  tripTwseCircuitBreaker(60_000, 'UND_ERR_CONNECT_TIMEOUT');
  assert.equal(isTwseBlocked(), true);
  const info = getTwseBlockInfo();
  assert.equal(info.blocked, true);
  assert.ok(info.retry_after_seconds > 0 && info.retry_after_seconds <= 60);
  assert.equal(info.reason, '連線逾時（TWSE 暫時無法連通）');

  resetTwseCircuitBreaker();
  assert.equal(isTwseBlocked(), false);
  assert.equal(getTwseBlockInfo().retry_after_seconds, 0);
});

test('yfinance circuit breaker trips, reports retry window, and resets cleanly', async () => {
  const {
    getYfinanceBlockInfo,
    isYfinanceBlocked,
    resetYfinanceCircuitBreaker,
    tripYfinanceCircuitBreaker,
    fetchLatestPricesViaYfinanceBatch,
  } = await import('../src/yfinanceFallback.js');

  resetYfinanceCircuitBreaker();
  assert.equal(isYfinanceBlocked(), false);

  tripYfinanceCircuitBreaker(45_000, 'Yahoo 429');
  assert.equal(isYfinanceBlocked(), true);
  assert.equal(getYfinanceBlockInfo().blocked, true);

  // When blocked, batch fetcher immediately defers all stocks cleanly for resume
  const res = await fetchLatestPricesViaYfinanceBatch(['2330', '2317']);
  assert.equal(res.rateLimited, true);
  assert.deepEqual(res.skippedIds, ['2330', '2317']);
  assert.equal(res.completedIds.length, 0);

  resetYfinanceCircuitBreaker();
  assert.equal(isYfinanceBlocked(), false);
});
