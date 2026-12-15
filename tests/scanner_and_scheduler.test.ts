import test from 'node:test';
import assert from 'node:assert/strict';
import { filterAndSortScanResults, formatScanResultsCsv } from '../src/scanner.js';
import { HostRateLimiter } from '../src/httpClient.js';
import {
  decideScheduledSyncMode,
  getSchedulerStatus,
  shouldRecordSchedulerRun,
  updateSchedulerConfig,
} from '../src/scheduler.js';
import {
  mergeDailyBwibbuRow,
  normalizeDateDigits,
  normalizeFiscalYearQuarter,
  parseBwibbuRwdPayload,
  parseStockDayAllCsv,
  store,
} from '../src/store.js';
import { getExpectedLatestMopsQuarter, hasFreshLatestMopsQuarter } from '../src/mopsFetcher.js';
import { buildMopsSyncQueue } from '../src/mopsSync.js';

const SAMPLE_SCAN_ROWS: Record<string, unknown>[] = [
  {
    stock_id: '2330',
    company_name: '台積電',
    industry: '半導體業',
    industry_code: '24',
    valuation_mode: 'PE',
    price_current: 1050,
    cash_div: 18,
    eps_this_year: 45.2,
    eps_next_year: 54.0,
    revenue_growth_rate: 24.5,
    avg_net_margin: 39.2,
    price_lower_con: 920,
    price_upper_con: 1450,
    price_lower_sta: 950,
    price_upper_sta: 1500,
    risk_reward_con: 2.8,
    risk_reward_sta: 3.1,
    best_risk_reward: 3.1,
    tier: 3,
    classification: { label: '第三類：盈虧比大，財務指標幾乎符合', tier: 3 },
  },
  {
    stock_id: '2881',
    company_name: '富邦金',
    industry: '金融保險業',
    industry_code: '17',
    valuation_mode: 'PB',
    price_current: 88,
    cash_div: 3.5,
    eps_this_year: 9.2,
    eps_next_year: 9.8,
    revenue_growth_rate: 8.1,
    avg_net_margin: 0,
    price_lower_con: 78,
    price_upper_con: 110,
    price_lower_sta: 80,
    price_upper_sta: 112,
    risk_reward_con: 2.1,
    risk_reward_sta: 2.25,
    best_risk_reward: 2.25,
    tier: 2,
    classification: { label: '第二類：盈虧比大，財務指標部分符合', tier: 2 },
  },
  {
    stock_id: '1101',
    company_name: '台泥',
    industry: '水泥工業',
    industry_code: '01',
    valuation_mode: 'PE',
    price_current: 32,
    cash_div: 1.0,
    eps_this_year: 1.5,
    eps_next_year: 1.6,
    revenue_growth_rate: -3.2,
    avg_net_margin: 6.1,
    price_lower_con: 28,
    price_upper_con: 36,
    price_lower_sta: 29,
    price_upper_sta: 37,
    risk_reward_con: 1.1,
    risk_reward_sta: 1.2,
    best_risk_reward: 1.2,
    tier: 0,
    classification: { label: '不符合門檻（盈虧比不足）', tier: 0 },
  },
];

test('filterAndSortScanResults filters by RR, mode, industry, tier, min_growth, and search', () => {
  const defaultFiltered = filterAndSortScanResults(SAMPLE_SCAN_ROWS, { rr_threshold: 1.5 });
  assert.equal(defaultFiltered.length, 2);
  assert.equal(defaultFiltered[0].stock_id, '2330');

  const pbOnly = filterAndSortScanResults(SAMPLE_SCAN_ROWS, { rr_threshold: 1.0, mode: 'PB' });
  assert.equal(pbOnly.length, 1);
  assert.equal(pbOnly[0].stock_id, '2881');

  const highGrowth = filterAndSortScanResults(SAMPLE_SCAN_ROWS, { rr_threshold: 0, min_growth: 10 });
  assert.equal(highGrowth.length, 1);
  assert.equal(highGrowth[0].stock_id, '2330');

  const searchAsc = filterAndSortScanResults(SAMPLE_SCAN_ROWS, {
    rr_threshold: 0,
    sort_by: 'stock_id',
    sort_dir: 'asc',
  });
  assert.deepEqual(
    searchAsc.map((r) => r.stock_id),
    ['1101', '2330', '2881']
  );

  const bySearch = filterAndSortScanResults(SAMPLE_SCAN_ROWS, { rr_threshold: 0, search: '富邦' });
  assert.equal(bySearch.length, 1);
  assert.equal(bySearch[0].stock_id, '2881');
});

test('formatScanResultsCsv emits UTF-8 BOM and neutralizes CSV formula injection', () => {
  const maliciousRows = [
    {
      ...SAMPLE_SCAN_ROWS[0],
      company_name: '=CMD("calc")',
      industry: '+SUM(1,2)',
      classification: { label: '@evil,payload', tier: 3 },
    },
  ];
  const csv = formatScanResultsCsv(maliciousRows);
  assert.equal(csv.startsWith('\uFEFF'), true, 'CSV should include UTF-8 BOM');
  assert.ok(csv.includes(`'=CMD`), 'Leading = should be neutralized with single quote');
  assert.ok(csv.includes(`'+SUM`), 'Leading + should be neutralized with single quote');
  assert.ok(csv.includes(`"'@evil,payload"`), 'Leading @ with comma should be quoted and neutralized');
  const negCsv = formatScanResultsCsv([SAMPLE_SCAN_ROWS[2]]);
  assert.ok(negCsv.includes(',-3.2,'), 'Negative numbers should remain numeric in CSV');
});

test('HostRateLimiter caps concurrency and applies cooldown spacing', async () => {
  const limiter = new HostRateLimiter('test.local', { maxConcurrent: 2, minSpacingMs: 5 });
  let active = 0;
  let maxObserved = 0;

  await Promise.all(
    Array.from({ length: 6 }, () =>
      limiter.run(async () => {
        active += 1;
        maxObserved = Math.max(maxObserved, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
      })
    )
  );

  assert.equal(maxObserved, 2);
  const stats = limiter.getStats();
  assert.equal(stats.total_requests, 6);
  assert.equal(stats.active, 0);
});

test('scheduler config clamps out-of-range values and restores clean state', () => {
  const rawPrev = store.db.getMeta('scheduler_config');
  try {
    const updated = updateSchedulerConfig({
      enabled: false,
      post_market_hour: 99,
      post_market_minute: -5,
      stale_hours: 999,
    });
    assert.equal(updated.enabled, false);
    assert.equal(updated.post_market_hour, 23);
    assert.equal(updated.post_market_minute, 0);
    assert.equal(updated.stale_hours, 168);

    const status = getSchedulerStatus();
    assert.equal(status.enabled, false);
    assert.equal(status.post_market_time, '23:00');
  } finally {
    if (rawPrev !== null) {
      store.db.setMeta('scheduler_config', rawPrev);
    } else {
      updateSchedulerConfig({ enabled: true, post_market_hour: 15, post_market_minute: 15, stale_hours: 24 });
    }
  }
});

test('parseBwibbuRwdPayload and parseStockDayAllCsv normalize ROC fields, commas, and prevent stale date regression', () => {
  assert.equal(normalizeDateDigits('1151215'), '20261215');
  assert.equal(normalizeDateDigits('20261215'), '20261215');
  assert.equal(normalizeFiscalYearQuarter('115/3'), '2026Q3');

  const rwdRows = parseBwibbuRwdPayload({
    stat: 'OK',
    date: '20261215',
    fields: ['證券代號', '證券名稱', '收盤價', '殖利率(%)', '股利年度', '本益比', '股價淨值比', '財報年/季'],
    data: [
      ['2330', '台積電', '2,000.00', '1.10', 114, '20.36', '7.41', '115/3'],
      ['1213', '大飲', '6.89', '0.00', 114, '-', '0.65', '115/3'],
    ],
  });
  assert.equal(rwdRows.length, 2);
  assert.equal(rwdRows[0].close_price, 2000);
  assert.equal(rwdRows[0].pe_ratio, 20.36);
  assert.equal(rwdRows[0].fiscal_year_quarter, '2026Q3');
  assert.equal(rwdRows[1].pe_ratio, null);

  // Stale incoming row (20261214) must not overwrite newer row (20261215)
  const merged = mergeDailyBwibbuRow(rwdRows[0], { ...rwdRows[0], date: '20261214', close_price: 2010 });
  assert.equal(merged.close_price, 2000);
  assert.equal(merged.date, '20261215');

  const csvSample = [
    '日期,證券代號,證券名稱,成交股數,成交金額,開盤價,最高價,最低價,收盤價,漲跌價差,成交筆數',
    '"1151215","2330","台積電","30,000,000","60,000,000,000","2,000.00","2,015.00","1,990.00","2,000.00","-10.00","45,000"',
  ].join('\n');
  const parsedCsv = parseStockDayAllCsv(csvSample);
  assert.equal(parsedCsv.length, 1);
  assert.equal(parsedCsv[0].date, '20261215');
  assert.equal(parsedCsv[0].close_price, 2000);
});

test('getExpectedLatestMopsQuarter, hasFreshLatestMopsQuarter, and buildMopsSyncQueue enforce statutory freshness & priority', () => {
  const dec15 = new Date('2026-12-15T08:00:00Z');
  assert.deepEqual(getExpectedLatestMopsQuarter(dec15), { year: 2026, quarter: 3 });
  assert.deepEqual(getExpectedLatestMopsQuarter(new Date('2026-04-05T08:00:00Z')), { year: 2025, quarter: 4 });

  const makeMockRow = (year: number, quarter: number) => ({
    stock_id: '2330',
    year,
    quarter,
    revenue: 100,
    gross_profit: 50,
    operating_profit: 40,
    net_income: 35,
    eps_basic: 2,
    operating_expenses: 10,
    non_op_income_expenses: 0,
    total_assets: 500,
    total_liabilities: 100,
    total_equity: 400,
    current_assets: 200,
    current_liabilities: 50,
    cash_and_equivalents: 100,
    inventories: 30,
    accounts_receivable: 30,
    accounts_payable: 20,
    fixed_assets: 200,
    share_capital: 100,
    cfo: 45,
    cfi: -10,
    cff: -5,
    capex: 10,
    fcf: 35,
    auditor_opinion: '無保留意見',
    is_unqualified_opinion: 1,
    is_estimated: false,
  });

  // 4 older quarters without 2026Q3 must NOT be treated as fresh on 2026-12-15
  const stale4 = [makeMockRow(2025, 3), makeMockRow(2025, 4), makeMockRow(2026, 1), makeMockRow(2026, 2)];
  assert.equal(hasFreshLatestMopsQuarter(stale4, 4, dec15), false);

  const fresh4 = [makeMockRow(2025, 4), makeMockRow(2026, 1), makeMockRow(2026, 2), makeMockRow(2026, 3)];
  assert.equal(hasFreshLatestMopsQuarter(fresh4, 4, dec15), true);

  const reportsMap = new Map([
    ['1101', fresh4],
    ['2330', stale4],
    ['2317', stale4],
    ['2454', fresh4],
  ]);
  const queue = buildMopsSyncQueue(
    [
      { stock_id: '1101', company_name: '台泥', market_cap: 200 },
      { stock_id: '2317', company_name: '鴻海', market_cap: 2000 },
      { stock_id: '2330', company_name: '台積電', market_cap: 50000 },
      { stock_id: '2454', company_name: '聯發科', market_cap: 3000 },
    ],
    {
      watchlistIds: new Set(['2454', '2317']),
      mopsReportsByStock: reportsMap,
      now: dec15,
    }
  );
  // Watchlist missing latest (2317) -> Watchlist fresh (2454) -> Market stale (2330) -> Market fresh (1101)
  assert.deepEqual(
    queue.map((q) => q.stock_id),
    ['2317', '2454', '2330', '1101']
  );
});

test('decideScheduledSyncMode and shouldRecordSchedulerRun handle tiered sync and error guards', () => {
  const now = Date.parse('2026-12-15T08:00:00Z');
  assert.equal(decideScheduledSyncMode('從未同步', now), 'full');
  assert.equal(decideScheduledSyncMode('2026-12-01 08:00:00', now, 7), 'full');
  assert.equal(decideScheduledSyncMode('2026-12-14 08:00:00', now, 7), 'light');
  assert.equal(decideScheduledSyncMode('2026-12-14 08:00:00', now, 7, true), 'full');

  assert.equal(shouldRecordSchedulerRun({ critical_quote_ok: true }), true);
  assert.equal(shouldRecordSchedulerRun({ critical_quote_ok: false }), false);
});

