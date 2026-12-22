/**
 * SQLite (node:sqlite WAL 模式) 持久化資料庫模組 (data/twstock.sqlite)：
 * 管理上市公司資料、日行情、月營收、季損益、資產負債表、股利、年度價格、
 * MOPS/FinMind 四大報表、集保股權資料與觀察清單 (watchlist)。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  exportDatabaseToTextSnapshot,
  exportDatabaseToTextSnapshotAsync,
  readSnapshotManifest,
  restoreDatabaseFromTextSnapshotIfNeeded,
  type SnapshotExportResult,
} from './dbSnapshot.js';
import type {
  AnnualPriceRow,
  BalanceSheetRow,
  CompanyRow,
  DailyBwibbuRow,
  DividendRow,
  IncomeStatementRow,
  MonthlyRevenueRow,
  MopsReportRow,
} from './store.js';

function resolveDataDir(): string {
  const cwdData = path.join(process.cwd(), 'data');
  if (fs.existsSync(cwdData)) return cwdData;
  const parentData = path.resolve(import.meta.dirname ?? process.cwd(), '..', 'data');
  if (fs.existsSync(parentData)) return parentData;
  fs.mkdirSync(cwdData, { recursive: true });
  return cwdData;
}

function toDbNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function isRunningAutomatedTest(): boolean {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.argv.some((a) => /(?:^|[\\/])tests[\\/]/.test(a));
}

export class MarketDatabase {
  public readonly dbPath: string;
  public readonly snapshotDir: string | null;
  private db: DatabaseSync;
  private snapshotTimer: NodeJS.Timeout | null = null;
  private snapshotInFlight = false;
  private snapshotPendingAfterFlight = false;
  private isClosing = false;

  constructor(dbFileName = 'twstock.sqlite') {
    const dataDir = resolveDataDir();
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, dbFileName);
    this.snapshotDir = dbFileName === 'twstock.sqlite' ? path.join(dataDir, 'snapshot') : null;
    if (dbFileName === 'twstock.sqlite') {
      this.migrateLegacyDatabase(dataDir);
    }
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
    if (this.snapshotDir) {
      restoreDatabaseFromTextSnapshotIfNeeded(this.db, this.snapshotDir);
    }
  }

  private migrateLegacyDatabase(dataDir: string): void {
    const legacyPath = path.join(dataDir, 'market_cache.sqlite');
    if (!fs.existsSync(legacyPath)) return;

    if (!fs.existsSync(this.dbPath)) {
      let legacyDb: DatabaseSync | null = null;
      try {
        legacyDb = new DatabaseSync(legacyPath);
        legacyDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        legacyDb.close();
        legacyDb = null;
        fs.copyFileSync(legacyPath, this.dbPath);
        console.log('[DB] Migrated legacy market_cache.sqlite -> twstock.sqlite');
      } catch (err) {
        console.error('[DB] Legacy market_cache.sqlite migration failed:', err);
        if (legacyDb) {
          try {
            legacyDb.close();
          } catch {
            // ignore close error
          }
        }
        return;
      }
    }

    for (const suffix of ['', '-wal', '-shm']) {
      const target = `${legacyPath}${suffix}`;
      if (fs.existsSync(target)) {
        try {
          fs.unlinkSync(target);
        } catch {
          // ignore if held by another exiting handle
        }
      }
    }
  }

  private initSchema(): void {
    this.db.exec('PRAGMA busy_timeout = 15000;');
    try {
      const modeRow = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
      if (String(modeRow?.journal_mode ?? '').toLowerCase() !== 'delete') {
        this.db.exec('PRAGMA journal_mode = DELETE;');
      }
    } catch {
      // Another process may hold a shared lock briefly; busy_timeout still applies to subsequent queries
    }
    this.db.exec(`
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS companies (
        stock_id TEXT PRIMARY KEY,
        company_name TEXT,
        short_name TEXT,
        industry_code TEXT,
        industry_name TEXT,
        paid_capital REAL DEFAULT 0,
        shares_outstanding REAL DEFAULT 0,
        preferred_shares REAL DEFAULT 0,
        private_placement_shares REAL DEFAULT 0,
        par_value TEXT,
        setup_date TEXT,
        listed_date TEXT,
        cpa_firm TEXT,
        website TEXT,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS monthly_revenues (
        stock_id TEXT NOT NULL,
        year INTEGER NOT NULL,
        month INTEGER NOT NULL,
        data_ym TEXT,
        rev_month REAL DEFAULT 0,
        rev_ytd REAL DEFAULT 0,
        rev_last_year REAL DEFAULT 0,
        rev_yoy_pct REAL DEFAULT 0,
        rev_mom_pct REAL DEFAULT 0,
        company_name TEXT,
        PRIMARY KEY (stock_id, year, month)
      );

      CREATE TABLE IF NOT EXISTS income_statements (
        stock_id TEXT NOT NULL,
        year INTEGER NOT NULL,
        quarter INTEGER NOT NULL,
        company_name TEXT,
        revenue REAL DEFAULT 0,
        net_income REAL DEFAULT 0,
        eps_basic REAL DEFAULT 0,
        operating_profit REAL DEFAULT 0,
        updated_at TEXT,
        PRIMARY KEY (stock_id, year, quarter)
      );

      CREATE TABLE IF NOT EXISTS annual_prices (
        stock_id TEXT NOT NULL,
        year INTEGER NOT NULL,
        year_tw TEXT,
        price_high REAL DEFAULT 0,
        price_low REAL DEFAULT 0,
        avg_close REAL DEFAULT 0,
        adj_avg_close REAL DEFAULT 0,
        adj_close_end REAL DEFAULT 0,
        trade_volume REAL DEFAULT 0,
        PRIMARY KEY (stock_id, year)
      );

      CREATE TABLE IF NOT EXISTS daily_bwibbu (
        stock_id TEXT PRIMARY KEY,
        company_name TEXT,
        date TEXT,
        close_price REAL,
        pe_ratio REAL,
        dividend_yield REAL,
        pb_ratio REAL,
        dividend_year TEXT,
        fiscal_year_quarter TEXT,
        implied_ttm_eps REAL,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS balance_sheets (
        stock_id TEXT NOT NULL,
        year INTEGER NOT NULL,
        quarter INTEGER NOT NULL,
        date_str TEXT,
        total_assets REAL,
        current_assets REAL,
        non_current_assets REAL,
        total_liab REAL,
        current_liab REAL,
        non_current_liab REAL,
        total_equity REAL,
        stock_capital REAL,
        retained_earnings REAL,
        nav_per_share REAL,
        debt_ratio REAL,
        updated_at TEXT,
        PRIMARY KEY (stock_id, year, quarter)
      );

      CREATE TABLE IF NOT EXISTS dividends (
        stock_id TEXT NOT NULL,
        dividend_year TEXT NOT NULL,
        period TEXT NOT NULL DEFAULT '',
        company_name TEXT,
        cash_div_earnings REAL DEFAULT 0,
        cash_div_reserve REAL DEFAULT 0,
        cash_div_capital REAL DEFAULT 0,
        cash_div_total REAL DEFAULT 0,
        stock_div_earnings REAL DEFAULT 0,
        net_income REAL DEFAULT 0,
        ex_div_date TEXT,
        updated_at TEXT,
        PRIMARY KEY (stock_id, dividend_year, period)
      );

      CREATE TABLE IF NOT EXISTS mops_financial_reports (
        stock_id TEXT NOT NULL,
        year INTEGER NOT NULL,
        quarter INTEGER NOT NULL,
        revenue REAL,
        gross_profit REAL,
        operating_profit REAL,
        net_income REAL,
        eps_basic REAL,
        operating_expenses REAL,
        non_op_income_expenses REAL,
        total_assets REAL,
        total_liabilities REAL,
        total_equity REAL,
        current_assets REAL,
        current_liabilities REAL,
        cash_and_equivalents REAL,
        inventories REAL,
        accounts_receivable REAL,
        accounts_payable REAL,
        fixed_assets REAL,
        share_capital REAL,
        cfo REAL,
        cfi REAL,
        cff REAL,
        capex REAL,
        fcf REAL,
        auditor_opinion TEXT,
        is_unqualified_opinion INTEGER DEFAULT 1,
        is_estimated INTEGER DEFAULT 0,
        data_source TEXT DEFAULT 'mops_ixbrl',
        updated_at TEXT,
        PRIMARY KEY (stock_id, year, quarter)
      );

      CREATE TABLE IF NOT EXISTS twsthr_shareholding (
        stock_id TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS sync_metadata (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS watchlist (
        stock_id TEXT PRIMARY KEY,
        note TEXT NOT NULL DEFAULT '',
        target_buy_price REAL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sync_checkpoints (
        run_key TEXT PRIMARY KEY,
        run_id TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        phase TEXT,
        phase_label TEXT,
        last_stock_id TEXT,
        last_stock_name TEXT,
        processed_count INTEGER DEFAULT 0,
        total_count INTEGER DEFAULT 0,
        success_count INTEGER DEFAULT 0,
        error_count INTEGER DEFAULT 0,
        skipped_count INTEGER DEFAULT 0,
        message TEXT,
        started_at TEXT,
        updated_at TEXT,
        completed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS stock_data_flags (
        stock_id TEXT NOT NULL,
        dimension TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT '',
        retry_count INTEGER DEFAULT 0,
        detail TEXT NOT NULL DEFAULT '',
        last_attempt_at TEXT,
        updated_at TEXT,
        PRIMARY KEY (stock_id, dimension)
      );
    `);

    const hasLegacyScanCache = this.db
      .prepare(`SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'scan_cache' LIMIT 1`)
      .get();
    if (hasLegacyScanCache) {
      this.db.exec('DROP TABLE IF EXISTS scan_cache;');
    }

    const mopsCols = new Set(
      (this.db.prepare('PRAGMA table_info(mops_financial_reports)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    const migrations: Array<[string, string]> = [
      ['selling_expenses', 'REAL'],
      ['rd_expenses', 'REAL'],
      ['bad_debt_allowance', 'REAL'],
      ['bad_debt_is_flow', 'INTEGER DEFAULT 0'],
      ['pretax_income', 'REAL'],
    ];
    for (const [col, def] of migrations) {
      if (!mopsCols.has(col)) {
        this.db.exec(`ALTER TABLE mops_financial_reports ADD COLUMN ${col} ${def}`);
      }
    }

    const annualPriceCols = new Set(
      (this.db.prepare('PRAGMA table_info(annual_prices)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    const annualMigrations: Array<[string, string]> = [
      ['adj_avg_close', 'REAL DEFAULT 0'],
      ['adj_close_end', 'REAL DEFAULT 0'],
    ];
    for (const [col, def] of annualMigrations) {
      if (!annualPriceCols.has(col)) {
        this.db.exec(`ALTER TABLE annual_prices ADD COLUMN ${col} ${def}`);
      }
    }

    this.purgeStockRecords('9999');
  }

  public purgeStockRecords(stockId: string): number {
    const sid = stockId.trim();
    if (!sid) return 0;
    const tables = [
      'companies',
      'monthly_revenues',
      'income_statements',
      'annual_prices',
      'daily_bwibbu',
      'balance_sheets',
      'dividends',
      'mops_financial_reports',
      'twsthr_shareholding',
      'watchlist',
      'stock_data_flags',
    ];
    let removed = 0;
    this.runInTransaction(() => {
      for (const tbl of tables) {
        const res = this.db.prepare(`DELETE FROM ${tbl} WHERE stock_id = ?`).run(sid);
        removed += Number(res.changes ?? 0);
      }
    });
    if (removed > 0) {
      console.log(`[DB] Purged ${removed} legacy/fake rows for stock_id=${sid}`);
    }
    return removed;
  }

  private runInTransaction(fn: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  isEmpty(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM companies').get() as { cnt: number };
    return !row || Number(row.cnt) === 0;
  }

  getDbFileSizeMb(): number {
    try {
      const stat = fs.statSync(this.dbPath);
      return Math.round((stat.size / (1024 * 1024)) * 100) / 100;
    } catch {
      return 0;
    }
  }

  getDatabaseStats(): {
    companies_count: number;
    mops_stocks_count: number;
    mops_reports_count: number;
    monthly_revenues_count: number;
    daily_bwibbu_count: number;
    watchlist_count: number;
    file_size_mb: number;
  } {
    const getCount = (tbl: string) => {
      try {
        const row = this.db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get() as { c: number } | undefined;
        return Number(row?.c ?? 0);
      } catch {
        return 0;
      }
    };
    const getDistinctStocks = (tbl: string) => {
      try {
        const row = this.db.prepare(`SELECT COUNT(DISTINCT stock_id) AS c FROM ${tbl}`).get() as { c: number } | undefined;
        return Number(row?.c ?? 0);
      } catch {
        return 0;
      }
    };
    return {
      companies_count: getCount('companies'),
      mops_stocks_count: getDistinctStocks('mops_financial_reports'),
      mops_reports_count: getCount('mops_financial_reports'),
      monthly_revenues_count: getCount('monthly_revenues'),
      daily_bwibbu_count: getCount('daily_bwibbu'),
      watchlist_count: getCount('watchlist'),
      file_size_mb: this.getDbFileSizeMb(),
    };
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM sync_metadata WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    const nowTs = new Date().toISOString().slice(0, 19).replace('T', ' ');
    this.db
      .prepare('INSERT OR REPLACE INTO sync_metadata (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, nowTs);
    if (key !== 'text_snapshot_seq') {
      this.scheduleTextSnapshotExport();
    }
  }

  upsertCompanies(rows: CompanyRow[]): void {
    if (!rows.length) return;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO companies (
        stock_id, company_name, short_name, industry_code, industry_name,
        paid_capital, shares_outstanding, preferred_shares, private_placement_shares,
        par_value, setup_date, listed_date, cpa_firm, website, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.runInTransaction(() => {
      for (const r of rows) {
        stmt.run(
          r.stock_id,
          r.company_name,
          r.short_name,
          r.industry_code,
          r.industry_name,
          r.paid_capital || 0,
          r.shares_outstanding || 0,
          r.preferred_shares || 0,
          r.private_placement_shares || 0,
          r.par_value || '',
          r.setup_date || '',
          r.listed_date || '',
          r.cpa_firm || '',
          r.website || '',
          r.updated_at || ''
        );
      }
    });
    this.scheduleTextSnapshotExport();
  }

  upsertDailyBwibbu(rows: DailyBwibbuRow[]): void {
    if (!rows.length) return;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO daily_bwibbu (
        stock_id, company_name, date, close_price, pe_ratio,
        dividend_yield, pb_ratio, dividend_year, fiscal_year_quarter,
        implied_ttm_eps, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.runInTransaction(() => {
      for (const r of rows) {
        stmt.run(
          r.stock_id,
          r.company_name || '',
          r.date || '',
          toDbNum(r.close_price),
          toDbNum(r.pe_ratio),
          toDbNum(r.dividend_yield),
          toDbNum(r.pb_ratio),
          r.dividend_year || '',
          r.fiscal_year_quarter || '',
          toDbNum(r.implied_ttm_eps),
          r.updated_at || ''
        );
      }
    });
    this.scheduleTextSnapshotExport();
  }

  upsertMonthlyRevenues(rows: MonthlyRevenueRow[]): void {
    if (!rows.length) return;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO monthly_revenues (
        stock_id, year, month, data_ym, rev_month, rev_ytd,
        rev_last_year, rev_yoy_pct, rev_mom_pct, company_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.runInTransaction(() => {
      for (const r of rows) {
        stmt.run(
          r.stock_id,
          r.year,
          r.month,
          r.data_ym || '',
          r.rev_month || 0,
          r.rev_ytd || 0,
          r.rev_last_year || 0,
          r.rev_yoy_pct || 0,
          r.rev_mom_pct || 0,
          r.company_name || ''
        );
      }
    });
    this.scheduleTextSnapshotExport();
  }

  upsertIncomeStatements(rows: IncomeStatementRow[]): void {
    if (!rows.length) return;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO income_statements (
        stock_id, year, quarter, company_name, revenue,
        net_income, eps_basic, operating_profit, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.runInTransaction(() => {
      for (const r of rows) {
        stmt.run(
          r.stock_id,
          r.year,
          r.quarter,
          r.company_name || '',
          r.revenue || 0,
          r.net_income || 0,
          r.eps_basic || 0,
          r.operating_profit || 0,
          r.updated_at || ''
        );
      }
    });
    this.scheduleTextSnapshotExport();
  }

  upsertBalanceSheets(rows: BalanceSheetRow[]): void {
    if (!rows.length) return;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO balance_sheets (
        stock_id, year, quarter, date_str, total_assets, current_assets,
        non_current_assets, total_liab, current_liab, non_current_liab,
        total_equity, stock_capital, retained_earnings, nav_per_share,
        debt_ratio, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.runInTransaction(() => {
      for (const r of rows) {
        stmt.run(
          r.stock_id,
          r.year,
          r.quarter,
          r.date_str || '',
          toDbNum(r.total_assets),
          toDbNum(r.current_assets),
          toDbNum(r.non_current_assets),
          toDbNum(r.total_liab),
          toDbNum(r.current_liab),
          toDbNum(r.non_current_liab),
          toDbNum(r.total_equity),
          toDbNum(r.stock_capital),
          toDbNum(r.retained_earnings),
          toDbNum(r.nav_per_share),
          toDbNum(r.debt_ratio),
          r.updated_at || ''
        );
      }
    });
    this.scheduleTextSnapshotExport();
  }

  upsertDividends(rows: DividendRow[]): void {
    if (!rows.length) return;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO dividends (
        stock_id, dividend_year, period, company_name,
        cash_div_earnings, cash_div_reserve, cash_div_capital,
        cash_div_total, stock_div_earnings, net_income, ex_div_date, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.runInTransaction(() => {
      for (const r of rows) {
        stmt.run(
          r.stock_id,
          String(r.dividend_year || ''),
          String(r.period || ''),
          r.company_name || '',
          r.cash_div_earnings || 0,
          r.cash_div_reserve || 0,
          r.cash_div_capital || 0,
          r.cash_div_total || 0,
          r.stock_div_earnings || 0,
          r.net_income || 0,
          r.ex_div_date || '',
          r.updated_at || ''
        );
      }
    });
    this.scheduleTextSnapshotExport();
  }

  upsertAnnualPrices(rows: AnnualPriceRow[]): void {
    if (!rows.length) return;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO annual_prices (
        stock_id, year, year_tw, price_high, price_low, avg_close, adj_avg_close, adj_close_end, trade_volume
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.runInTransaction(() => {
      for (const r of rows) {
        stmt.run(
          r.stock_id,
          r.year,
          r.year_tw || '',
          r.price_high || 0,
          r.price_low || 0,
          r.avg_close || 0,
          r.adj_avg_close || 0,
          r.adj_close_end || 0,
          r.trade_volume || 0
        );
      }
    });
    this.scheduleTextSnapshotExport();
  }

  upsertMopsReports(rows: MopsReportRow[]): void {
    if (!rows.length) return;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO mops_financial_reports (
        stock_id, year, quarter, revenue, gross_profit, operating_profit, net_income,
        eps_basic, operating_expenses, selling_expenses, rd_expenses,
        non_op_income_expenses, pretax_income, total_assets,
        total_liabilities, total_equity, current_assets, current_liabilities,
        cash_and_equivalents, inventories, accounts_receivable, accounts_payable,
        bad_debt_allowance, bad_debt_is_flow,
        fixed_assets, share_capital, cfo, cfi, cff, capex, fcf,
        auditor_opinion, is_unqualified_opinion, is_estimated, data_source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.runInTransaction(() => {
      for (const r of rows) {
        stmt.run(
          r.stock_id,
          r.year,
          r.quarter,
          toDbNum(r.revenue),
          toDbNum(r.gross_profit),
          toDbNum(r.operating_profit),
          toDbNum(r.net_income),
          toDbNum(r.eps_basic),
          toDbNum(r.operating_expenses),
          toDbNum(r.selling_expenses),
          toDbNum(r.rd_expenses),
          toDbNum(r.non_op_income_expenses),
          toDbNum(r.pretax_income),
          toDbNum(r.total_assets),
          toDbNum(r.total_liabilities),
          toDbNum(r.total_equity),
          toDbNum(r.current_assets),
          toDbNum(r.current_liabilities),
          toDbNum(r.cash_and_equivalents),
          toDbNum(r.inventories),
          toDbNum(r.accounts_receivable),
          toDbNum(r.accounts_payable),
          toDbNum(r.bad_debt_allowance),
          r.bad_debt_is_flow ? Number(r.bad_debt_is_flow) : 0,
          toDbNum(r.fixed_assets),
          toDbNum(r.share_capital),
          toDbNum(r.cfo),
          toDbNum(r.cfi),
          toDbNum(r.cff),
          toDbNum(r.capex),
          toDbNum(r.fcf),
          r.auditor_opinion || '',
          r.is_unqualified_opinion ? 1 : 0,
          r.is_estimated ? 1 : 0,
          r.data_source || 'mops_ixbrl',
          r.updated_at || ''
        );
      }
    });
    this.scheduleTextSnapshotExport();
  }

  upsertShareholding(stockId: string, payload: Record<string, unknown>): void {
    const nowTs = String(payload.updated_at || new Date().toISOString().slice(0, 19).replace('T', ' '));
    this.db
      .prepare('INSERT OR REPLACE INTO twsthr_shareholding (stock_id, data_json, updated_at) VALUES (?, ?, ?)')
      .run(stockId, JSON.stringify(payload), nowTs);
    this.scheduleTextSnapshotExport();
  }

  loadAll(): {
    companies: any[];
    monthly_revenues: any[];
    income_statements: any[];
    annual_prices: any[];
    daily_bwibbu: any[];
    balance_sheets: any[];
    dividends: any[];
    mops_financial_reports: any[];
    twsthr_shareholding: any[];
    sync_metadata: any[];
  } {
    return {
      companies: this.db.prepare('SELECT * FROM companies').all(),
      monthly_revenues: this.db.prepare('SELECT * FROM monthly_revenues').all(),
      income_statements: this.db.prepare('SELECT * FROM income_statements').all(),
      annual_prices: this.db.prepare('SELECT * FROM annual_prices').all(),
      daily_bwibbu: this.db.prepare('SELECT * FROM daily_bwibbu').all(),
      balance_sheets: this.db.prepare('SELECT * FROM balance_sheets').all(),
      dividends: this.db.prepare('SELECT * FROM dividends').all(),
      mops_financial_reports: this.db.prepare('SELECT * FROM mops_financial_reports').all(),
      twsthr_shareholding: this.db.prepare('SELECT * FROM twsthr_shareholding').all(),
      sync_metadata: this.db.prepare('SELECT * FROM sync_metadata').all(),
    };
  }

  getWatchlist(): {
    stock_id: string;
    note: string;
    target_buy_price: number | null;
    created_at: string;
    updated_at: string;
  }[] {
    const rows = this.db
      .prepare('SELECT stock_id, note, target_buy_price, created_at, updated_at FROM watchlist ORDER BY updated_at DESC')
      .all() as {
      stock_id: string;
      note: string;
      target_buy_price: number | null;
      created_at: string;
      updated_at: string;
    }[];
    return rows.map((r) => ({
      stock_id: String(r.stock_id),
      note: String(r.note ?? ''),
      target_buy_price: r.target_buy_price !== null && r.target_buy_price !== undefined ? Number(r.target_buy_price) : null,
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    }));
  }

  upsertWatchlistItem(stockId: string, note = '', targetBuyPrice: number | null = null): void {
    const sid = stockId.trim();
    if (!sid) return;
    const nowTs = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const existing = this.db.prepare('SELECT created_at FROM watchlist WHERE stock_id = ?').get(sid) as
      | { created_at: string }
      | undefined;
    const createdAt = existing?.created_at || nowTs;
    const target = targetBuyPrice !== null && Number.isFinite(targetBuyPrice) && targetBuyPrice > 0 ? targetBuyPrice : null;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO watchlist (stock_id, note, target_buy_price, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(sid, note.slice(0, 200), target, createdAt, nowTs);
    this.scheduleTextSnapshotExport();
  }

  removeWatchlistItem(stockId: string): boolean {
    const res = this.db.prepare('DELETE FROM watchlist WHERE stock_id = ?').run(stockId.trim());
    const removed = Number(res.changes ?? 0) > 0;
    if (removed) this.scheduleTextSnapshotExport();
    return removed;
  }

  upsertSyncCheckpoint(row: {
    run_key: string;
    run_id?: string | null;
    status: 'idle' | 'running' | 'completed' | 'aborted' | 'failed';
    phase?: string | null;
    phase_label?: string | null;
    last_stock_id?: string | null;
    last_stock_name?: string | null;
    processed_count?: number;
    total_count?: number;
    success_count?: number;
    error_count?: number;
    skipped_count?: number;
    message?: string | null;
    started_at?: string | null;
    completed_at?: string | null;
  }): void {
    const nowTs = new Date().toISOString().slice(0, 19).replace('T', ' ');
    this.db
      .prepare(
        `INSERT OR REPLACE INTO sync_checkpoints (
          run_key, run_id, status, phase, phase_label,
          last_stock_id, last_stock_name, processed_count, total_count,
          success_count, error_count, skipped_count, message,
          started_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.run_key,
        row.run_id ?? '',
        row.status,
        row.phase ?? '',
        row.phase_label ?? '',
        row.last_stock_id ?? '',
        row.last_stock_name ?? '',
        Math.max(0, Math.round(Number(row.processed_count ?? 0))),
        Math.max(0, Math.round(Number(row.total_count ?? 0))),
        Math.max(0, Math.round(Number(row.success_count ?? 0))),
        Math.max(0, Math.round(Number(row.error_count ?? 0))),
        Math.max(0, Math.round(Number(row.skipped_count ?? 0))),
        String(row.message ?? '').slice(0, 400),
        row.started_at ?? '',
        nowTs,
        row.completed_at ?? ''
      );
    this.scheduleTextSnapshotExport(4000);
  }

  getSyncCheckpoints(): Array<{
    run_key: string;
    run_id: string;
    status: string;
    phase: string;
    phase_label: string;
    last_stock_id: string;
    last_stock_name: string;
    processed_count: number;
    total_count: number;
    success_count: number;
    error_count: number;
    skipped_count: number;
    message: string;
    started_at: string;
    updated_at: string;
    completed_at: string;
  }> {
    return this.db
      .prepare('SELECT * FROM sync_checkpoints ORDER BY updated_at DESC')
      .all() as Array<{
      run_key: string;
      run_id: string;
      status: string;
      phase: string;
      phase_label: string;
      last_stock_id: string;
      last_stock_name: string;
      processed_count: number;
      total_count: number;
      success_count: number;
      error_count: number;
      skipped_count: number;
      message: string;
      started_at: string;
      updated_at: string;
      completed_at: string;
    }>;
  }

  getSyncCheckpoint(runKey: string) {
    return (
      this.db.prepare('SELECT * FROM sync_checkpoints WHERE run_key = ?').get(runKey) as
        | {
            run_key: string;
            run_id: string;
            status: string;
            phase: string;
            phase_label: string;
            last_stock_id: string;
            last_stock_name: string;
            processed_count: number;
            total_count: number;
            success_count: number;
            error_count: number;
            skipped_count: number;
            message: string;
            started_at: string;
            updated_at: string;
            completed_at: string;
          }
        | undefined
    ) ?? null;
  }

  upsertStockDataFlag(flag: {
    stock_id: string;
    dimension: string;
    reason_code: string;
    source?: string;
    detail?: string;
    increment_retry?: boolean;
  }): void {
    const sid = String(flag.stock_id ?? '').trim();
    const dim = String(flag.dimension ?? '').trim();
    if (!sid || !dim) return;
    const nowTs = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const prev = this.db
      .prepare('SELECT retry_count FROM stock_data_flags WHERE stock_id = ? AND dimension = ?')
      .get(sid, dim) as { retry_count: number } | undefined;
    const nextRetry =
      flag.reason_code === 'ok'
        ? 0
        : flag.increment_retry
        ? Number(prev?.retry_count ?? 0) + 1
        : Number(prev?.retry_count ?? 0);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO stock_data_flags (
          stock_id, dimension, reason_code, source, retry_count, detail, last_attempt_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sid,
        dim,
        String(flag.reason_code || 'partial_data'),
        String(flag.source || ''),
        nextRetry,
        String(flag.detail || '').slice(0, 300),
        nowTs,
        nowTs
      );
    this.scheduleTextSnapshotExport(4000);
  }

  clearStockDataFlag(stockId: string, dimension: string): void {
    this.db
      .prepare('DELETE FROM stock_data_flags WHERE stock_id = ? AND dimension = ?')
      .run(stockId.trim(), dimension.trim());
    this.scheduleTextSnapshotExport(4000);
  }

  getStockDataFlags(dimension?: string): Array<{
    stock_id: string;
    dimension: string;
    reason_code: string;
    source: string;
    retry_count: number;
    detail: string;
    last_attempt_at: string;
    updated_at: string;
  }> {
    if (dimension) {
      return this.db
        .prepare('SELECT * FROM stock_data_flags WHERE dimension = ? ORDER BY updated_at DESC')
        .all(dimension) as any[];
    }
    return this.db.prepare('SELECT * FROM stock_data_flags ORDER BY updated_at DESC').all() as any[];
  }

  checkpointWal(mode: 'PASSIVE' | 'TRUNCATE' = 'PASSIVE'): {
    ok: boolean;
    busy: number;
    log: number;
    checkpointed: number;
    error?: string;
  } {
    try {
      const modeRow = this.db.prepare('PRAGMA journal_mode;').get() as
        | { journal_mode?: string }
        | undefined;
      if (String(modeRow?.journal_mode ?? '').toLowerCase() !== 'wal') {
        return { ok: true, busy: 0, log: 0, checkpointed: 0 };
      }
      const pragma = mode === 'TRUNCATE' ? 'PRAGMA wal_checkpoint(TRUNCATE);' : 'PRAGMA wal_checkpoint(PASSIVE);';
      const row = this.db.prepare(pragma).get() as
        | { busy?: number; log?: number; checkpointed?: number }
        | undefined;
      return {
        ok: true,
        busy: Number(row?.busy ?? 0),
        log: Number(row?.log ?? 0),
        checkpointed: Number(row?.checkpointed ?? 0),
      };
    } catch (err) {
      return {
        ok: false,
        busy: 0,
        log: 0,
        checkpointed: 0,
        error: (err as Error).message,
      };
    }
  }

  getTableRowCounts(): Record<string, number> {
    const tables = [
      'companies',
      'daily_bwibbu',
      'monthly_revenues',
      'income_statements',
      'balance_sheets',
      'dividends',
      'annual_prices',
      'mops_financial_reports',
      'twsthr_shareholding',
      'watchlist',
      'sync_checkpoints',
      'stock_data_flags',
    ];
    const counts: Record<string, number> = {};
    for (const table of tables) {
      try {
        const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as
          | { cnt?: number }
          | undefined;
        counts[table] = Number(row?.cnt ?? 0);
      } catch {
        counts[table] = 0;
      }
    }
    return counts;
  }

  scheduleTextSnapshotExport(delayMs = 8000): void {
    if (!this.snapshotDir || this.isClosing || isRunningAutomatedTest()) return;
    if (this.snapshotInFlight) {
      this.snapshotPendingAfterFlight = true;
      return;
    }
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
    }
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      void this.runAsyncSnapshotExport();
    }, Math.max(1500, delayMs));
    this.snapshotTimer.unref();
  }

  private async runAsyncSnapshotExport(): Promise<void> {
    if (!this.snapshotDir || this.isClosing || this.snapshotInFlight) return;
    this.snapshotInFlight = true;
    this.snapshotPendingAfterFlight = false;
    try {
      await exportDatabaseToTextSnapshotAsync(this.db, this.snapshotDir);
    } catch (err) {
      console.warn('[DB Snapshot] Scheduled export error:', (err as Error).message);
    } finally {
      this.snapshotInFlight = false;
      if (this.snapshotPendingAfterFlight && !this.isClosing) {
        this.snapshotPendingAfterFlight = false;
        this.scheduleTextSnapshotExport(12000);
      }
    }
  }

  exportTextSnapshotNow(): SnapshotExportResult | null {
    if (!this.snapshotDir || this.isClosing) return null;
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }
    return exportDatabaseToTextSnapshot(this.db, this.snapshotDir);
  }

  getTextSnapshotInfo(): {
    enabled: boolean;
    snapshot_dir: string | null;
    seq: number;
    exported_at: string | null;
    shard_count: number;
    total_kb: number;
    total_rows: number;
  } {
    if (!this.snapshotDir) {
      return {
        enabled: false,
        snapshot_dir: null,
        seq: 0,
        exported_at: null,
        shard_count: 0,
        total_kb: 0,
        total_rows: 0,
      };
    }
    const manifest = readSnapshotManifest(this.snapshotDir);
    if (!manifest) {
      return {
        enabled: true,
        snapshot_dir: path.relative(process.cwd(), this.snapshotDir),
        seq: 0,
        exported_at: null,
        shard_count: 0,
        total_kb: 0,
        total_rows: 0,
      };
    }
    const totalBytes = manifest.shards.reduce((acc, s) => acc + Number(s.bytes || 0), 0);
    return {
      enabled: true,
      snapshot_dir: path.relative(process.cwd(), this.snapshotDir),
      seq: manifest.seq,
      exported_at: manifest.exported_at,
      shard_count: manifest.shards.length,
      total_kb: Math.round((totalBytes / 1024) * 10) / 10,
      total_rows: manifest.total_rows,
    };
  }

  close(): void {
    if (this.snapshotTimer && !isRunningAutomatedTest() && this.snapshotDir) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
      try {
        exportDatabaseToTextSnapshot(this.db, this.snapshotDir);
      } catch {
        // ignore close export failure
      }
    }
    this.isClosing = true;
    this.checkpointWal('TRUNCATE');
    this.db.close();
  }
}
