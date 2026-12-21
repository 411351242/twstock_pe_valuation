import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTwseFmnptkAllPayload } from '../src/financialHistoryFetcher.js';
import { findStocksNeedingAnnualPrices } from '../src/backgroundPriceFiller.js';
import { filterAndSortScanResults, formatScanResultsCsv } from '../src/scanner.js';
import { AnnualPriceRow, CompanyRow, store } from '../src/store.js';

test('parseTwseFmnptkAllPayload parses ROC year rows and drops invalid entries', () => {
  const payload = [
    {
      Year: '114',
      Code: '2330',
      Name: '台積電',
      TradeVolume: '8,123,456,789',
      HighestPrice: '1,160.00',
      LowestPrice: '780.00',
      AvgClosingPrice: '985.50',
    },
    {
      Year: '114',
      Code: '9998',
      Name: '無效股',
      TradeVolume: '0',
      HighestPrice: '--',
      LowestPrice: '--',
      AvgClosingPrice: '--',
    },
    {
      Year: '114',
      Code: '0050',
      Name: '元大台灣50',
      TradeVolume: '100,000',
      HighestPrice: '200.0',
      LowestPrice: '150.0',
      AvgClosingPrice: '175.0',
    },
  ];

  const map = parseTwseFmnptkAllPayload(payload);
  assert.equal(map.size, 2);

  const tsmc = map.get('2330');
  assert.ok(tsmc);
  assert.equal(tsmc.year, 2025);
  assert.equal(tsmc.trade_volume, 8123456789);
  assert.equal(tsmc.price_high, 1160);
  assert.equal(tsmc.price_low, 780);
  assert.equal(tsmc.avg_close, 985.5);

  assert.equal(map.has('9998'), false);
  const etf = map.get('0050');
  assert.ok(etf);
  assert.equal(etf.year, 2025);
});

test('findStocksNeedingAnnualPrices prioritizes watchlist, then market cap, and skips complete or excluded stocks', () => {
  const origCompanies = new Map(store.companies);
  const origPrices = new Map(store.annualPrices);
  const origBwibbu = new Map(store.dailyBwibbu);
  const origGetWatchlist = store.db.getWatchlist.bind(store.db);

  const priorYear = new Date().getFullYear() - 1;
  const makeCompany = (sid: string, shares: number): CompanyRow => ({
    stock_id: sid,
    short_name: sid,
    company_name: sid,
    industry_code: '24',
    industry_name: '半導體業',
    valuation_mode: 'PE',
    shares_outstanding: shares,
    par_value: 10,
    listed_date: '20000101',
    updated_at: '2026-12-21',
  } as CompanyRow);
  const fullPrices = (sid: string): AnnualPriceRow[] =>
    [0, 1, 2, 3, 4, 5].map((offset) => ({
      stock_id: sid,
      year: priorYear - offset,
      price_high: 100,
      price_low: 80,
      avg_close: 90,
      trade_volume: 1000,
      updated_at: '2026-12-21',
    }));

  try {
    store.companies.clear();
    store.annualPrices.clear();
    store.dailyBwibbu.clear();

    store.companies.set('1101', makeCompany('1101', 1_000_000)); // low cap, in watchlist
    store.companies.set('2330', makeCompany('2330', 50_000_000)); // huge cap, missing
    store.companies.set('2317', makeCompany('2317', 20_000_000)); // mid cap, missing
    store.companies.set('2454', makeCompany('2454', 30_000_000)); // excluded
    store.companies.set('2308', makeCompany('2308', 40_000_000)); // already complete

    store.dailyBwibbu.set('1101', { stock_id: '1101', date: '20261218', close_price: 30 } as any);
    store.dailyBwibbu.set('2330', { stock_id: '2330', date: '20261218', close_price: 1000 } as any);
    store.dailyBwibbu.set('2317', { stock_id: '2317', date: '20261218', close_price: 200 } as any);
    store.dailyBwibbu.set('2454', { stock_id: '2454', date: '20261218', close_price: 1200 } as any);
    store.dailyBwibbu.set('2308', { stock_id: '2308', date: '20261218', close_price: 400 } as any);

    store.annualPrices.set('2308', fullPrices('2308'));
    (store.db as any).getWatchlist = () => [{ stock_id: '1101' }];

    const queue = findStocksNeedingAnnualPrices(new Set(['2454']));
    assert.deepEqual(queue, ['1101', '2330', '2317']);
  } finally {
    store.companies.clear();
    origCompanies.forEach((v, k) => store.companies.set(k, v));
    store.annualPrices.clear();
    origPrices.forEach((v, k) => store.annualPrices.set(k, v));
    store.dailyBwibbu.clear();
    origBwibbu.forEach((v, k) => store.dailyBwibbu.set(k, v));
    (store.db as any).getWatchlist = origGetWatchlist;
  }
});

test('filterAndSortScanResults supports new sort fields and CSV includes 殖利率(%)', () => {
  const rows = [
    {
      stock_id: '2330',
      company_name: '台積電',
      industry: '半導體業',
      industry_code: '24',
      valuation_mode: 'PE',
      price_current: 1000,
      cash_div: 16,
      div_yield: 1.6,
      price_lower_con: 850,
      price_upper_con: 1350,
      upside_best: 35,
      downside_best: 15,
      risk_reward_con: 2.33,
      best_risk_reward: 2.33,
      tier: 1,
    },
    {
      stock_id: '2412',
      company_name: '中華電',
      industry: '通信網路業',
      industry_code: '27',
      valuation_mode: 'PE',
      price_current: 120,
      cash_div: 5.4,
      div_yield: 4.5,
      price_lower_con: 112,
      price_upper_con: 144,
      upside_best: 20,
      downside_best: 6.7,
      risk_reward_con: 2.99,
      best_risk_reward: 2.99,
      tier: 2,
    },
  ];

  assert.deepEqual(
    filterAndSortScanResults(rows, { rr_threshold: 1.5, sort_by: 'div_yield', sort_dir: 'desc' }).map((r) => r.stock_id),
    ['2412', '2330']
  );
  assert.deepEqual(
    filterAndSortScanResults(rows, { rr_threshold: 1.5, sort_by: 'upside_best', sort_dir: 'desc' }).map((r) => r.stock_id),
    ['2330', '2412']
  );
  assert.deepEqual(
    filterAndSortScanResults(rows, { rr_threshold: 1.5, sort_by: 'price_lower_con', sort_dir: 'asc' }).map((r) => r.stock_id),
    ['2412', '2330']
  );
  assert.deepEqual(
    filterAndSortScanResults(rows, { rr_threshold: 1.5, sort_by: 'risk_reward_con', sort_dir: 'desc' }).map((r) => r.stock_id),
    ['2412', '2330']
  );

  const csv = formatScanResultsCsv(rows);
  assert.match(csv, /殖利率\(%\)/);
  assert.match(csv, /4\.5/);
});

test('index.html exposes market scan column mode toggle and keeps watchlist tab intact', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.match(html, /id="scan-results-table"/);
  assert.match(html, /id="btn-scan-col-compact"/);
  assert.match(html, /id="btn-scan-col-full"/);
  assert.match(html, /setScanColumnMode\('compact'\)/);
  assert.match(html, /setScanColumnMode\('full'\)/);
  assert.match(html, /class="sortable-th num-col col-extra" data-sort="div_yield"/);
  assert.match(html, /class="sortable-th num-col col-extra" data-sort="upside_best"/);
  assert.match(html, /class="sortable-th num-col col-extra" data-sort="price_lower_con"/);
  assert.match(html, /class="sortable-th num-col col-extra" data-sort="risk_reward_con"/);
  assert.match(html, /id="river-price-mode-tabs"/);
  assert.match(html, /switchRiverPriceMode\('unadjusted'\)/);
  assert.match(html, /switchRiverPriceMode\('adjusted'\)/);
  assert.match(html, /id="scan-preset-tabs"/);
  assert.match(html, /id="scan-filter-yield"/);
  assert.match(html, /id="btn-scan-reset"/);
  assert.match(html, /id="tab-watchlist"/);
  assert.match(html, /id="watchlist-table-body"/);
});
