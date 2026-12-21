import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { evaluateTrafficLight } from '../src/dataHealth.js';
import { classifyFetchError } from '../src/financialHistoryFetcher.js';
import { getCrawlerStatus } from '../src/mopsSync.js';
import { probeYfinanceAvailability } from '../src/yfinanceFallback.js';
import { store } from '../src/store.js';

test('evaluateTrafficLight assigns red/yellow/green accurately from dimension ratios and filing state', () => {
  assert.equal(
    evaluateTrafficLight({
      totalCompanies: 0,
      benchmarkDate: null,
      quotesReady: 0,
      revReady: 0,
      finReady: 0,
      overdueFinCount: 0,
      priceReady: 0,
      retryableFlagCount: 0,
      inSeasonWindow: false,
    }).traffic_light,
    'red'
  );

  assert.equal(
    evaluateTrafficLight({
      totalCompanies: 1000,
      benchmarkDate: '2026-12-21',
      quotesReady: 1000,
      revReady: 980,
      finReady: 650,
      overdueFinCount: 80,
      priceReady: 900,
      retryableFlagCount: 0,
      inSeasonWindow: false,
    }).traffic_light,
    'red'
  );

  assert.equal(
    evaluateTrafficLight({
      totalCompanies: 1000,
      benchmarkDate: '2026-12-21',
      quotesReady: 1000,
      revReady: 980,
      finReady: 950,
      overdueFinCount: 0,
      priceReady: 700,
      retryableFlagCount: 5,
      inSeasonWindow: false,
    }).traffic_light,
    'yellow'
  );

  const ok = evaluateTrafficLight({
    totalCompanies: 1000,
    benchmarkDate: '2026-12-21',
    quotesReady: 1000,
    revReady: 980,
    finReady: 960,
    overdueFinCount: 0,
    priceReady: 920,
    retryableFlagCount: 0,
    inSeasonWindow: false,
  });
  assert.equal(ok.traffic_light, 'green');
  assert.equal(ok.needs_sync, false);
});

test('SQLite sync_checkpoints and stock_data_flags persist and clear cleanly', () => {
  store.db.clearStockDataFlag('2514', '__test_dim__');
  store.db.db.prepare('DELETE FROM sync_checkpoints WHERE run_key = ?').run('__test_checkpoint__');
  try {
    store.db.upsertSyncCheckpoint({
      run_key: '__test_checkpoint__',
      status: 'aborted',
      phase: 'stock_gap_fill',
      phase_label: '缺漏股價補齊',
      last_stock_id: '2514',
      last_stock_name: '龍邦',
      processed_count: 10,
      total_count: 50,
      message: 'test checkpoint',
    });
    const cp = store.db.getSyncCheckpoint('__test_checkpoint__');
    assert.ok(cp);
    assert.equal(cp.status, 'aborted');
    assert.equal(cp.last_stock_id, '2514');

    store.db.upsertStockDataFlag({
      stock_id: '2514',
      dimension: '__test_dim__',
      reason_code: 'transient_timeout',
      source: 'twse_fmnptk',
      detail: 'timeout 18s',
      increment_retry: true,
    });
    store.db.upsertStockDataFlag({
      stock_id: '2514',
      dimension: '__test_dim__',
      reason_code: 'transient_timeout',
      source: 'twse_fmnptk',
      detail: 'timeout again',
      increment_retry: true,
    });
    const flags = store.db.getStockDataFlags('__test_dim__');
    assert.equal(flags.length, 1);
    assert.equal(flags[0].retry_count, 2);
  } finally {
    store.db.clearStockDataFlag('2514', '__test_dim__');
    store.db.db.prepare('DELETE FROM sync_checkpoints WHERE run_key = ?').run('__test_checkpoint__');
  }
});

test('classifyFetchError maps timeout, rate limit, and network errors accurately', () => {
  assert.equal(classifyFetchError(new Error('Timeout after 18000ms')), 'timeout');
  assert.equal(classifyFetchError(new Error('This operation was aborted')), 'timeout');
  assert.equal(classifyFetchError(new Error('HTTP 429 Too Many Requests')), 'rate_limited');
  assert.equal(classifyFetchError(new Error('ECONNRESET')), 'network_error');
});

test('ETA is completely removed from crawler status and UI, replaced by Elapsed Time and health panel', async () => {
  const st = getCrawlerStatus() as unknown as Record<string, unknown>;
  assert.equal('eta_seconds' in st, false);
  assert.equal('elapsed_seconds' in st, true);

  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.doesNotMatch(html, /mops-eta-val/);
  assert.doesNotMatch(html, /剩餘時間/);
  assert.match(html, /id="mops-elapsed-val"/);
  assert.match(html, /已耗時/);
  assert.match(html, /id="data-health-panel"/);
  assert.match(html, /id="health-missing-drawer"/);

  const probe = await probeYfinanceAvailability();
  assert.equal(typeof probe.available, 'boolean');
  assert.equal(typeof probe.reason, 'string');
});
