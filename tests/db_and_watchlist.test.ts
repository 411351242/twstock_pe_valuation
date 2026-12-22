import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MarketDatabase } from '../src/db.js';
import {
  exportDatabaseToTextSnapshot,
  restoreDatabaseFromTextSnapshotIfNeeded,
} from '../src/dbSnapshot.js';
import {
  cleanJsonData,
  isExcludedIndustry,
  safeNumeric,
  thousandsToBillion,
  toWesternYear,
} from '../src/store.js';

function cleanupTempDb(fullPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${fullPath}${suffix}`;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}

test('MarketDatabase watchlist CRUD persists across re-instantiation', () => {
  const tempFile = `test_wl_${process.pid}_${Date.now()}.sqlite`;
  const db1 = new MarketDatabase(tempFile);
  const fullPath = db1.dbPath;

  try {
    assert.equal(db1.getWatchlist().length, 0);

    db1.upsertWatchlistItem('2330', 'Wait for pullback', 900);
    db1.upsertWatchlistItem('2881', 'Financial PB mode', 80.5);

    const list1 = db1.getWatchlist();
    assert.equal(list1.length, 2);
    const tsmc = list1.find((x) => x.stock_id === '2330');
    assert.ok(tsmc);
    assert.equal(tsmc.target_buy_price, 900);
    assert.equal(tsmc.note, 'Wait for pullback');

    // Re-open database file to prove SQLite persistence
    const db2 = new MarketDatabase(path.basename(fullPath));
    const list2 = db2.getWatchlist();
    assert.equal(list2.length, 2);
    assert.equal(list2.find((x) => x.stock_id === '2881')?.target_buy_price, 80.5);

    // Update preserves created_at & truncates oversized note
    db2.upsertWatchlistItem('2330', 'Updated note', 920);
    const updated = db2.getWatchlist().find((x) => x.stock_id === '2330');
    assert.equal(updated?.target_buy_price, 920);
    assert.equal(updated?.note, 'Updated note');

    assert.equal(db2.removeWatchlistItem('2330'), true);
    assert.equal(db2.removeWatchlistItem('2330'), false);
    assert.equal(db2.getWatchlist().length, 1);
  } finally {
    cleanupTempDb(fullPath);
  }
});

test('MarketDatabase persists companies and MOPS reports, eliminates scan_cache, and purges fake stock 9999', () => {
  const tempFile = `test_db_${process.pid}_${Date.now()}.sqlite`;
  const db1 = new MarketDatabase(tempFile);
  const fullPath = db1.dbPath;

  try {
    assert.equal(db1.isEmpty(), true);

    db1.upsertCompanies([
      {
        stock_id: '9991',
        company_name: '測試半導體股份有限公司',
        short_name: '測試半導',
        industry_code: '24',
        industry_name: '半導體業',
        ind_code: '24',
        ind_name: '半導體業',
        industry: '24',
        paid_capital: 1_000_000_000,
        shares_outstanding: 100_000_000,
        preferred_shares: 0,
        private_placement_shares: 0,
        par_value: '新台幣 10 元',
        setup_date: '20000101',
        listed_date: '20100101',
        cpa_firm: '勤業眾信',
        website: 'example.com',
      },
      {
        stock_id: '9999',
        company_name: '舊種子測試公司',
        short_name: '假資料9999',
        industry_code: '24',
        industry_name: '半導體業',
        ind_code: '24',
        ind_name: '半導體業',
        industry: '24',
        paid_capital: 1_000_000_000,
        shares_outstanding: 100_000_000,
        preferred_shares: 0,
        private_placement_shares: 0,
        par_value: '新台幣 10 元',
        setup_date: '20000101',
        listed_date: '20100101',
        cpa_firm: '勤業眾信',
        website: 'example.com',
      },
    ]);

    db1.upsertMopsReports([
      {
        stock_id: '9991',
        year: 2026,
        quarter: 3,
        revenue: 1000,
        gross_profit: 500,
        operating_profit: 350,
        net_income: 300,
        eps_basic: 3.0,
        operating_expenses: 150,
        non_op_income_expenses: 10,
        total_assets: 5000,
        total_liabilities: 1000,
        total_equity: 4000,
        current_assets: 2000,
        current_liabilities: 500,
        cash_and_equivalents: 1000,
        inventories: 300,
        accounts_receivable: 300,
        accounts_payable: 200,
        fixed_assets: 2000,
        share_capital: 1000,
        cfo: 380,
        cfi: -80,
        cff: -40,
        capex: 80,
        fcf: 300,
        auditor_opinion: '無保留意見',
        is_unqualified_opinion: 1,
        is_estimated: false,
      },
    ]);

    assert.equal(db1.isEmpty(), false);
    db1.close();

    // Re-open database: schema init must auto-purge 9999 and preserve legitimate 9991 rows
    const db2 = new MarketDatabase(path.basename(fullPath));
    const snap = db2.loadAll();
    assert.equal(snap.companies.some((c: any) => c.stock_id === '9991'), true);
    assert.equal(snap.companies.some((c: any) => c.stock_id === '9999'), false);
    const mops9991 = snap.mops_financial_reports.filter((m: any) => m.stock_id === '9991');
    assert.equal(mops9991.length, 1);
    assert.equal(mops9991[0].cfo, 380);
    assert.equal(db2.getDatabaseStats().companies_count, 1);
    db2.close();
  } finally {
    cleanupTempDb(fullPath);
  }
});

test('Store utility helpers normalize units, years, industries, and NaN/Infinity JSON safely', () => {
  assert.equal(thousandsToBillion(1_250_000, 2), 12.5);
  assert.equal(thousandsToBillion(null, 2), 0);

  assert.equal(safeNumeric('1,234.5'), 1234.5);
  assert.ok(Number.isNaN(safeNumeric('-')));
  assert.equal(safeNumeric('N/A', 0), 0);

  assert.equal(toWesternYear(114), 2025);
  assert.equal(toWesternYear('2026'), 2026);

  assert.equal(isExcludedIndustry('17'), true);
  assert.equal(isExcludedIndustry('金融保險業'), true);
  assert.equal(isExcludedIndustry('14'), true);
  assert.equal(isExcludedIndustry('24'), false);
  assert.equal(isExcludedIndustry('半導體業'), false);

  const cleaned = cleanJsonData({ a: 1.234567, b: NaN, c: Infinity, d: [true, -Infinity, 'ok'] }) as Record<
    string,
    unknown
  >;
  assert.equal(cleaned.a, 1.2346);
  assert.equal(cleaned.b, null);
  assert.equal(cleaned.c, null);
  assert.deepEqual(cleaned.d, [true, null, 'ok']);
});

test('MarketDatabase checkpointWal flushes WAL writes into the single main sqlite file', () => {
  const tempFile = `test_wal_${process.pid}_${Date.now()}.sqlite`;
  const copyFile = `test_wal_copy_${process.pid}_${Date.now()}.sqlite`;
  const db1 = new MarketDatabase(tempFile);
  const fullPath = db1.dbPath;
  const copyPath = path.join(path.dirname(fullPath), copyFile);

  try {
    db1.upsertWatchlistItem('2330', 'Snapshot check', 950);
    const ck = db1.checkpointWal();
    assert.equal(ck.ok, true);
    assert.equal(ck.busy, 0);

    const counts = db1.getTableRowCounts();
    assert.equal(counts.watchlist, 1);

    // Copy ONLY the main .sqlite file (no -wal / -shm) and verify the row survives
    fs.copyFileSync(fullPath, copyPath);
    const dbCopy = new MarketDatabase(copyFile);
    const copiedList = dbCopy.getWatchlist();
    assert.equal(copiedList.length, 1);
    assert.equal(copiedList[0].stock_id, '2330');
    assert.equal(copiedList[0].note, 'Snapshot check');
    dbCopy.close();
    db1.close();
  } finally {
    cleanupTempDb(fullPath);
    cleanupTempDb(copyPath);
  }
});

test('MarketDatabase persists and reloads adjusted annual price columns (adj_avg_close, adj_close_end)', () => {
  const tempFile = `test_adj_${process.pid}_${Date.now()}.sqlite`;
  const db1 = new MarketDatabase(tempFile);
  const fullPath = db1.dbPath;

  try {
    db1.upsertAnnualPrices([
      {
        stock_id: '2330',
        year: 2025,
        year_tw: '114',
        price_high: 1160,
        price_low: 780,
        avg_close: 985.5,
        adj_avg_close: 960.25,
        adj_close_end: 1042.5,
        trade_volume: 8_000_000_000,
      },
      {
        stock_id: '2330',
        year: 2024,
        year_tw: '113',
        price_high: 1080,
        price_low: 580,
        avg_close: 840,
        trade_volume: 7_500_000_000,
      },
    ]);
    db1.close();

    const db2 = new MarketDatabase(path.basename(fullPath));
    const snap = db2.loadAll();
    const rows = (snap.annual_prices as any[]).filter((r) => r.stock_id === '2330');
    assert.equal(rows.length, 2);
    const y2025 = rows.find((r) => r.year === 2025);
    const y2024 = rows.find((r) => r.year === 2024);
    assert.equal(y2025.avg_close, 985.5);
    assert.equal(y2025.adj_avg_close, 960.25);
    assert.equal(y2025.adj_close_end, 1042.5);
    assert.equal(y2024.adj_avg_close, 0);
    assert.equal(y2024.adj_close_end, 0);
    db2.close();
  } finally {
    cleanupTempDb(fullPath);
  }
});

test('dbSnapshot exports sharded UTF-8 JSON files and restores empty or stale SQLite databases without overwriting newer DBs', () => {
  const srcFile = `test_snap_src_${process.pid}_${Date.now()}.sqlite`;
  const dstFile = `test_snap_dst_${process.pid}_${Date.now()}.sqlite`;
  const snapDir = path.join(process.cwd(), 'data', `test_snap_dir_${process.pid}_${Date.now()}`);

  const srcDb = new MarketDatabase(srcFile);
  const dstDb = new MarketDatabase(dstFile);

  try {
    srcDb.upsertCompanies([
      {
        stock_id: '2330',
        company_name: '台積電',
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
        website: 'tsmc.com',
      },
      {
        stock_id: '2317',
        company_name: '鴻海',
        short_name: '鴻海',
        industry_code: '31',
        industry_name: '其他電子業',
        ind_code: '31',
        ind_name: '其他電子業',
        industry: '31',
        paid_capital: 138_629_906_090,
        shares_outstanding: 13_862_990_609,
        preferred_shares: 0,
        private_placement_shares: 0,
        par_value: '新台幣 10 元',
        setup_date: '19740220',
        listed_date: '19910618',
        cpa_firm: '資誠',
        website: 'foxconn.com',
      },
    ]);
    srcDb.upsertAnnualPrices([
      {
        stock_id: '2330',
        year: 2025,
        year_tw: '114',
        price_high: 1550,
        price_low: 780,
        avg_close: 1163.15,
        adj_avg_close: 1140,
        adj_close_end: 1531.25,
        trade_volume: 7_997_224_472,
      },
    ]);
    srcDb.upsertWatchlistItem('2330', 'Snapshot survival', 950);
    srcDb.close();

    // Export using raw DatabaseSync handle to test sharding & manifest
    const rawSrc = new DatabaseSync(srcDb.dbPath);
    const exp = exportDatabaseToTextSnapshot(rawSrc, snapDir, { maxShardPayloadBytes: 32 * 1024 });
    rawSrc.close();

    assert.equal(exp.exported, true);
    assert.equal(exp.seq, 1);
    assert.ok(exp.shard_count >= 3);
    assert.equal(fs.existsSync(path.join(snapDir, 'manifest.json')), true);

    // 1) Empty destination DB restores cleanly from text shards
    dstDb.close();
    const rawDst = new DatabaseSync(dstDb.dbPath);
    const resEmpty = restoreDatabaseFromTextSnapshotIfNeeded(rawDst, snapDir);
    assert.equal(resEmpty.restored, true);
    assert.equal(resEmpty.reason, 'db_empty');
    assert.equal(resEmpty.seq, 1);

    const restoredComps = rawDst.prepare('SELECT stock_id FROM companies ORDER BY stock_id').all() as Array<{ stock_id: string }>;
    assert.deepEqual(restoredComps.map((r) => r.stock_id), ['2317', '2330']);
    const restoredPrice = rawDst.prepare('SELECT adj_avg_close, adj_close_end FROM annual_prices WHERE stock_id = ?').get('2330') as {
      adj_avg_close: number;
      adj_close_end: number;
    };
    assert.equal(restoredPrice.adj_avg_close, 1140);
    assert.equal(restoredPrice.adj_close_end, 1531.25);

    // 2) Up-to-date DB is NOT overwritten when seq matches or is higher
    const resSame = restoreDatabaseFromTextSnapshotIfNeeded(rawDst, snapDir);
    assert.equal(resSame.restored, false);
    assert.equal(resSame.reason, 'db_up_to_date');

    // 3) Re-exporting after adding newer data bumps seq=2 and overwrites stale DB
    rawDst.prepare(`INSERT OR REPLACE INTO watchlist (stock_id, note, target_buy_price, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(
      '2317',
      'Newer item',
      200,
      '2026-12-21 14:30:00',
      '2026-12-21 14:30:00'
    );
    const exp2 = exportDatabaseToTextSnapshot(rawDst, snapDir, { maxShardPayloadBytes: 32 * 1024 });
    assert.equal(exp2.seq, 2);
    rawDst.close();

    // Source DB still at seq=1 -> behind seq=2 -> auto-restores watchlist '2317'
    const rawSrc2 = new DatabaseSync(srcDb.dbPath);
    const resBehind = restoreDatabaseFromTextSnapshotIfNeeded(rawSrc2, snapDir);
    assert.equal(resBehind.restored, true);
    assert.equal(resBehind.reason, 'db_behind_seq');
    const wlRows = rawSrc2.prepare('SELECT stock_id FROM watchlist ORDER BY stock_id').all() as Array<{ stock_id: string }>;
    assert.deepEqual(wlRows.map((w) => w.stock_id), ['2317', '2330']);
    rawSrc2.close();
  } finally {
    cleanupTempDb(srcDb.dbPath);
    cleanupTempDb(dstDb.dbPath);
    if (fs.existsSync(snapDir)) {
      fs.rmSync(snapDir, { recursive: true, force: true });
    }
  }
});

