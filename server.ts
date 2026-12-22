import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { Express, NextFunction, Request, Response } from 'express';
import cors from 'cors';
import {
  cleanJsonData,
  getAnnualPriceRange,
  getCompanyList,
  getDividends,
  getEpsData,
  getImpliedEpsFromPe,
  getIncomeStatement,
  getMonthlyRevenue,
  getMopsReports,
  getPeRatio,
  isExcludedIndustry,
  resolveRootPath,
  store,
  SyncMode,
  syncTwseData,
} from './src/store.js';
import { peValuation } from './src/valuationEngine.js';
import { ensureComprehensiveFinancialHistory } from './src/financialHistoryFetcher.js';
import { ensureMonthlyRevenueHistory } from './src/revenueFetcher.js';
import {
  ScanFilterOptions,
  ScanSortBy,
  filterAndSortScanResults,
  formatScanResultsCsv,
  getLatestScanEvaluatedRows,
  getScanStatus,
  isScannerRunning,
  runFullMarketScan,
} from './src/scanner.js';
import { getShareholdingData } from './src/shareholding.js';
import {
  getCrawlerStatus,
  isBatchMopsCrawlerRunning,
  startBatchMopsCrawler,
  stopBatchMopsCrawler,
  syncSingleStockAllData,
} from './src/mopsSync.js';
import {
  evaluateAndRunScheduledSync,
  getSchedulerStatus,
  startAutoSyncScheduler,
  stopAutoSyncScheduler,
  updateSchedulerConfig,
} from './src/scheduler.js';
import { buildDataHealthReport } from './src/dataHealth.js';

const STOCK_ID_REGEX = /^[A-Za-z0-9]{2,10}$/;

export function isValidStockId(sid: string): boolean {
  return STOCK_ID_REGEX.test(sid);
}

function ok(res: Response, data: unknown) {
  return res.json({ data: cleanJsonData(data), success: true });
}

function err(res: Response, msg: string, code = 400) {
  return res.status(code).json({ error: msg });
}

const ALLOWED_SORT_FIELDS = new Set<ScanSortBy>([
  'best_risk_reward',
  'risk_reward_con',
  'risk_reward_sta',
  'revenue_growth_rate',
  'avg_net_margin',
  'eps_this_year',
  'eps_next_year',
  'price_current',
  'price_lower_con',
  'upside_best',
  'downside_best',
  'div_yield',
  'warnings_count',
  'cash_div',
  'stock_id',
  'tier',
]);

function parseBoolParam(v: unknown): boolean {
  return ['1', 'true', 'yes'].includes(String(v ?? '').trim().toLowerCase());
}

export function parseScanFilterQuery(q: Record<string, any>): ScanFilterOptions {
  const rawRr = q.rr_threshold !== undefined ? Number(q.rr_threshold) : 1.5;
  const rrThreshold = Number.isFinite(rawRr) ? Math.max(0, Math.min(100, rawRr)) : 1.5;

  const rawMinGrowth = q.min_growth !== undefined && q.min_growth !== '' ? Number(q.min_growth) : null;
  const minGrowth =
    rawMinGrowth !== null && Number.isFinite(rawMinGrowth)
      ? Math.max(-100, Math.min(1000, rawMinGrowth))
      : null;

  const rawMinMargin = q.min_margin !== undefined && q.min_margin !== '' ? Number(q.min_margin) : null;
  const minMargin =
    rawMinMargin !== null && Number.isFinite(rawMinMargin)
      ? Math.max(-100, Math.min(100, rawMinMargin))
      : null;

  const rawMinYield = q.min_yield !== undefined && q.min_yield !== '' ? Number(q.min_yield) : null;
  const minYield =
    rawMinYield !== null && Number.isFinite(rawMinYield)
      ? Math.max(0, Math.min(100, rawMinYield))
      : null;

  const rawMode = String(q.mode ?? 'ALL').toUpperCase();
  const mode: 'ALL' | 'PE' | 'PB' = rawMode === 'PE' || rawMode === 'PB' ? rawMode : 'ALL';

  const rawSortBy = String(q.sort_by ?? 'best_risk_reward') as ScanSortBy;
  const sortBy: ScanSortBy = ALLOWED_SORT_FIELDS.has(rawSortBy) ? rawSortBy : 'best_risk_reward';

  const sortDir: 'asc' | 'desc' = String(q.sort_dir ?? 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';

  let stockIds: string[] | undefined;
  if (q.stock_ids) {
    if (Array.isArray(q.stock_ids)) {
      stockIds = q.stock_ids.map((s: unknown) => String(s).trim()).filter(Boolean);
    } else if (typeof q.stock_ids === 'string') {
      stockIds = q.stock_ids.split(/[,，\s]+/).map((s: string) => s.trim()).filter(Boolean);
    }
  }

  const rawTargetMode = String(q.target_mode ?? '').trim().toLowerCase();
  const targetMode: 'all' | 'custom' | 'db_only' | undefined =
    rawTargetMode === 'custom' || rawTargetMode === 'db_only' || rawTargetMode === 'all'
      ? (rawTargetMode as 'all' | 'custom' | 'db_only')
      : undefined;

  return {
    rr_threshold: rrThreshold,
    industry: q.industry ? String(q.industry).trim().slice(0, 64) : undefined,
    tier: q.tier ? String(q.tier).trim().slice(0, 32) : undefined,
    mode,
    min_growth: minGrowth,
    min_margin: minMargin,
    min_yield: minYield,
    search: q.search ? String(q.search).trim().slice(0, 64) : undefined,
    sort_by: sortBy,
    sort_dir: sortDir,
    include_pb:
      q.include_pb !== undefined
        ? parseBoolParam(q.include_pb) || mode === 'PB'
        : mode === 'PB'
        ? true
        : undefined,
    stock_ids: stockIds,
    target_mode: targetMode,
  };
}

function buildEnrichedWatchlist() {
  const items = store.db.getWatchlist();
  return items.map((item) => {
    const comp = store.companies.get(item.stock_id);
    const val = peValuation({ stock_id: item.stock_id });
    const con = (val.price_range_conservative as Record<string, number>) ?? {};
    const cls = (val.classification as Record<string, unknown>) ?? {};
    const priceCurrent = typeof val.price_current === 'number' ? val.price_current : null;
    const isHitTarget =
      item.target_buy_price !== null &&
      priceCurrent !== null &&
      priceCurrent > 0 &&
      priceCurrent <= item.target_buy_price;
    return {
      stock_id: item.stock_id,
      company_name: comp?.short_name || comp?.company_name || item.stock_id,
      industry_name: comp?.industry_name || '—',
      note: item.note,
      target_buy_price: item.target_buy_price,
      target_hit: isHitTarget,
      created_at: item.created_at,
      updated_at: item.updated_at,
      valuation_status: val.status,
      valuation_mode: val.valuation_mode || (comp && isExcludedIndustry(comp.ind_code) ? 'PB' : 'PE'),
      price_current: priceCurrent,
      eps_this_year: val.eps_this_year ?? null,
      eps_next_year: val.eps_next_year ?? null,
      price_lower_con: con.price_lower ?? null,
      price_upper_con: con.price_upper ?? null,
      best_risk_reward: val.best_risk_reward ?? null,
      classification_label: cls.label ?? (val.reason || '—'),
      classification_tier: cls.tier ?? 0,
      classification_na_count: Number(cls.na_count ?? 0),
      classification_minor_failed_count: Number(cls.minor_failed_count ?? 0),
      classification_core_failed_count: Number(cls.core_failed_count ?? 0),
      warnings_count: Number(val.warnings_count ?? 0),
    };
  });
}

function parseOptionalBoundedNumber(
  raw: unknown,
  label: string,
  min: number,
  max: number,
  options: { integerOnly?: boolean; allowZero?: boolean } = {}
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n)) {
    return { ok: false, error: `${label} 必須為有效數字` };
  }
  if (options.integerOnly && !Number.isInteger(n)) {
    return { ok: false, error: `${label} 必須為整數` };
  }
  if (options.allowZero === false && n <= 0) {
    return { ok: false, error: `${label} 必須大於 0` };
  }
  if (n < min || n > max) {
    return { ok: false, error: `${label} 必須介於 ${min} 與 ${max} 之間` };
  }
  return { ok: true, value: n };
}

export function createApp(): Express {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '256kb' }));
  app.use('/public', express.static(resolveRootPath('public')));
  app.use(express.static(resolveRootPath('public')));

  const validateStockParam = (req: Request, res: Response): string | null => {
    const sid = String(req.params.stock_id || '').trim();
    if (!isValidStockId(sid)) {
      err(res, '無效的股票代號格式（請輸入 2～10 碼英數字代號）', 400);
      return null;
    }
    return sid;
  };

  app.get('/', (_req: Request, res: Response) => {
    const indexPath = resolveRootPath('index.html');
    if (fs.existsSync(indexPath)) {
      return res.sendFile(indexPath);
    }
    return res.status(404).send('index.html not found');
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    return ok(res, { status: 'ok', version: '2.2.0', is_syncing: store.isSyncing });
  });

  app.get('/api/companies', (_req: Request, res: Response) => {
    const records = getCompanyList(true).map((c) => {
      const isPb = isExcludedIndustry(c.ind_code) || isExcludedIndustry(c.ind_name);
      return {
        stock_id: c.stock_id,
        company_name: c.short_name || c.company_name,
        full_name: c.company_name,
        industry_code: c.ind_code,
        industry_name: c.ind_name,
        valuation_mode: isPb ? 'PB' : 'PE',
      };
    });
    return ok(res, records);
  });

  app.get('/api/company/:stock_id', (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    const c = store.companies.get(sid);
    if (!c) return err(res, `找不到公司代號 ${sid}`, 404);
    return ok(res, c);
  });

  app.get('/api/revenue/:stock_id', async (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    await ensureMonthlyRevenueHistory(sid);
    const rows = getMonthlyRevenue(sid);
    if (!rows.length) return err(res, `找不到 ${sid} 月營收資料`, 404);
    return ok(res, rows);
  });

  app.get('/api/eps/:stock_id', (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    const rows = getEpsData(sid);
    if (!rows.length) {
      const bw = getImpliedEpsFromPe(sid);
      if (bw && Number.isFinite(bw.implied_ttm_eps)) {
        return ok(res, [
          {
            stock_id: sid,
            company_name: '',
            year: 2026,
            quarter: 1,
            year_western: 2026,
            eps_basic: Math.round(bw.implied_ttm_eps * 100) / 100,
            is_fallback: true,
          },
        ]);
      }
      return err(res, `找不到 ${sid} EPS 資料`, 404);
    }
    return ok(res, rows);
  });

  app.get('/api/price/current/:stock_id', (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    const pe = getPeRatio(sid);
    if (!pe) return err(res, `找不到 ${sid} 股價資料`, 404);
    return ok(res, {
      close_price: pe.close_price,
      pe_ratio: pe.pe_ratio,
      pb_ratio: pe.pb_ratio,
    });
  });

  app.get('/api/price/annual/:stock_id', (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    const rows = getAnnualPriceRange(sid);
    if (!rows.length) return err(res, `找不到 ${sid} 年度股價資料`, 404);
    return ok(
      res,
      rows.map((r) => ({
        year: r.year,
        year_tw: r.year_tw,
        price_high: r.price_high,
        price_low: r.price_low,
        avg_close: r.avg_close,
        adj_avg_close: r.adj_avg_close ?? null,
        adj_close_end: r.adj_close_end ?? null,
      }))
    );
  });

  app.get('/api/pe_ratio/:stock_id', (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    const row = getPeRatio(sid);
    if (!row) return err(res, `找不到 ${sid} 本益比資料`, 404);
    return ok(res, {
      pe_ratio: row.pe_ratio,
      div_yield: row.div_yield,
      pb_ratio: row.pb_ratio,
      close_price: row.close_price,
      fiscal_year_quarter: row.fiscal_year_quarter,
    });
  });

  app.get('/api/dividend/:stock_id', (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    const rows = getDividends(sid).slice(0, 10);
    return ok(res, rows);
  });

  app.get('/api/valuation/:stock_id', async (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    await ensureComprehensiveFinancialHistory(sid);
    return ok(res, peValuation({ stock_id: sid }));
  });

  app.post('/api/valuation', async (req: Request, res: Response) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return err(res, '請求格式錯誤，需為 JSON 物件', 400);
    }
    const body = req.body as Record<string, any>;
    const sid = String(body.stock_id || '').trim();
    if (!sid || !isValidStockId(sid)) {
      return err(res, '請提供有效的股票代號（2～10 碼英數字）', 400);
    }

    let epsByYear: Record<number, number> | null = null;
    if (body.eps_by_year !== undefined && body.eps_by_year !== null) {
      if (typeof body.eps_by_year !== 'object' || Array.isArray(body.eps_by_year)) {
        return err(res, 'eps_by_year 必須為年度鍵值物件', 400);
      }
      epsByYear = {};
      for (const [k, v] of Object.entries(body.eps_by_year)) {
        const yr = Number(k);
        const n = Number(v);
        if (!Number.isInteger(yr) || yr < 79 || yr > 2100) {
          return err(res, `eps_by_year 包含無效年份: ${k}`, 400);
        }
        if (!Number.isFinite(n) || n <= 0) {
          return err(res, `eps_by_year[${k}] 必須為大於 0 的有效數字`, 400);
        }
        epsByYear[yr] = n;
      }
    }

    const sharesCheck = parseOptionalBoundedNumber(body.shares_outstanding, '流通在外股數', 1, 1e13, {
      allowZero: false,
    });
    if (!sharesCheck.ok) return err(res, sharesCheck.error, 400);

    const cashDivCheck = parseOptionalBoundedNumber(body.cash_div, '現金股利', 0, 5000);
    if (!cashDivCheck.ok) return err(res, cashDivCheck.error, 400);

    const finScoreCheck = parseOptionalBoundedNumber(body.financial_score, '財務指標評分', 0, 9);
    if (!finScoreCheck.ok) return err(res, finScoreCheck.error, 400);

    const growthCheck = parseOptionalBoundedNumber(body.growth_rate_override, '營收成長率覆寫', -0.95, 5);
    if (!growthCheck.ok) return err(res, growthCheck.error, 400);

    const marginCheck = parseOptionalBoundedNumber(body.avg_net_margin_override, '淨利率覆寫', 0.001, 1);
    if (!marginCheck.ok) return err(res, marginCheck.error, 400);

    const multCheck = parseOptionalBoundedNumber(body.multiplier_scale_override, '倍數調整比率', 0.1, 5);
    if (!multCheck.ok) return err(res, multCheck.error, 400);

    const roeCheck = parseOptionalBoundedNumber(body.roe_override, 'ROE 覆寫', -0.5, 1);
    if (!roeCheck.ok) return err(res, roeCheck.error, 400);

    const payoutCheck = parseOptionalBoundedNumber(body.payout_override, '配發率覆寫', 0, 1);
    if (!payoutCheck.ok) return err(res, payoutCheck.error, 400);

    let knownQuarterlyEps: number[] | undefined = undefined;
    if (body.known_quarterly_eps !== undefined && body.known_quarterly_eps !== null) {
      if (!Array.isArray(body.known_quarterly_eps) || body.known_quarterly_eps.length > 4) {
        return err(res, 'known_quarterly_eps 必須為最多 4 筆數字之陣列', 400);
      }
      knownQuarterlyEps = [];
      for (const qVal of body.known_quarterly_eps) {
        const n = Number(qVal);
        if (!Number.isFinite(n) || n < -500 || n > 5000) {
          return err(res, 'known_quarterly_eps 包含無效數值', 400);
        }
        knownQuarterlyEps.push(n);
      }
    }

    const industryCode =
      typeof body.industry_code === 'string' && body.industry_code.trim()
        ? body.industry_code.trim().slice(0, 16)
        : 'ci';

    await ensureComprehensiveFinancialHistory(sid);
    const result = peValuation({
      stock_id: sid,
      eps_by_year: epsByYear,
      shares_outstanding: sharesCheck.value,
      known_quarterly_eps: knownQuarterlyEps,
      cash_div: cashDivCheck.value,
      financial_score: finScoreCheck.value,
      industry_code: industryCode,
      growth_rate_override: growthCheck.value,
      avg_net_margin_override: marginCheck.value,
      multiplier_scale_override: multCheck.value,
      roe_override: roeCheck.value,
      payout_override: payoutCheck.value,
    });
    return ok(res, result);
  });

  app.get('/api/income/:stock_id', (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    const rows = getIncomeStatement(sid);
    if (!rows.length) {
      const bw = getImpliedEpsFromPe(sid);
      if (bw && Number.isFinite(bw.implied_ttm_eps)) {
        return ok(res, [
          {
            stock_id: sid,
            company_name: '',
            year: 2026,
            quarter: 1,
            revenue: null,
            net_income: null,
            eps_basic: Math.round(bw.implied_ttm_eps * 100) / 100,
            operating_profit: null,
            is_fallback: true,
          },
        ]);
      }
      return err(res, `找不到 ${sid} 損益表資料`, 404);
    }
    return ok(res, rows.slice(0, 8));
  });

  app.get('/api/balance/:stock_id', (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    const mops = getMopsReports(sid);
    if (mops.length > 0) return ok(res, mops);
    const bs = store.balanceSheets.get(sid) ?? [];
    if (!bs.length) return err(res, `找不到 ${sid} 資產負債表資料`, 404);
    return ok(res, bs);
  });

  app.all('/api/scan/start', async (req: Request, res: Response) => {
    const rawPayload = req.method === 'POST' ? { ...req.query, ...(req.body || {}) } : req.query;
    const filters = parseScanFilterQuery(rawPayload as Record<string, any>);
    if (isBatchMopsCrawlerRunning()) {
      return err(res, '完整同步＋補齊財報執行中，請待完成後再啟動市場掃描', 409);
    }
    if (!isScannerRunning()) {
      void runFullMarketScan(filters);
    }
    return ok(res, getScanStatus(filters));
  });

  app.get('/api/scan/status', (req: Request, res: Response) => {
    const q = req.query as Record<string, any>;
    const hasFilters = Object.keys(q).length > 0;
    const scanData = getScanStatus(hasFilters ? parseScanFilterQuery(q) : undefined);
    return ok(res, {
      ...scanData,
      sync_status: getCrawlerStatus(),
    });
  });

  app.get('/api/workflow/status', (req: Request, res: Response) => {
    const q = req.query as Record<string, any>;
    const hasFilters = Object.keys(q).length > 0;
    const sync = getCrawlerStatus();
    const scan = getScanStatus(hasFilters ? parseScanFilterQuery(q) : undefined);
    const active_mode = isBatchMopsCrawlerRunning()
      ? 'sync'
      : isScannerRunning()
      ? 'scan'
      : 'idle';
    return ok(res, {
      active_mode,
      sync,
      scan,
    });
  });

  app.get('/api/scan/full', async (req: Request, res: Response) => {
    if (isBatchMopsCrawlerRunning()) {
      return err(res, '完整同步＋補齊財報執行中，請待完成後再啟動市場掃描', 409);
    }
    const filters = parseScanFilterQuery(req.query as Record<string, any>);
    const data = await runFullMarketScan(filters);
    if (data.aborted) {
      return res.status(503).json({
        success: false,
        error: data.abort_reason || '掃描中止',
        error_code: data.error_code,
        data,
      });
    }
    return ok(res, data);
  });

  app.get('/api/scan/export', async (req: Request, res: Response) => {
    const filters = parseScanFilterQuery(req.query as Record<string, any>);
    let sourceRows = getLatestScanEvaluatedRows();
    if (!sourceRows.length) {
      const fresh = await runFullMarketScan({ ...filters, rr_threshold: 0 });
      if (fresh.aborted) {
        return err(res, fresh.abort_reason || '資料庫尚無有效收盤基準日，請先執行「資料同步」', 409);
      }
      sourceRows = getLatestScanEvaluatedRows();
    }
    if (!sourceRows.length) {
      return err(res, '本地資料庫目前尚無完整可供估值匯出的個股，請先執行「資料同步」', 409);
    }
    const rows = filterAndSortScanResults(sourceRows, filters);
    if (!rows.length) {
      return err(res, '目前篩選條件下無符合個股可匯出', 409);
    }

    const csvContent = formatScanResultsCsv(rows);
    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="twse_valuation_scan_${dateStamp}.csv"`);
    return res.send(csvContent);
  });

  app.get('/api/shareholding/:stock_id', async (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    const forceRefresh = ['1', 'true', 'True'].includes(String(req.query.refresh || '0'));
    try {
      const data = await getShareholdingData(sid, forceRefresh);
      return ok(res, data);
    } catch (e) {
      console.error(`[Shareholding] Failed for ${sid}:`, e);
      return err(res, '無法取得集保股權分散資料，請稍後再試', 500);
    }
  });

  app.get('/api/mops/report/:stock_id', async (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    await ensureComprehensiveFinancialHistory(sid);
    const rows = getMopsReports(sid);
    if (!rows.length) return err(res, `找不到 ${sid} MOPS 財報資料`, 404);
    return ok(res, rows);
  });

  // 個股同步與全市場批次同步
  app.all('/api/stock/sync/:stock_id', async (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    try {
      const data = await syncSingleStockAllData(sid);
      return ok(res, data);
    } catch (e) {
      console.error(`[MOPS Sync] Failed for ${sid}:`, e);
      return err(res, '同步標的資料失敗，請稍後再試', 500);
    }
  });

  app.post('/api/market/sync/start', (req: Request, res: Response) => {
    const payload = (req.body || {}) as Record<string, any>;
    let validatedIds: string[] | null = null;
    if (payload.stock_ids !== undefined && payload.stock_ids !== null) {
      if (!Array.isArray(payload.stock_ids) || payload.stock_ids.length > 2000) {
        return err(res, 'stock_ids 必須為最多 2000 筆股票代號的陣列', 400);
      }
      validatedIds = [];
      for (const rawId of payload.stock_ids) {
        const s = String(rawId ?? '').trim();
        if (!isValidStockId(s)) {
          return err(res, `stock_ids 包含無效代號: ${s}`, 400);
        }
        validatedIds.push(s);
      }
    }

    const startRes = startBatchMopsCrawler({
      stock_ids: validatedIds,
      sync_twse_first: payload.sync_twse_first !== false,
      auto_scan_after_sync: Boolean(payload.auto_scan_after_sync),
      include_pb: Boolean(payload.include_pb),
    });
    if (!startRes.started) {
      return err(res, startRes.message || '目前無法啟動完整同步，請稍後再試', 409);
    }
    return ok(res, { message: '完整同步＋補齊財報已在背景啟動' });
  });

  app.get('/api/market/sync/status', (_req: Request, res: Response) => {
    return ok(res, getCrawlerStatus());
  });

  app.post('/api/market/sync/stop', (_req: Request, res: Response) => {
    stopBatchMopsCrawler();
    return ok(res, { message: '已發送停止指令，全市場更新將安全中斷' });
  });

  app.get('/api/db/status', (_req: Request, res: Response) => {
    return ok(res, store.getDbStatus());
  });

  app.get('/api/data/health', async (req: Request, res: Response) => {
    try {
      const dimension = String(req.query?.dimension ?? '').trim();
      const search = String(req.query?.search ?? '').trim();
      const rawLimit = Number(req.query?.limit ?? 200);
      const limit = Number.isFinite(rawLimit) ? rawLimit : 200;
      const report = await buildDataHealthReport({ dimension, search, limit });
      return ok(res, report);
    } catch (e) {
      return err(res, `檢驗資料健康失敗: ${(e as Error).message}`, 500);
    }
  });

  app.post('/api/db/sync', async (req: Request, res: Response) => {
    const rawMode = String((req.body as any)?.mode ?? req.query?.mode ?? 'full').toLowerCase();
    const mode: SyncMode = rawMode === 'light' ? 'light' : 'full';
    const status = await syncTwseData(mode);
    return ok(res, { message: `資料庫${mode === 'light' ? '輕量即時' : '完整'}同步完成`, status });
  });

  app.post('/api/db/snapshot', (_req: Request, res: Response) => {
    const result = store.db.exportTextSnapshotNow();
    return ok(res, {
      message: '已更新純文字分片快照',
      snapshot: result,
      info: store.db.getTextSnapshotInfo(),
    });
  });

  app.get('/api/scheduler/status', (_req: Request, res: Response) => {
    return ok(res, getSchedulerStatus());
  });

  app.post('/api/scheduler/config', async (req: Request, res: Response) => {
    if (req.body && (typeof req.body !== 'object' || Array.isArray(req.body))) {
      return err(res, '請求格式錯誤，需為 JSON 物件', 400);
    }
    const body = (req.body || {}) as Record<string, any>;
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      return err(res, 'enabled 必須為布林值 (true/false)', 400);
    }
    if (body.run_now !== undefined && typeof body.run_now !== 'boolean') {
      return err(res, 'run_now 必須為布林值 (true/false)', 400);
    }
    if (body.sync_mode !== undefined && body.sync_mode !== 'light' && body.sync_mode !== 'full') {
      return err(res, 'sync_mode 必須為 light 或 full', 400);
    }

    const hourCheck = parseOptionalBoundedNumber(body.post_market_hour, '盤後排程小時', 0, 23, {
      integerOnly: true,
    });
    if (!hourCheck.ok) return err(res, hourCheck.error, 400);

    const minCheck = parseOptionalBoundedNumber(body.post_market_minute, '盤後排程分鐘', 0, 59, {
      integerOnly: true,
    });
    if (!minCheck.ok) return err(res, minCheck.error, 400);

    const staleCheck = parseOptionalBoundedNumber(body.stale_hours, '過期補抓時數門檻', 1, 168, {
      integerOnly: true,
    });
    if (!staleCheck.ok) return err(res, staleCheck.error, 400);

    updateSchedulerConfig({
      enabled: body.enabled,
      post_market_hour: hourCheck.value ?? undefined,
      post_market_minute: minCheck.value ?? undefined,
      stale_hours: staleCheck.value ?? undefined,
    });
    let syncTrigger: { triggered: boolean; reason: string; sync_mode?: SyncMode; critical_quote_ok?: boolean } | null = null;
    if (body.run_now) {
      const requestedMode: SyncMode | undefined =
        body.sync_mode === 'light' || body.sync_mode === 'full' ? body.sync_mode : 'light';
      syncTrigger = await evaluateAndRunScheduledSync(true, requestedMode);
    }
    return ok(res, { ...getSchedulerStatus(), trigger: syncTrigger });
  });

  app.get('/api/watchlist', (_req: Request, res: Response) => {
    return ok(res, buildEnrichedWatchlist());
  });

  app.post('/api/watchlist', (req: Request, res: Response) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return err(res, '請求格式錯誤，需為 JSON 物件', 400);
    }
    const body = req.body as Record<string, any>;
    const sid = String(body.stock_id || '').trim();
    if (!sid || !isValidStockId(sid)) {
      return err(res, '請提供有效的股票代號（2～10 碼英數字）', 400);
    }
    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
      return err(res, '備註內容格式必須為文字', 400);
    }
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > 200) {
      return err(res, '備註長度不可超過 200 字', 400);
    }

    const targetCheck = parseOptionalBoundedNumber(
      body.target_buy_price,
      '目標買價',
      0.01,
      1_000_000,
      { allowZero: false }
    );
    if (!targetCheck.ok) {
      return err(res, targetCheck.error, 400);
    }
    const targetBuyPrice =
      targetCheck.value !== null ? Math.round(targetCheck.value * 100) / 100 : null;

    store.db.upsertWatchlistItem(sid, note, targetBuyPrice);
    store.db.checkpointWal();
    return ok(res, buildEnrichedWatchlist());
  });

  app.delete('/api/watchlist/:stock_id', (req: Request, res: Response) => {
    const sid = validateStockParam(req, res);
    if (!sid) return;
    store.db.removeWatchlistItem(sid);
    store.db.checkpointWal();
    return ok(res, buildEnrichedWatchlist());
  });

  app.use((error: any, _req: Request, res: Response, _next: NextFunction) => {
    if (error?.type === 'entity.parse.failed' || error instanceof SyntaxError) {
      return err(res, '請求 JSON 格式錯誤', 400);
    }
    if (error?.type === 'entity.too.large') {
      return err(res, '請求內容超過大小上限', 413);
    }
    console.error('[Server] Unhandled error:', error);
    return err(res, '伺服器內部錯誤，請稍後再試', 500);
  });

  return app;
}

const isDirectExecution = (() => {
  try {
    if (!process.argv[1]) return false;
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isDirectExecution) {
  const PORT = Number(process.env.PORT || 3000);
  const app = createApp();
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`TWSE PE Valuation server running on http://0.0.0.0:${PORT}`);
    startAutoSyncScheduler();
  });

  const gracefulShutdown = (signal: string) => {
    console.log(`[Server] Received ${signal}, shutting down cleanly...`);
    stopAutoSyncScheduler();
    stopBatchMopsCrawler();
    server.close(() => {
      try {
        store.db.close();
      } catch {
        // ignore close error
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
}
