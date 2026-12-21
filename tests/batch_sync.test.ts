import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {
  decumulateSummaryQuarterIs,
  parseT163sb04Html,
  parseT163sb05Html,
  parseT163sb20Html,
  parseT21sc03Html,
} from '../src/mopsBatchFetcher.js';
import { isMopsRowUpgraded, mergeMopsReportPreferRicher } from '../src/mopsFetcher.js';
import { parseTwseFmnptkPayload } from '../src/financialHistoryFetcher.js';
import {
  isFinMindBlocked,
  resetFinMindCircuitBreaker,
  tripFinMindCircuitBreaker,
} from '../src/httpClient.js';
import { MopsReportRow } from '../src/store.js';
import { createApp } from '../server.js';

test('parseT21sc03Html parses domestic and KY monthly revenue rows accurately', () => {
  const sampleHtml = `
    <table>
      <tr><th>公司代號</th><th>公司名稱</th><th>當月營收</th><th>上月營收</th><th>去年當月營收</th><th>上月比較增減(%)</th><th>去年同月增減(%)</th><th>當月累計營收</th><th>去年累計營收</th><th>前期比較增減(%)</th><th>備註</th></tr>
      <tr><td>1789</td><td>神隆</td><td>312,450</td><td>280,100</td><td>295,000</td><td>11.55</td><td>5.92</td><td>2,450,120</td><td>2,300,000</td><td>6.53</td><td>-</td></tr>
      <tr><td>3661</td><td>世芯-KY</td><td>4,512,000</td><td>4,100,000</td><td>3,200,000</td><td>10.05</td><td>41.00</td><td>38,200,000</td><td>24,000,000</td><td>59.17</td><td>-</td></tr>
      <tr><td>合計</td><td></td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td>--</td><td></td></tr>
    </table>
  `;
  const rows = parseT21sc03Html(sampleHtml);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].stock_id, '1789');
  assert.equal(rows[0].company_name, '神隆');
  assert.equal(rows[0].rev_month, 312450);
  assert.equal(rows[0].rev_last_year, 295000);
  assert.equal(rows[0].rev_yoy_pct, 5.92);
  assert.equal(rows[1].stock_id, '3661');
  assert.equal(rows[1].rev_ytd, 38200000);
});

test('parseT163sb04Html / parseT163sb05Html / parseT163sb20Html parse general, bank, and FHC industry tables', () => {
  const emptyTbl = '<table><tr><th>公司代號</th><th>公司名稱</th></tr></table>';
  const genIsTbl = `
    <table>
      <tr><th>公司代號</th><th>公司名稱</th><th>營業收入</th><th>營業成本</th><th>營業毛利（毛損）</th><th>營業費用</th><th>營業利益（損失）</th><th>營業外收入及支出</th><th>稅前淨利（淨損）</th><th>本期淨利（淨損）</th><th>基本每股盈餘（元）</th></tr>
      <tr><td>1789</td><td>神隆</td><td>850,000</td><td>500,000</td><td>350,000</td><td>180,000</td><td>170,000</td><td>(12,000)</td><td>158,000</td><td>126,000</td><td>0.16</td></tr>
    </table>
  `;
  const fhcIsTbl = `
    <table>
      <tr><th>公司代號</th><th>公司名稱</th><th>淨收益</th><th>呆帳費用、承諾及保證責任準備提存</th><th>營業費用</th><th>繼續營業單位稅前淨利（淨損）</th><th>本期淨利（淨損）</th><th>基本每股盈餘（元）</th></tr>
      <tr><td>2881</td><td>富邦金</td><td>85,000,000</td><td>1,200,000</td><td>24,000,000</td><td>40,000,000</td><td>35,000,000</td><td>2.65</td></tr>
    </table>
  `;
  const fullIsHtml = emptyTbl + emptyTbl + emptyTbl + genIsTbl + fhcIsTbl + emptyTbl + emptyTbl;
  const isMap = parseT163sb04Html(fullIsHtml);
  const shenlongIs = isMap.get('1789');
  assert.ok(shenlongIs);
  assert.equal(shenlongIs.revenue, 850000);
  assert.equal(shenlongIs.gross_profit, 350000);
  assert.equal(shenlongIs.operating_expenses, 180000);
  assert.equal(shenlongIs.non_op_income_expenses, -12000);
  assert.equal(shenlongIs.net_income, 126000);
  assert.equal(shenlongIs.eps_basic, 0.16);

  const fhcIs = isMap.get('2881');
  assert.ok(fhcIs);
  assert.equal(fhcIs.revenue, 85000000);
  assert.equal(fhcIs.eps_basic, 2.65);

  const genBsTbl = `
    <table>
      <tr><th>公司代號</th><th>公司名稱</th><th>現金及約當現金</th><th>流動資產</th><th>非流動資產</th><th>資產總額</th><th>流動負債</th><th>負債總額</th><th>股本</th><th>權益總額</th></tr>
      <tr><td>1789</td><td>神隆</td><td>2,400,000</td><td>6,200,000</td><td>5,800,000</td><td>12,000,000</td><td>1,900,000</td><td>2,500,000</td><td>7,900,000</td><td>9,500,000</td></tr>
    </table>
  `;
  const bsMap = parseT163sb05Html(emptyTbl + emptyTbl + emptyTbl + genBsTbl);
  const bs = bsMap.get('1789');
  assert.ok(bs);
  assert.equal(bs.cash_and_equivalents, 2400000);
  assert.equal(bs.total_assets, 12000000);
  assert.equal(bs.total_liabilities, 2500000);
  assert.equal(bs.total_equity, 9500000);
  assert.equal(bs.share_capital, 7900000);

  const genCfTbl = `
    <table>
      <tr><th>公司代號</th><th>公司名稱</th><th>營業活動之淨現金流入（流出）</th><th>投資活動之淨現金流入（流出）</th><th>籌資活動之淨現金流入（流出）</th></tr>
      <tr><td>1789</td><td>神隆</td><td>420,000</td><td>(110,000)</td><td>(85,000)</td></tr>
    </table>
  `;
  const cfMap = parseT163sb20Html(emptyTbl + emptyTbl + emptyTbl + genCfTbl);
  const cf = cfMap.get('1789');
  assert.ok(cf);
  assert.equal(cf.cfo, 420000);
  assert.equal(cf.cfi, -110000);
  assert.equal(cf.cff, -85000);
});

test('decumulateSummaryQuarterIs converts H1 Q2 and 9M Q3 YTD to standalone quarters while keeping Q4 YTD', () => {
  const q1Parsed = {
    stock_id: '2439',
    revenue: 1000,
    gross_profit: 200,
    operating_profit: 80,
    operating_expenses: 120,
    non_op_income_expenses: 10,
    pretax_income: 90,
    net_income: 70,
    eps_basic: 0.35,
  };
  const h1Parsed = {
    stock_id: '2439',
    revenue: 2400,
    gross_profit: 500,
    operating_profit: 210,
    operating_expenses: 290,
    non_op_income_expenses: 25,
    pretax_income: 235,
    net_income: 190,
    eps_basic: 0.95,
  };
  const m9Parsed = {
    stock_id: '2439',
    revenue: 4000,
    gross_profit: 880,
    operating_profit: 380,
    operating_expenses: 500,
    non_op_income_expenses: 40,
    pretax_income: 420,
    net_income: 330,
    eps_basic: 1.65,
  };

  const ytdCache = new Map<string, typeof q1Parsed>([
    ['2439:2025:1', q1Parsed],
    ['2439:2025:2', h1Parsed],
  ]);

  const q2Standalone = decumulateSummaryQuarterIs('2439', 2025, 2, h1Parsed, [], ytdCache);
  assert.equal(q2Standalone.revenue, 1400);
  assert.equal(q2Standalone.net_income, 120);
  assert.equal(q2Standalone.eps_basic, 0.6);

  const q3FromBatch = decumulateSummaryQuarterIs('2439', 2025, 3, m9Parsed, [], ytdCache);
  assert.equal(q3FromBatch.revenue, 1600);
  assert.equal(q3FromBatch.net_income, 140);
  assert.equal(q3FromBatch.eps_basic, 0.7);

  // Also test fallback when Q1 & Q2 came from existing standalone store rows instead of current batch cache
  const existingRows = [
    { year: 2025, quarter: 1, ...q1Parsed, is_estimated: false } as unknown as MopsReportRow,
    { year: 2025, quarter: 2, ...q2Standalone, is_estimated: false } as unknown as MopsReportRow,
  ];
  const q3FromDb = decumulateSummaryQuarterIs('2439', 2025, 3, m9Parsed, existingRows, new Map());
  assert.equal(q3FromDb.revenue, 1600);
  assert.equal(q3FromDb.net_income, 140);

  // Q4 remains full-year YTD for store.getNormalizedMopsQuarters()
  const q4Preserved = decumulateSummaryQuarterIs('2439', 2025, 4, m9Parsed, existingRows, ytdCache);
  assert.equal(q4Preserved.revenue, 4000);
});

test('mergeMopsReportPreferRicher protects iXBRL granular fields from mops_summary nulls and lets iXBRL upgrade summary', () => {
  const richIxbrl: MopsReportRow = {
    stock_id: '2439',
    year: 2025,
    quarter: 2,
    revenue: 1400,
    gross_profit: 300,
    operating_profit: 130,
    net_income: 120,
    eps_basic: 0.6,
    operating_expenses: 170,
    selling_expenses: 55,
    rd_expenses: 48,
    non_op_income_expenses: 15,
    pretax_income: 145,
    total_assets: 10000,
    total_liabilities: 4000,
    total_equity: 6000,
    current_assets: 5500,
    current_liabilities: 3000,
    cash_and_equivalents: 1800,
    inventories: 950,
    accounts_receivable: 1200,
    accounts_payable: 700,
    bad_debt_allowance: 25,
    bad_debt_is_flow: 0,
    fixed_assets: 2600,
    share_capital: 2200,
    cfo: 350,
    cfi: -120,
    cff: -40,
    capex: 110,
    fcf: 240,
    auditor_opinion: '無保留意見(核閱)',
    is_unqualified_opinion: 1,
    is_estimated: false,
    data_source: 'mops_ixbrl',
    updated_at: '2026-12-01 00:00:00',
  };

  const summaryIncoming: MopsReportRow = {
    ...richIxbrl,
    selling_expenses: null,
    rd_expenses: null,
    inventories: null,
    accounts_receivable: null,
    accounts_payable: null,
    bad_debt_allowance: null,
    fixed_assets: null,
    capex: null,
    fcf: null,
    auditor_opinion: '無保留意見(MOPS彙總)',
    data_source: 'mops_summary',
    updated_at: '2026-12-20 00:00:00',
  };

  const keptRich = mergeMopsReportPreferRicher(richIxbrl, summaryIncoming);
  assert.equal(keptRich.data_source, 'mops_ixbrl');
  assert.equal(keptRich.rd_expenses, 48);
  assert.equal(keptRich.inventories, 950);
  assert.equal(keptRich.capex, 110);

  const upgradedFromSummary = mergeMopsReportPreferRicher(summaryIncoming, richIxbrl);
  assert.equal(upgradedFromSummary.data_source, 'mops_ixbrl');
  assert.equal(upgradedFromSummary.rd_expenses, 48);

  assert.equal(isMopsRowUpgraded(summaryIncoming, false), true);
  assert.equal(isMopsRowUpgraded(summaryIncoming, true), false);
  assert.equal(isMopsRowUpgraded(richIxbrl, true), true);
});

test('parseTwseFmnptkPayload extracts annual prices from tables[0] with ROC year conversion', () => {
  const payload = {
    stat: 'OK',
    tables: [
      {
        fields: ['年度', '成交股數', '成交金額', '成交筆數', '最高價', '日期', '最低價', '日期', '收盤平均價'],
        data: [
          ['112', '100,000,000', '3,000,000,000', '50,000', '38.50', '112/11/02', '28.10', '112/01/05', '32.45'],
          ['113', '120,000,000', '4,200,000,000', '60,000', '45.20', '113/07/12', '33.00', '113/02/15', '39.80'],
          ['114', '140,000,000', '5,000,000,000', '70,000', '49.90', '114/09/18', '35.50', '114/04/07', '41.20'],
        ],
      },
    ],
  };
  const rows = parseTwseFmnptkPayload('1316', payload);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((r) => [r.year, r.year_tw, r.price_high, r.price_low, r.avg_close]),
    [
      [2025, '114', 49.9, 35.5, 41.2],
      [2024, '113', 45.2, 33, 39.8],
      [2023, '112', 38.5, 28.1, 32.45],
    ]
  );
});

test('FinMind circuit breaker blocks subsequent requests cleanly until reset', () => {
  resetFinMindCircuitBreaker();
  assert.equal(isFinMindBlocked(), false);
  tripFinMindCircuitBreaker(60_000, 'HTTP 403 ip banned');
  assert.equal(isFinMindBlocked(), true);
  resetFinMindCircuitBreaker();
  assert.equal(isFinMindBlocked(), false);
});

test('Unified workflow status & index.html remove 2330 default and expose shared progress UI hooks', async () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
  assert.equal(html.includes('id="input-stock-id" type="text" placeholder="2330'), false);
  assert.equal(/id="input-stock-id"[^>]*value="2330"/.test(html), false);
  assert.ok(html.includes('id="single-empty-state"'));
  assert.ok(html.includes('id="sh-empty-state"'));
  assert.ok(html.includes('id="workflow-steps-grid"'));
  assert.ok(html.includes('id="btn-shared-open-sync-modal"'));
  assert.ok(html.includes('id="btn-shared-stop-sync"'));

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const wfResp = await fetch(`http://127.0.0.1:${port}/api/workflow/status`);
    assert.equal(wfResp.status, 200);
    const wfJson = await wfResp.json();
    assert.equal(wfJson.success, true);
    assert.ok(['idle', 'sync', 'scan'].includes(wfJson.data.active_mode));
    assert.ok(wfJson.data.sync && 'workflow_phase' in wfJson.data.sync);
    assert.ok(wfJson.data.scan && 'is_scanning' in wfJson.data.scan);

    const scanStatusResp = await fetch(`http://127.0.0.1:${port}/api/scan/status`);
    assert.equal(scanStatusResp.status, 200);
    const scanJson = await scanStatusResp.json();
    assert.ok(scanJson.data.sync_status && 'workflow_phase' in scanJson.data.sync_status);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
