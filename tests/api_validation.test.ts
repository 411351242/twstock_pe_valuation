import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp } from '../server.js';
import { store } from '../src/store.js';
import {
  SCAN_CACHE_SCHEMA_VERSION,
  SCAN_CACHE_TTL_MS,
  SCAN_MARKET,
  buildScanCacheKey,
} from '../src/scanner.js';

async function withServer(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('HTTP API validates stock_id parameters and JSON payloads strictly', async () => {
  await withServer(async (baseUrl) => {
    const healthResp = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthResp.status, 200);
    const healthJson = (await healthResp.json()) as { success: boolean; data: { status: string } };
    assert.equal(healthJson.success, true);
    assert.equal(healthJson.data.status, 'ok');

    // Invalid stock_id format on GET routes should return 400
    for (const badPath of [
      '/api/company/A',
      '/api/valuation/invalid!id',
      '/api/mops/report/TOO_LONG_STOCK_ID_999',
      '/api/watchlist/!',
    ]) {
      const r = await fetch(`${baseUrl}${badPath}`, {
        method: badPath.includes('/watchlist/') ? 'DELETE' : 'GET',
      });
      assert.equal(r.status, 400, `${badPath} should reject invalid stock_id with 400`);
    }

    // Malformed JSON should return 400 with clean message
    const badJsonResp = await fetch(`${baseUrl}/api/valuation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"stock_id": "2330", bad_json',
    });
    assert.equal(badJsonResp.status, 400);
    const badJson = (await badJsonResp.json()) as { error: string };
    assert.ok(badJson.error.includes('JSON'));

    // Invalid POST /api/valuation bounds should return 400
    const badValResp = await fetch(`${baseUrl}/api/valuation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stock_id: '2330', cash_div: -5 }),
    });
    assert.equal(badValResp.status, 400);

    const badQuarterlyResp = await fetch(`${baseUrl}/api/valuation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stock_id: '2330', known_quarterly_eps: [1, 2, 3, 4, 5] }),
    });
    assert.equal(badQuarterlyResp.status, 400);

    // Valid POST /api/valuation scenario override succeeds
    const okValResp = await fetch(`${baseUrl}/api/valuation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stock_id: '2330',
        growth_rate_override: 0.25,
        avg_net_margin_override: 0.4,
        multiplier_scale_override: 1.1,
      }),
    });
    assert.equal(okValResp.status, 200);
    const okVal = (await okValResp.json()) as { success: boolean; data: { status: string } };
    assert.equal(okVal.success, true);
    assert.equal(okVal.data.status, '完成');

    // Invalid batch stock_ids returns 400
    const badBatchResp = await fetch(`${baseUrl}/api/market/sync/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stock_ids: ['2330', 'BAD!ID'] }),
    });
    assert.equal(badBatchResp.status, 400);
  });
});

test('HTTP API watchlist and scheduler endpoints validate inputs and preserve user state', async () => {
  const hadTestStockBefore = store.db.getWatchlist().find((w) => w.stock_id === '2330');
  const prevSchedRaw = store.db.getMeta('scheduler_config');

  await withServer(async (baseUrl) => {
    try {
      // Negative target_buy_price returns 400
      const badTarget = await fetch(`${baseUrl}/api/watchlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stock_id: '2330', note: 'test', target_buy_price: -10 }),
      });
      assert.equal(badTarget.status, 400);

      // Oversized note returns 400
      const badNote = await fetch(`${baseUrl}/api/watchlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stock_id: '2330', note: 'x'.repeat(205) }),
      });
      assert.equal(badNote.status, 400);

      // Valid Watchlist upsert + GET + DELETE
      const addResp = await fetch(`${baseUrl}/api/watchlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stock_id: '2330', note: 'API 整合測試', target_buy_price: 880 }),
      });
      assert.equal(addResp.status, 200);
      const addJson = (await addResp.json()) as {
        data: { stock_id: string; note: string; target_buy_price: number }[];
      };
      const entry = addJson.data.find((x) => x.stock_id === '2330');
      assert.ok(entry);
      assert.equal(entry.note, 'API 整合測試');
      assert.equal(entry.target_buy_price, 880);

      // Scheduler validation rejects out-of-range hour / stale_hours
      const badSched = await fetch(`${baseUrl}/api/scheduler/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ post_market_hour: 25 }),
      });
      assert.equal(badSched.status, 400);

      const badSchedType = await fetch(`${baseUrl}/api/scheduler/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: 'yes' }),
      });
      assert.equal(badSchedType.status, 400);

      const badSchedMode = await fetch(`${baseUrl}/api/scheduler/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sync_mode: 'invalid_mode' }),
      });
      assert.equal(badSchedMode.status, 400);

      const okSched = await fetch(`${baseUrl}/api/scheduler/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ post_market_hour: 16, post_market_minute: 30, stale_hours: 12 }),
      });
      assert.equal(okSched.status, 200);
      const okSchedJson = (await okSched.json()) as { data: { post_market_time: string } };
      assert.equal(okSchedJson.data.post_market_time, '16:30');
    } finally {
      if (hadTestStockBefore) {
        store.db.upsertWatchlistItem(
          hadTestStockBefore.stock_id,
          hadTestStockBefore.note,
          hadTestStockBefore.target_buy_price
        );
      } else {
        store.db.removeWatchlistItem('2330');
      }
      if (prevSchedRaw !== null) {
        store.db.setMeta('scheduler_config', prevSchedRaw);
      }
    }
  });
});

test('HTTP API scan export serves UTF-8 BOM CSV headers cleanly and blocks uncached degraded exports', async () => {
  const benchYmd = /^\d{8}$/.test(store.lastQuoteDate || '')
    ? store.lastQuoteDate
    : new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const cacheKey = buildScanCacheKey(SCAN_MARKET, SCAN_CACHE_SCHEMA_VERSION, benchYmd, false);
  const prevRow = store.db.getScanCache(cacheKey);
  const prevQuoteDate = store.lastQuoteDate;

  try {
    store.lastQuoteDate = benchYmd;
    store.db.deleteScanCacheKey(cacheKey);

    await withServer(async (baseUrl) => {
      // Without valid same-day cache -> 409 (never hangs or exports degraded results)
      const uncached = await fetch(`${baseUrl}/api/scan/export?rr_threshold=2.0`);
      assert.equal(uncached.status, 409);

      // Seed valid v2 same-day full-market cache row
      const nowMs = Date.now();
      const iso = `${benchYmd.slice(0, 4)}-${benchYmd.slice(4, 6)}-${benchYmd.slice(6, 8)}`;
      const payload = {
        schema_version: SCAN_CACHE_SCHEMA_VERSION,
        market: SCAN_MARKET,
        benchmark_date: benchYmd,
        benchmark_date_iso: iso,
        include_pb: false,
        data_version: store.dataVersion,
        computed_at: new Date(nowMs).toISOString().slice(0, 19).replace('T', ' '),
        computed_at_ms: nowMs,
        expires_at: new Date(nowMs + SCAN_CACHE_TTL_MS).toISOString().slice(0, 19).replace('T', ' '),
        expires_at_ms: nowMs + SCAN_CACHE_TTL_MS,
        total_scanned: 1,
        evaluated_count: 1,
        skipped_count: 0,
        backfilled_count: 0,
        missing_count: 0,
        missing_ratio: 0,
        missing_ids: [],
        rows: [
          {
            stock_id: '2330',
            company_name: '台積電',
            industry: '半導體業',
            industry_code: '24',
            valuation_mode: 'PE',
            price_current: 1000,
            cash_div: 18,
            eps_this_year: 45,
            eps_next_year: 54,
            revenue_growth_rate: 25,
            avg_net_margin: 39,
            price_lower_con: 900,
            price_upper_con: 1400,
            price_lower_sta: 920,
            price_upper_sta: 1450,
            risk_reward_con: 2.5,
            risk_reward_sta: 2.8,
            best_risk_reward: 2.8,
            tier: 3,
            classification: { label: '第三類：盈虧比大，財務指標幾乎符合', tier: 3 },
          },
        ],
      };
      store.db.saveScanCache({
        cache_key: cacheKey,
        data_version: store.dataVersion,
        include_pb: false,
        total_scanned: 1,
        payload_json: JSON.stringify(payload),
        computed_at: payload.computed_at,
      });

      const resp = await fetch(`${baseUrl}/api/scan/export?rr_threshold=2.0`);
      assert.equal(resp.status, 200);
      const ct = resp.headers.get('content-type') || '';
      const cd = resp.headers.get('content-disposition') || '';
      assert.ok(ct.includes('text/csv'));
      assert.ok(cd.includes('attachment'));
      const buf = new Uint8Array(await resp.arrayBuffer());
      assert.deepEqual(Array.from(buf.slice(0, 3)), [0xef, 0xbb, 0xbf]);
      const body = new TextDecoder('utf-8').decode(buf.slice(3));
      assert.ok(body.includes('股票代號'));
      assert.ok(body.includes('2330'));
    });
  } finally {
    store.lastQuoteDate = prevQuoteDate;
    if (prevRow) {
      store.db.saveScanCache(prevRow);
    } else {
      store.db.deleteScanCacheKey(cacheKey);
    }
  }
});
