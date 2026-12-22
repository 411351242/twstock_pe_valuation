import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchAnnualPricesViaYfinanceBatch,
  fetchLatestPricesViaYfinanceBatch,
  fetchUnifiedPricesViaYfinanceBatch,
  isYfinanceBlocked,
  parseAnnualPricePayload,
  parseLatestPricePayload,
  probeYfinanceAvailability,
  resetYfinanceCircuitBreaker,
  tripYfinanceCircuitBreaker,
} from '../src/yfinanceFallback.js';

test('probeYfinanceAvailability detects installed Python and yfinance runtime cleanly', async () => {
  const probe = await probeYfinanceAvailability();
  assert.equal(probe.available, true, `Expected yfinance to be ready, got: ${probe.reason}`);
  assert.ok(probe.python_bin);
  assert.ok(probe.version);
});

test('parseLatestPricePayload and parseAnnualPricePayload extract unadjusted OHLC and adjusted reference prices cleanly', () => {
  const latest = parseLatestPricePayload('2330', {
    close_price: 985.5,
    adj_close: 962.12345,
    date: '2026-12-18',
    trade_volume: 32_100_450,
  });
  assert.ok(latest);
  assert.equal(latest.stock_id, '2330');
  assert.equal(latest.date, '20261218');
  assert.equal(latest.close_price, 985.5);
  assert.equal(latest.adj_close, 962.1235);
  assert.equal(latest.trade_volume, 32_100_450);

  assert.equal(parseLatestPricePayload('2330', { close_price: 0, date: '20261218' }), null);
  assert.equal(parseLatestPricePayload('2330', { close_price: 100, date: 'invalid' }), null);

  const annual = parseAnnualPricePayload('2330', [
    {
      year: 2025,
      price_high: 1160,
      price_low: 780,
      avg_close: 985.5,
      adj_avg_close: 960.25,
      adj_close_end: 1042.5,
      trade_volume: 8_123_456_789,
    },
    {
      year: 2024,
      price_high: 900,
      price_low: 600,
      // omit avg_close to verify midpoint fallback & omit invalid adj values
      adj_avg_close: -1,
      trade_volume: 5_000_000,
    },
    {
      year: 2023,
      price_high: 0,
      price_low: 450,
    },
  ]);

  assert.ok(annual);
  assert.equal(annual.length, 2);
  assert.equal(annual[0].year_tw, '114');
  assert.equal(annual[0].adj_avg_close, 960.25);
  assert.equal(annual[0].adj_close_end, 1042.5);
  assert.equal(annual[1].avg_close, 750);
  assert.equal(annual[1].adj_avg_close, undefined);
  assert.equal(annual[1].adj_close_end, undefined);
});

test('yfinance batch fetchers honor immediate AbortSignal cancellation and circuit breaker state', async () => {
  const controller = new AbortController();
  controller.abort();

  const latestAborted = await fetchLatestPricesViaYfinanceBatch(['2330', '2317'], {
    signal: controller.signal,
  });
  assert.equal(latestAborted.aborted, true);
  assert.deepEqual(latestAborted.skippedIds, ['2330', '2317']);
  assert.equal(latestAborted.rowsByStock.size, 0);

  const annualAborted = await fetchAnnualPricesViaYfinanceBatch(['2330', '2454'], {
    signal: controller.signal,
  });
  assert.equal(annualAborted.aborted, true);
  assert.deepEqual(annualAborted.skippedIds, ['2330', '2454']);

  const unifiedAborted = await fetchUnifiedPricesViaYfinanceBatch(['2330'], {
    signal: controller.signal,
  });
  assert.equal(unifiedAborted.aborted, true);
  assert.deepEqual(unifiedAborted.skippedIds, ['2330']);

  try {
    tripYfinanceCircuitBreaker(60_000, 'test 429');
    assert.equal(isYfinanceBlocked(), true);
    const blockedRes = await fetchUnifiedPricesViaYfinanceBatch(['2330']);
    assert.equal(blockedRes.rateLimited, true);
    assert.deepEqual(blockedRes.skippedIds, ['2330']);
  } finally {
    resetYfinanceCircuitBreaker();
    assert.equal(isYfinanceBlocked(), false);
  }
});
