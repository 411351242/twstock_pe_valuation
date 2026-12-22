import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeStrictMarketScan,
  filterAndSortScanResults,
  formatScanResultsCsv,
  validateBenchmarkDate,
} from '../src/scanner.js';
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
import {
  evaluateStockMopsNeed,
  getExpectedLatestMopsQuarter,
  hasFreshLatestMopsQuarter,
} from '../src/mopsFetcher.js';
import {
  classifyCompanyFilingProfile,
  getFilingSeasonStatus,
  getQuarterFilingSchedule,
  isLeapYear,
} from '../src/mopsCalendar.js';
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

  // min_yield computes cash_div / price_current * 100 fallback when div_yield is absent
  // 2881: 3.5 / 88 * 100 = 3.98%; 1101: 1.0 / 32 * 100 = 3.125%; 2330: 18 / 1050 * 100 = 1.71%
  const highYield = filterAndSortScanResults(SAMPLE_SCAN_ROWS, { rr_threshold: 0, min_yield: 3.5 });
  assert.deepEqual(
    highYield.map((r) => r.stock_id),
    ['2881']
  );

  const byIds = filterAndSortScanResults(SAMPLE_SCAN_ROWS, { rr_threshold: 0, stock_ids: ['1101', '2330'] });
  assert.deepEqual(
    byIds.map((r) => r.stock_id),
    ['2330', '1101']
  );

  const emptyWatchlist = filterAndSortScanResults(SAMPLE_SCAN_ROWS, { rr_threshold: 0, stock_ids: ['__NONE__'] });
  assert.equal(emptyWatchlist.length, 0);

  const peWhenPbDisabled = filterAndSortScanResults(SAMPLE_SCAN_ROWS, {
    rr_threshold: 0,
    mode: 'ALL',
    include_pb: false,
  });
  assert.deepEqual(
    peWhenPbDisabled.map((r) => r.stock_id),
    ['2330', '1101']
  );

  const multiTierRows = [
    { ...SAMPLE_SCAN_ROWS[0], stock_id: 'T4', tier: 4, 分類等級: 4 },
    { ...SAMPLE_SCAN_ROWS[0], stock_id: 'T3', tier: 3, 分類等級: 3 },
    { ...SAMPLE_SCAN_ROWS[0], stock_id: 'T2', tier: 2, 分類等級: 2 },
  ];
  const tier3Plus = filterAndSortScanResults(multiTierRows, { rr_threshold: 0, tier: '3,4' });
  assert.deepEqual(
    tier3Plus.map((r) => r.stock_id),
    ['T4', 'T3']
  );
  const tier4Only = filterAndSortScanResults(multiTierRows, { rr_threshold: 0, tier: '4' });
  assert.deepEqual(
    tier4Only.map((r) => r.stock_id),
    ['T4']
  );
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
      targetQuarters: 4,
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

function makeMockEvalResult(stockId: string, rr = 2.0): Record<string, unknown> {
  return {
    status: '完成',
    stock_id: stockId,
    company_name: `公司${stockId}`,
    industry: '半導體業',
    valuation_mode: 'PE',
    price_current: 100,
    cash_div: 2,
    eps_this_year: 5,
    eps_next_year: 6,
    revenue_growth_rate: 0.2,
    avg_net_margin: 0.25,
    price_range_conservative: { price_lower: 90, price_upper: 120 },
    price_range_static_pe: { price_lower: 90, price_upper: 120 },
    rr_conservative: { upside: 0.22, downside: 0.08, risk_reward: rr, ref_price: 98 },
    rr_static_pe: { upside: 0.22, downside: 0.08, risk_reward: rr, ref_price: 98 },
    winning_scenario: 'conservative',
    best_risk_reward: rr,
    classification: { label: '第三類：盈虧比大，財務指標幾乎符合', tier: 3 },
  };
}

function makeTargets(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    stock_id: String(1000 + i),
    company_name: `測試${i}`,
    short_name: `測試${i}`,
    industry_name: '半導體業',
    industry_code: '24',
    shares_outstanding: 100_000_000,
  }));
}

test('validateBenchmarkDate rejects invalid, future, empty, and regressed dates', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  assert.equal(validateBenchmarkDate('20261218', '20261217', now).valid, true);
  assert.equal(validateBenchmarkDate('20261218', '20261218', now).valid, true);
  assert.equal(validateBenchmarkDate('', null, now).valid, false);
  assert.equal(validateBenchmarkDate('20260230', null, now).valid, false);
  assert.equal(validateBenchmarkDate('20261225', null, now).valid, false);
  assert.equal(validateBenchmarkDate('20261217', '20261218', now).valid, false);
});

test('executeStrictMarketScan reads only local DB (zero external fetches) and lists missing stocks cleanly', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('Market scan must NEVER trigger external HTTP fetch');
  }) as typeof fetch;

  try {
    const targets = makeTargets(5);
    const missingMap = new Map<string, string[]>([
      ['1003', ['最新收盤價 (daily_bwibbu)', '近14季財報 (4/14)']],
      ['1004', ['近24個月營收 (6/24)']],
    ]);

    const res = await executeStrictMarketScan(
      { include_pb: false, rr_threshold: 1.5 },
      {
        getTargets: () => targets,
        getBenchmarkDate: () => '20261218',
        getPrevBenchmarkDate: () => null,
        setLastBenchmarkDate: () => {},
        checkCompleteness: (sid: string) => {
          const miss = missingMap.get(sid);
          return miss ? { complete: false, missing_fields: miss } : { complete: true, missing_fields: [] };
        },
        evaluateStock: ({ stock_id }) => {
          if (stock_id === '1002') return { status: '跳過', reason: '非適用產業' };
          return makeMockEvalResult(stock_id, stock_id === '1000' ? 3.2 : 2.1);
        },
        nowMs: () => Date.parse('2026-12-18T10:00:00Z'),
      }
    );

    assert.equal(fetchCalled, false);
    assert.equal(res.aborted, false);
    assert.equal(res.db_only, true);
    assert.equal(res.cache_hit, false);
    assert.equal(res.total_scanned, 5);
    assert.equal(res.complete_count, 3);
    assert.equal(res.evaluated_count, 2);
    assert.equal(res.skipped_count, 1);
    assert.equal(res.missing_count, 2);
    assert.equal(res.coverage_summary.coverage_pct, 60);
    assert.deepEqual(
      res.results.map((r) => r.stock_id),
      ['1000', '1001']
    );
    assert.deepEqual(res.missing_stocks, [
      {
        stock_id: '1003',
        company_name: '測試3',
        industry: '半導體業',
        industry_code: '24',
        missing_fields: ['最新收盤價 (daily_bwibbu)', '近14季財報 (4/14)'],
      },
      {
        stock_id: '1004',
        company_name: '測試4',
        industry: '半導體業',
        industry_code: '24',
        missing_fields: ['近24個月營收 (6/24)'],
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('executeStrictMarketScan completes partial DB sets and aborts cleanly on DB failure limit or batch timeout', async () => {
  // Case A: Partial DB completion succeeds cleanly without aborting
  const partialRes = await executeStrictMarketScan(
    { rr_threshold: 1.0 },
    {
      getTargets: () => makeTargets(10),
      getBenchmarkDate: () => '20261218',
      getPrevBenchmarkDate: () => null,
      setLastBenchmarkDate: () => {},
      checkCompleteness: (sid) =>
        sid === '1000'
          ? { complete: true, missing_fields: [] }
          : { complete: false, missing_fields: ['近14季財報 (0/14)'] },
      evaluateStock: ({ stock_id }) => makeMockEvalResult(stock_id, 2.5),
      nowMs: () => Date.parse('2026-12-18T10:00:00Z'),
    }
  );
  assert.equal(partialRes.aborted, false);
  assert.equal(partialRes.complete_count, 1);
  assert.equal(partialRes.evaluated_count, 1);
  assert.equal(partialRes.missing_count, 9);
  assert.equal(partialRes.missing_stocks.length, 9);

  // Case B: Consecutive DB failures >= limit -> aborts cleanly
  const dbAbort = await executeStrictMarketScan(
    { rr_threshold: 1.0 },
    {
      getTargets: () => makeTargets(5),
      getBenchmarkDate: () => '20261218',
      getPrevBenchmarkDate: () => null,
      setLastBenchmarkDate: () => {},
      checkCompleteness: () => ({ complete: true, missing_fields: [] }),
      evaluateStock: () => {
        throw new Error('SQLITE_BUSY: database is locked');
      },
      nowMs: () => Date.parse('2026-12-18T10:00:00Z'),
      dbConsecutiveFailLimit: 5,
    }
  );
  assert.equal(dbAbort.aborted, true);
  assert.equal(dbAbort.error_code, 'DB_FAILURE_LIMIT');

  // Case C: Batch timeout -> aborts cleanly
  let fakeClock = Date.parse('2026-12-18T10:00:00Z');
  const timeoutAbort = await executeStrictMarketScan(
    { rr_threshold: 1.0 },
    {
      getTargets: () => makeTargets(3),
      getBenchmarkDate: () => '20261218',
      getPrevBenchmarkDate: () => null,
      setLastBenchmarkDate: () => {},
      checkCompleteness: () => ({ complete: true, missing_fields: [] }),
      evaluateStock: ({ stock_id }) => {
        fakeClock += 2 * 60 * 1000;
        return makeMockEvalResult(stock_id, 2.0);
      },
      nowMs: () => fakeClock,
      batchTimeoutMs: 2 * 60 * 1000,
    }
  );
  assert.equal(timeoutAbort.aborted, true);
  assert.equal(timeoutAbort.error_code, 'BATCH_TIMEOUT');
});

test('mopsCalendar enforces Taiwan statutory filing deadlines across company types and leap years', () => {
  assert.equal(isLeapYear(2024), true);
  assert.equal(isLeapYear(2026), false);

  const generalCo = {
    stock_id: '2317',
    company_name: '鴻海精密工業股份有限公司',
    short_name: '鴻海',
    industry_code: '31',
    industry_name: '其他電子業',
    paid_capital: 5_000_000_000, // 50億 (<100億 for testing general rule)
  };
  const largeCapCo = {
    stock_id: '2330',
    company_name: '台灣積體電路製造股份有限公司',
    short_name: '台積電',
    industry_code: '24',
    industry_name: '半導體業',
    paid_capital: 259_323_649_700,
  };
  const fhcCo = {
    stock_id: '2881',
    company_name: '富邦金融控股股份有限公司',
    short_name: '富邦金',
    industry_code: '17',
    industry_name: '金融保險業',
    paid_capital: 156_073_549_520,
  };
  const bankCo = {
    stock_id: '2801',
    company_name: '彰化商業銀行股份有限公司',
    short_name: '彰銀',
    industry_code: '17',
    industry_name: '金融保險業',
    paid_capital: 112_000_000_000,
  };
  const kyCo = {
    stock_id: '3661',
    company_name: '世芯電子股份有限公司',
    short_name: '世芯-KY',
    industry_code: '24',
    industry_name: '半導體業',
    paid_capital: 800_000_000,
  };

  assert.deepEqual(classifyCompanyFilingProfile(fhcCo), {
    is_financial: true,
    is_financial_holding: true,
    is_ky_stock: false,
    is_large_capital: true,
  });
  assert.equal(classifyCompanyFilingProfile(bankCo).is_financial_holding, false);
  assert.equal(classifyCompanyFilingProfile(bankCo).is_financial, true);
  assert.equal(classifyCompanyFilingProfile(kyCo).is_ky_stock, true);
  assert.equal(classifyCompanyFilingProfile(largeCapCo).is_large_capital, true);

  // Annual report 75-day rule: leap year 2024 (for 2023 Q4) -> 2024-03-15; non-leap 2026 (for 2025 Q4) -> 2026-03-16
  assert.equal(
    getQuarterFilingSchedule(2023, 4, classifyCompanyFilingProfile(largeCapCo), new Date('2024-03-16T04:00:00Z')).deadline,
    '2024-03-15'
  );
  const mar20_2026 = new Date('2026-03-20T04:00:00Z');
  assert.equal(
    getQuarterFilingSchedule(2025, 4, classifyCompanyFilingProfile(largeCapCo), mar20_2026).phase,
    'past_deadline'
  );
  assert.equal(
    getQuarterFilingSchedule(2025, 4, classifyCompanyFilingProfile(generalCo), mar20_2026).phase,
    'in_window'
  );

  // Q1: general 5/15 vs FHC 5/30
  const may20 = new Date('2026-05-20T04:00:00Z');
  assert.deepEqual(getExpectedLatestMopsQuarter(may20, generalCo), { year: 2026, quarter: 1 });
  assert.deepEqual(getExpectedLatestMopsQuarter(may20, fhcCo), { year: 2025, quarter: 4 });

  // Q2: general 8/14 vs financial & KY 8/31
  const aug20 = new Date('2026-08-20T04:00:00Z');
  assert.deepEqual(getExpectedLatestMopsQuarter(aug20, generalCo), { year: 2026, quarter: 2 });
  assert.deepEqual(getExpectedLatestMopsQuarter(aug20, bankCo), { year: 2026, quarter: 1 });
  assert.deepEqual(getExpectedLatestMopsQuarter(aug20, kyCo), { year: 2026, quarter: 1 });

  // Q3: general 11/14 vs FHC 11/29
  const nov20 = new Date('2026-11-20T04:00:00Z');
  assert.deepEqual(getExpectedLatestMopsQuarter(nov20, generalCo), { year: 2026, quarter: 3 });
  assert.deepEqual(getExpectedLatestMopsQuarter(nov20, fhcCo), { year: 2026, quarter: 2 });
});

test('evaluateStockMopsNeed and buildMopsSyncQueue prioritize overdue stocks over in-window probes without memory cooldowns', () => {
  const aug20 = new Date('2026-08-20T04:00:00Z');
  const makeRow = (year: number, quarter: number) => ({
    stock_id: 'TEST',
    year,
    quarter,
    revenue: 100,
    gross_profit: 40,
    operating_profit: 30,
    net_income: 25,
    eps_basic: 1.5,
    operating_expenses: 10,
    non_op_income_expenses: 0,
    pretax_income: 30,
    total_assets: 500,
    total_liabilities: 100,
    total_equity: 400,
    current_assets: 200,
    current_liabilities: 50,
    cash_and_equivalents: 100,
    inventories: 20,
    accounts_receivable: 20,
    accounts_payable: 10,
    fixed_assets: 200,
    share_capital: 100,
    cfo: 30,
    cfi: -5,
    cff: -5,
    capex: 5,
    fcf: 25,
    auditor_opinion: '無保留意見',
    is_unqualified_opinion: 1,
    is_estimated: false,
  });

  const kyComp = {
    stock_id: '3661',
    company_name: '世芯-KY',
    short_name: '世芯-KY',
    industry_code: '24',
    paid_capital: 800_000_000,
  };
  const genComp = {
    stock_id: '2330',
    company_name: '台積電',
    short_name: '台積電',
    industry_code: '24',
    paid_capital: 259_323_649_700,
  };

  const upToQ1 = [makeRow(2025, 2), makeRow(2025, 3), makeRow(2025, 4), makeRow(2026, 1)];

  // On 8/20: 2330 is overdue for Q2 (8/14 passed); 3661-KY is in-window for Q2 (8/31 not passed yet)
  const genNeed = evaluateStockMopsNeed('2330', upToQ1, 4, aug20, genComp);
  assert.equal(genNeed.needs_overdue_sync, true);
  assert.equal(genNeed.needs_in_window_probe, false);

  const kyNeed = evaluateStockMopsNeed('3661', upToQ1, 4, aug20, kyComp);
  assert.equal(kyNeed.needs_overdue_sync, false);
  assert.equal(kyNeed.needs_in_window_probe, true);

  // Queue places overdue market stock (2330) ahead of in-window KY stock (3661)
  const queue = buildMopsSyncQueue(
    [
      { stock_id: '3661', company_name: '世芯-KY', market_cap: 99999 },
      { stock_id: '2330', company_name: '台積電', market_cap: 50000 },
    ],
    {
      companiesByStock: new Map([
        ['3661', kyComp],
        ['2330', genComp],
      ]),
      mopsReportsByStock: new Map([
        ['3661', upToQ1],
        ['2330', upToQ1],
      ]),
      targetQuarters: 4,
      now: aug20,
    }
  );
  assert.deepEqual(queue.map((q) => q.stock_id), ['2330', '3661']);
});

test('scheduler seasonal cadence adapts full sync interval between filing season and off-season and upgrades across deadlines', () => {
  const inSeason = getFilingSeasonStatus(new Date('2026-05-12T04:00:00Z'));
  assert.equal(inSeason.in_filing_season, true);
  assert.equal(inSeason.recommended_full_sync_interval_days, 2);

  const offSeason = getFilingSeasonStatus(new Date('2026-07-10T04:00:00Z'));
  assert.equal(offSeason.in_filing_season, false);
  assert.equal(offSeason.recommended_full_sync_interval_days, 14);

  // During filing season (5/12): 3 days old -> triggers full
  assert.equal(
    decideScheduledSyncMode('2026-05-09 08:00:00', Date.parse('2026-05-12T08:00:00Z')),
    'full'
  );
  // During off-season (7/10): 7 days old -> stays light (until 14 days)
  assert.equal(
    decideScheduledSyncMode('2026-07-03 08:00:00', Date.parse('2026-07-10T08:00:00Z')),
    'light'
  );
  // Crossing a statutory deadline (5/15 24:00 Taipei) triggers full even 1 day after last full sync
  assert.equal(
    decideScheduledSyncMode('2026-05-15 10:00:00', Date.parse('2026-05-16T01:00:00+08:00')),
    'full'
  );
});




