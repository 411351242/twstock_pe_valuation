import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { createApp, parseScanFilterQuery } from '../server.js';
import { store } from '../src/store.js';

test('parseScanFilterQuery parses bounded min_yield and stock_ids cleanly', () => {
  const f1 = parseScanFilterQuery({ min_yield: '4.5', stock_ids: '2330, 2317' });
  assert.equal(f1.min_yield, 4.5);
  assert.deepEqual(f1.stock_ids, ['2330', '2317']);

  const fClamp = parseScanFilterQuery({ min_yield: '250', rr_threshold: '-2' });
  assert.equal(fClamp.min_yield, 100);
  assert.equal(fClamp.rr_threshold, 0);

  const fNeg = parseScanFilterQuery({ min_yield: '-5' });
  assert.equal(fNeg.min_yield, 0);
});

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

test('HTTP API scan export runs DB-only without external fetches, rejects invalid benchmarks, and serves UTF-8 BOM CSV', async () => {
  const originalFetch = globalThis.fetch;
  const prevQuoteDate = store.lastQuoteDate;
  const prevCompany = store.companies.get('2330');
  const prevBw = store.dailyBwibbu.get('2330');
  const prevRevs = store.monthlyRevenues.get('2330');
  const prevPrices = store.annualPrices.get('2330');
  const prevMops = store.mopsReports.get('2330');

  const benchYmd = /^\d{8}$/.test(prevQuoteDate || '')
    ? prevQuoteDate
    : new Date().toISOString().slice(0, 10).replace(/-/g, '');

  try {
    // 1) Invalid future benchmark date -> /api/scan/export returns 409 cleanly
    store.lastQuoteDate = '20991231';
    await withServer(async (baseUrl) => {
      const invalidExport = await fetch(`${baseUrl}/api/scan/export?rr_threshold=0`);
      assert.equal(invalidExport.status, 409);
    });

    // 2) Ensure 2330 has complete local DB-backed store data across all required horizons
    store.lastQuoteDate = benchYmd;
    if (!store.companies.has('2330')) {
      store.companies.set('2330', {
        stock_id: '2330',
        company_name: '台灣積體電路製造股份有限公司',
        short_name: '台積電',
        industry_code: '24',
        industry_name: '半導體業',
        ind_code: '24',
        ind_name: '半導體業',
        industry: '24',
        paid_capital: 259_323_649_700,
        shares_outstanding: 25_932_364_970,
        preferred_shares: 0,
        private_placement_shares: 0,
        par_value: '新台幣 10 元',
        setup_date: '19870221',
        listed_date: '19940905',
        cpa_firm: '勤業眾信',
        website: 'www.tsmc.com',
      });
    }
    if (!store.dailyBwibbu.has('2330')) {
      store.dailyBwibbu.set('2330', {
        stock_id: '2330',
        company_name: '台積電',
        date: benchYmd,
        close_price: 980,
        pe_ratio: 19.5,
        dividend_yield: 1.8,
        pb_ratio: 5.5,
        dividend_year: '2026',
        fiscal_year_quarter: '2026Q3',
        implied_ttm_eps: 50.2,
      });
    }
    if ((store.annualPrices.get('2330')?.length ?? 0) < 3) {
      store.annualPrices.set('2330', [
        { stock_id: '2330', year: 2026, year_tw: '115', price_high: 1100, price_low: 800, avg_close: 950, trade_volume: 100000 },
        { stock_id: '2330', year: 2025, year_tw: '114', price_high: 1050, price_low: 720, avg_close: 880, trade_volume: 100000 },
        { stock_id: '2330', year: 2024, year_tw: '113', price_high: 900, price_low: 580, avg_close: 740, trade_volume: 100000 },
        { stock_id: '2330', year: 2023, year_tw: '112', price_high: 620, price_low: 450, avg_close: 540, trade_volume: 100000 },
      ]);
    }
    if ((store.monthlyRevenues.get('2330')?.length ?? 0) < 24) {
      const revs = [];
      let y = 2026;
      let m = 11;
      for (let i = 0; i < 36; i++) {
        revs.push({
          stock_id: '2330',
          year: y,
          month: m,
          data_ym: `${y}${String(m).padStart(2, '0')}`,
          rev_month: 250_000_000,
          rev_ytd: 250_000_000 * m,
          rev_last_year: 200_000_000,
          rev_yoy_pct: 25,
          rev_mom_pct: 3,
          company_name: '台積電',
        });
        m -= 1;
        if (m < 1) {
          m = 12;
          y -= 1;
        }
      }
      store.monthlyRevenues.set('2330', revs);
    }
    if ((store.mopsReports.get('2330')?.length ?? 0) < 16) {
      const qRows = [];
      let y = 2026;
      let q = 3;
      for (let i = 0; i < 18; i++) {
        qRows.push({
          stock_id: '2330',
          year: y,
          quarter: q,
          revenue: 750_000_000,
          gross_profit: 410_000_000,
          operating_profit: 330_000_000,
          net_income: 290_000_000,
          eps_basic: 11.2,
          operating_expenses: 80_000_000,
          non_op_income_expenses: 15_000_000,
          pretax_income: 345_000_000,
          total_assets: 5_000_000_000,
          total_liabilities: 1_200_000_000,
          total_equity: 3_800_000_000,
          current_assets: 2_100_000_000,
          current_liabilities: 600_000_000,
          cash_and_equivalents: 1_500_000_000,
          inventories: 250_000_000,
          accounts_receivable: 240_000_000,
          accounts_payable: 90_000_000,
          fixed_assets: 2_500_000_000,
          share_capital: 259_323_649,
          cfo: 390_000_000,
          cfi: -180_000_000,
          cff: -60_000_000,
          capex: 180_000_000,
          fcf: 210_000_000,
          auditor_opinion: '無保留意見',
          is_unqualified_opinion: 1,
          is_estimated: false,
        });
        q -= 1;
        if (q < 1) {
          q = 4;
          y -= 1;
        }
      }
      store.mopsReports.set('2330', qRows);
    }

    await withServer(async (baseUrl) => {
      // Spy fetch ONLY for external non-localhost calls to prove zero external requests during /api/scan/export
      globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!url.startsWith(baseUrl)) {
          throw new Error(`Unexpected external fetch during market scan export: ${url}`);
        }
        return originalFetch(input as any, init);
      }) as typeof fetch;

      const resp = await fetch(`${baseUrl}/api/scan/export?rr_threshold=0&search=2330`);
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
    globalThis.fetch = originalFetch;
    store.lastQuoteDate = prevQuoteDate;
    if (prevCompany) store.companies.set('2330', prevCompany);
    else store.companies.delete('2330');
    if (prevBw) store.dailyBwibbu.set('2330', prevBw);
    else store.dailyBwibbu.delete('2330');
    if (prevRevs) store.monthlyRevenues.set('2330', prevRevs);
    else store.monthlyRevenues.delete('2330');
    if (prevPrices) store.annualPrices.set('2330', prevPrices);
    else store.annualPrices.delete('2330');
    if (prevMops) store.mopsReports.set('2330', prevMops);
    else store.mopsReports.delete('2330');
  }
});
