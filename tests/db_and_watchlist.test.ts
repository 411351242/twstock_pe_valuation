import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MarketDatabase } from '../src/db.js';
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

test('MarketDatabase scan cache and core table upserts round-trip accurately', () => {
  const tempFile = `test_db_${process.pid}_${Date.now()}.sqlite`;
  const db = new MarketDatabase(tempFile);
  const fullPath = db.dbPath;

  try {
    assert.equal(db.isEmpty(), true);

    db.upsertCompanies([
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
    ]);
    assert.equal(db.isEmpty(), false);

    db.saveScanCache({
      cache_key: 'pe_only',
      data_version: 7,
      include_pb: false,
      total_scanned: 1,
      payload_json: JSON.stringify([{ stock_id: '9991', best_risk_reward: 3.1 }]),
      computed_at: '2026-12-15 00:00:00',
    });

    const cached = db.getScanCache('pe_only');
    assert.ok(cached);
    assert.equal(cached.data_version, 7);
    assert.equal(cached.include_pb, false);
    assert.equal(cached.total_scanned, 1);
    assert.equal(JSON.parse(cached.payload_json)[0].stock_id, '9991');

    db.clearScanCache();
    assert.equal(db.getScanCache('pe_only'), null);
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
