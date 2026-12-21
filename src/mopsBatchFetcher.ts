import { fetchWithRetry } from './httpClient.js';
import { getTaipeiDateParts } from './mopsCalendar.js';
import {
  getCandidateQuarters,
  mergeMopsReportPreferRicher,
  upsertMopsReportsBatchIntoStore,
} from './mopsFetcher.js';
import {
  MopsReportRow,
  MonthlyRevenueRow,
  store,
} from './store.js';

const STOCK_CODE_RE = /^[A-Za-z0-9]{4,8}$/;

function cleanCellText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMopsNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  let s = raw.replace(/,/g, '').replace(/\s+/g, '').trim();
  if (!s || s === '-' || s === '--' || s === '—' || s === 'N/A' || s === '不適用') {
    return null;
  }
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('+')) {
    s = s.slice(1);
  } else if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  }
  const num = Number(s);
  if (!Number.isFinite(num)) return null;
  return negative ? -num : num;
}

function extractHtmlTables(html: string): string[][][] {
  const tableMatches = html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi);
  const tables: string[][][] = [];
  for (const tm of tableMatches) {
    const rows: string[][] = [];
    for (const rm of tm[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells: string[] = [];
      for (const cm of rm[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)) {
        cells.push(cleanCellText(cm[1]));
      }
      if (cells.length > 0) rows.push(cells);
    }
    if (rows.length > 0) tables.push(rows);
  }
  return tables;
}

export interface ParsedBatchMonthlyRevenueRow {
  stock_id: string;
  company_name: string;
  rev_month: number;
  rev_last_year: number;
  rev_mom_pct: number;
  rev_yoy_pct: number;
  rev_ytd: number;
}

/**
 * 解析 MOPS 公開資訊觀測站「每月營業收入彙總表」(t21sc03_{rocY}_{month}_{0|1}.html, Big5 編碼)
 */
export function parseT21sc03Html(html: string): ParsedBatchMonthlyRevenueRow[] {
  const tables = extractHtmlTables(html);
  const byStock = new Map<string, ParsedBatchMonthlyRevenueRow>();

  for (const rows of tables) {
    for (const cells of rows) {
      if (cells.length < 8) continue;
      const sid = (cells[0] || '').trim();
      if (!STOCK_CODE_RE.test(sid)) continue;
      if (sid === '公司代號' || sid === '合計' || sid === '總計') continue;

      const revMonth = parseMopsNumber(cells[2]);
      if (revMonth === null || revMonth < 0) continue;

      const revLastYear = parseMopsNumber(cells[4]) ?? 0;
      const revMom = parseMopsNumber(cells[5]) ?? 0;
      const revYoy = parseMopsNumber(cells[6]) ?? 0;
      const revYtd = parseMopsNumber(cells[7]) ?? 0;

      byStock.set(sid, {
        stock_id: sid,
        company_name: (cells[1] || '').trim(),
        rev_month: revMonth,
        rev_last_year: revLastYear,
        rev_mom_pct: revMom,
        rev_yoy_pct: revYoy,
        rev_ytd: revYtd,
      });
    }
  }

  return Array.from(byStock.values());
}

export interface BatchIncomeParsed {
  stock_id: string;
  revenue: number | null;
  gross_profit: number | null;
  operating_profit: number | null;
  operating_expenses: number | null;
  non_op_income_expenses: number | null;
  pretax_income: number | null;
  net_income: number | null;
  eps_basic: number | null;
}

export interface BatchBalanceParsed {
  stock_id: string;
  total_assets: number | null;
  current_assets: number | null;
  total_liabilities: number | null;
  current_liabilities: number | null;
  total_equity: number | null;
  share_capital: number | null;
  cash_and_equivalents: number | null;
}

export interface BatchCashFlowParsed {
  stock_id: string;
  cfo: number | null;
  cfi: number | null;
  cff: number | null;
}

function buildHeaderIndex(headers: string[]): Map<string, number> {
  const map = new Map<string, number>();
  headers.forEach((h, idx) => {
    const clean = h.trim();
    if (clean && !map.has(clean)) {
      map.set(clean, idx);
    }
  });
  return map;
}

function pickByHeader(
  cells: string[],
  headerIdx: Map<string, number>,
  candidates: string[]
): number | null {
  for (const h of candidates) {
    const idx = headerIdx.get(h);
    if (idx !== undefined && idx < cells.length) {
      const val = parseMopsNumber(cells[idx]);
      if (val !== null) return val;
    }
  }
  return null;
}

/**
 * 解析 MOPS 全市場「綜合損益彙總表」(ajax_t163sb04)，涵蓋一般業、銀行、證券、金控、保險、異業 6 大表
 * 注意：MOPS t163sb04 各季皆為「年初累計至今 (YTD)」金額，須由外層依 Q1/Q2/Q3 還原單季值
 */
export function parseT163sb04Html(html: string): Map<string, BatchIncomeParsed> {
  const tables = extractHtmlTables(html);
  const out = new Map<string, BatchIncomeParsed>();

  for (const rows of tables) {
    if (rows.length < 2) continue;
    const headerRow = rows[0];
    if (!headerRow[0]?.includes('公司代號')) continue;
    const hIdx = buildHeaderIndex(headerRow);
    const sidIdx = hIdx.get('公司代號') ?? 0;

    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i];
      const sid = (cells[sidIdx] || '').trim();
      if (!STOCK_CODE_RE.test(sid)) continue;

      let revenue = pickByHeader(cells, hIdx, ['營業收入', '淨收益', '收益', '收入']);
      if (revenue === null) {
        const netInt = pickByHeader(cells, hIdx, ['利息淨收益']);
        const nonInt = pickByHeader(cells, hIdx, ['利息以外淨損益', '利息以外淨收益']);
        if (netInt !== null || nonInt !== null) {
          revenue = (netInt ?? 0) + (nonInt ?? 0);
        } else {
          const insSrv = pickByHeader(cells, hIdx, ['保險服務結果']);
          const finRes = pickByHeader(cells, hIdx, ['財務結果']);
          const othRes = pickByHeader(cells, hIdx, ['其他營業結果']);
          if (insSrv !== null || finRes !== null || othRes !== null) {
            revenue = (insSrv ?? 0) + (finRes ?? 0) + (othRes ?? 0);
          }
        }
      }

      const grossProfit = pickByHeader(cells, hIdx, [
        '營業毛利（毛損）淨額',
        '營業毛利（毛損）',
      ]);
      const opExpenses = pickByHeader(cells, hIdx, [
        '營業費用',
        '支出及費用',
        '支出',
      ]);
      let opProfit = pickByHeader(cells, hIdx, ['營業利益（損失）', '營業利益']);
      let nonOp = pickByHeader(cells, hIdx, ['營業外收入及支出', '營業外損益']);
      let pretax = pickByHeader(cells, hIdx, [
        '稅前淨利（淨損）',
        '繼續營業單位稅前淨利（淨損）',
        '繼續營業單位稅前損益',
        '繼續營業單位稅前純益（純損）',
      ]);

      if (opProfit === null && pretax !== null && nonOp !== null) {
        opProfit = pretax - nonOp;
      } else if (opProfit === null && pretax !== null) {
        opProfit = pretax;
        if (nonOp === null) nonOp = 0;
      }
      if (pretax === null && opProfit !== null && nonOp !== null) {
        pretax = opProfit + nonOp;
      }
      if (nonOp === null && pretax !== null && opProfit !== null) {
        nonOp = pretax - opProfit;
      }

      const netIncome = pickByHeader(cells, hIdx, [
        '淨利（損）歸屬於母公司業主',
        '本期淨利（淨損）',
        '本期稅後淨利（淨損）',
        '繼續營業單位本期淨利（淨損）',
        '繼續營業單位本期稅後淨利（淨損）',
        '繼續營業單位本期純益（純損）',
      ]);
      const epsBasic = pickByHeader(cells, hIdx, ['基本每股盈餘（元）', '基本每股盈餘']);

      if (revenue === null && netIncome === null && pretax === null) continue;

      out.set(sid, {
        stock_id: sid,
        revenue,
        gross_profit: grossProfit,
        operating_profit: opProfit,
        operating_expenses: opExpenses,
        non_op_income_expenses: nonOp,
        pretax_income: pretax,
        net_income: netIncome,
        eps_basic: epsBasic,
      });
    }
  }

  return out;
}

/**
 * 解析 MOPS 全市場「資產負債彙總表」(ajax_t163sb05)
 */
export function parseT163sb05Html(html: string): Map<string, BatchBalanceParsed> {
  const tables = extractHtmlTables(html);
  const out = new Map<string, BatchBalanceParsed>();

  for (const rows of tables) {
    if (rows.length < 2) continue;
    const headerRow = rows[0];
    if (!headerRow[0]?.includes('公司代號')) continue;
    const hIdx = buildHeaderIndex(headerRow);
    const sidIdx = hIdx.get('公司代號') ?? 0;

    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i];
      const sid = (cells[sidIdx] || '').trim();
      if (!STOCK_CODE_RE.test(sid)) continue;

      const totalAssets = pickByHeader(cells, hIdx, ['資產總計', '資產總額']);
      const currentAssets = pickByHeader(cells, hIdx, ['流動資產']);
      const totalLiab = pickByHeader(cells, hIdx, ['負債總計', '負債總額']);
      const currentLiab = pickByHeader(cells, hIdx, ['流動負債']);
      const totalEquity = pickByHeader(cells, hIdx, [
        '歸屬於母公司業主權益合計',
        '歸屬於母公司業主之權益合計',
        '歸屬於母公司業主之權益',
        '權益總計',
        '權益總額',
      ]);
      const shareCapital = pickByHeader(cells, hIdx, ['股本']);
      const cashAndEquiv = pickByHeader(cells, hIdx, ['現金及約當現金']);

      if (totalAssets === null && totalEquity === null) continue;

      out.set(sid, {
        stock_id: sid,
        total_assets: totalAssets,
        current_assets: currentAssets,
        total_liabilities: totalLiab,
        current_liabilities: currentLiab,
        total_equity: totalEquity,
        share_capital: shareCapital,
        cash_and_equivalents: cashAndEquiv,
      });
    }
  }

  return out;
}

/**
 * 解析 MOPS 全市場「現金流量彙總表」(ajax_t163sb20)
 */
export function parseT163sb20Html(html: string): Map<string, BatchCashFlowParsed> {
  const tables = extractHtmlTables(html);
  const out = new Map<string, BatchCashFlowParsed>();

  for (const rows of tables) {
    if (rows.length < 2) continue;
    const headerRow = rows[0];
    if (!headerRow[0]?.includes('公司代號')) continue;
    const hIdx = buildHeaderIndex(headerRow);
    const sidIdx = hIdx.get('公司代號') ?? 0;

    for (let i = 1; i < rows.length; i++) {
      const cells = rows[i];
      const sid = (cells[sidIdx] || '').trim();
      if (!STOCK_CODE_RE.test(sid)) continue;

      const cfo = pickByHeader(cells, hIdx, ['營業活動之淨現金流入（流出）']);
      const cfi = pickByHeader(cells, hIdx, ['投資活動之淨現金流入（流出）']);
      const cff = pickByHeader(cells, hIdx, ['籌資活動之淨現金流入（流出）']);

      if (cfo === null && cfi === null && cff === null) continue;

      out.set(sid, {
        stock_id: sid,
        cfo,
        cfi,
        cff,
      });
    }
  }

  return out;
}

function subNullable(a: number | null, b: number | null): number | null {
  if (a === null) return null;
  if (b === null) return a;
  return a - b;
}

function round2(n: number | null): number | null {
  return n !== null && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/**
 * 將 MOPS 彙總損益表 Q2 (H1 YTD) / Q3 (9M YTD) 還原為單季數值；
 * Q1 原即為單季，Q4 維持全年度累計（與 t164sb01 及 getNormalizedMopsQuarters() 慣例完全一致）。
 */
export function decumulateSummaryQuarterIs(
  sid: string,
  year: number,
  quarter: number,
  ytdIs: BatchIncomeParsed,
  existingReports: MopsReportRow[],
  ytdLookup?: Map<string, BatchIncomeParsed>
): BatchIncomeParsed {
  if (quarter === 1 || quarter === 4) {
    return ytdIs;
  }

  if (quarter === 2) {
    const q1Batch = ytdLookup?.get(`${sid}:${year}:1`);
    const q1Store = !q1Batch
      ? existingReports.find((r) => r.year === year && r.quarter === 1 && !r.is_estimated)
      : undefined;
    const p1 = q1Batch
      ? q1Batch
      : q1Store
      ? {
          stock_id: sid,
          revenue: q1Store.revenue,
          gross_profit: q1Store.gross_profit,
          operating_profit: q1Store.operating_profit,
          operating_expenses: q1Store.operating_expenses,
          non_op_income_expenses: q1Store.non_op_income_expenses,
          pretax_income: q1Store.pretax_income ?? null,
          net_income: q1Store.net_income,
          eps_basic: q1Store.eps_basic,
        }
      : null;

    if (!p1) return ytdIs;
    return {
      stock_id: sid,
      revenue: subNullable(ytdIs.revenue, p1.revenue),
      gross_profit: subNullable(ytdIs.gross_profit, p1.gross_profit),
      operating_profit: subNullable(ytdIs.operating_profit, p1.operating_profit),
      operating_expenses: subNullable(ytdIs.operating_expenses, p1.operating_expenses),
      non_op_income_expenses: subNullable(ytdIs.non_op_income_expenses, p1.non_op_income_expenses),
      pretax_income: subNullable(ytdIs.pretax_income, p1.pretax_income),
      net_income: subNullable(ytdIs.net_income, p1.net_income),
      eps_basic: round2(subNullable(ytdIs.eps_basic, p1.eps_basic)),
    };
  }

  if (quarter === 3) {
    const h1Batch = ytdLookup?.get(`${sid}:${year}:2`);
    if (h1Batch) {
      return {
        stock_id: sid,
        revenue: subNullable(ytdIs.revenue, h1Batch.revenue),
        gross_profit: subNullable(ytdIs.gross_profit, h1Batch.gross_profit),
        operating_profit: subNullable(ytdIs.operating_profit, h1Batch.operating_profit),
        operating_expenses: subNullable(ytdIs.operating_expenses, h1Batch.operating_expenses),
        non_op_income_expenses: subNullable(ytdIs.non_op_income_expenses, h1Batch.non_op_income_expenses),
        pretax_income: subNullable(ytdIs.pretax_income, h1Batch.pretax_income),
        net_income: subNullable(ytdIs.net_income, h1Batch.net_income),
        eps_basic: round2(subNullable(ytdIs.eps_basic, h1Batch.eps_basic)),
      };
    }

    const q1 = existingReports.find((r) => r.year === year && r.quarter === 1 && !r.is_estimated);
    const q2 = existingReports.find((r) => r.year === year && r.quarter === 2 && !r.is_estimated);
    if (q1 && q2) {
      const sumOrNull = (a: number | null | undefined, b: number | null | undefined) =>
        a !== null && a !== undefined && b !== null && b !== undefined ? a + b : null;
      return {
        stock_id: sid,
        revenue: subNullable(ytdIs.revenue, sumOrNull(q1.revenue, q2.revenue)),
        gross_profit: subNullable(ytdIs.gross_profit, sumOrNull(q1.gross_profit, q2.gross_profit)),
        operating_profit: subNullable(ytdIs.operating_profit, sumOrNull(q1.operating_profit, q2.operating_profit)),
        operating_expenses: subNullable(
          ytdIs.operating_expenses,
          sumOrNull(q1.operating_expenses, q2.operating_expenses)
        ),
        non_op_income_expenses: subNullable(
          ytdIs.non_op_income_expenses,
          sumOrNull(q1.non_op_income_expenses, q2.non_op_income_expenses)
        ),
        pretax_income: subNullable(ytdIs.pretax_income, sumOrNull(q1.pretax_income, q2.pretax_income)),
        net_income: subNullable(ytdIs.net_income, sumOrNull(q1.net_income, q2.net_income)),
        eps_basic: round2(subNullable(ytdIs.eps_basic, sumOrNull(q1.eps_basic, q2.eps_basic))),
      };
    }
  }

  return ytdIs;
}

function getRecentCalendarMonths(count: number, now = new Date()): Array<{ year: number; month: number }> {
  const { year: calYear, month: calMonth } = getTaipeiDateParts(now);
  const out: Array<{ year: number; month: number }> = [];
  let y = calYear;
  let m = calMonth;
  for (let i = 0; i < count; i++) {
    out.push({ year: y, month: m });
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

async function fetchT21sc03Month(year: number, month: number): Promise<ParsedBatchMonthlyRevenueRow[]> {
  const rocYear = year - 1911;
  const combined = new Map<string, ParsedBatchMonthlyRevenueRow>();

  const parts = await Promise.allSettled(
    [0, 1].map(async (kyFlag) => {
      const url = `https://mopsov.twse.com.tw/nas/t21/sii/t21sc03_${rocYear}_${month}_${kyFlag}.html`;
      const resp = await fetchWithRetry(
        url,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) StockValuationBot/1.0',
          },
        },
        { timeoutMs: 14000, retries: 1, baseDelayMs: 350, hostKey: 'mopsov.twse.com.tw' }
      );
      if (!resp.ok) return [];
      const buf = await resp.arrayBuffer();
      const html = new TextDecoder('big5').decode(buf);
      if (!html || html.length < 200) return [];
      return parseT21sc03Html(html);
    })
  );

  for (const p of parts) {
    if (p.status !== 'fulfilled') continue;
    for (const row of p.value) {
      combined.set(row.stock_id, row);
    }
  }

  return Array.from(combined.values());
}

export interface BatchSyncProgressEvent {
  current: number;
  total: number;
  label: string;
  committedRows: number;
}

/**
 * 依「月份」批次抓取 MOPS 全市場（國內＋KY）每月營業收入彙總表並即時持久化至 twstock.sqlite。
 * 相較於逐股呼叫 FinMind (~1,104 次請求)，36 個月全市場僅需 <= 72 次靜態網頁請求，徹底避免 IP 封鎖。
 */
export async function syncBatchMopsMonthlyRevenues(opts: {
  months?: number;
  concurrency?: number;
  forceRefresh?: boolean;
  isCancelled?: () => boolean;
  onProgress?: (ev: BatchSyncProgressEvent) => void;
} = {}): Promise<{
  fetchedMonths: number;
  skippedMonths: number;
  committedRows: number;
}> {
  const monthCount = Math.max(12, Math.min(48, opts.months ?? 36));
  const concurrency = Math.max(1, Math.min(3, opts.concurrency ?? 3));
  const candidates = getRecentCalendarMonths(monthCount).reverse(); // oldest -> newest
  const companyCount = Math.max(store.companies.size, 900);
  const coverageThreshold = Math.max(700, Math.floor(companyCount * 0.82));

  // Count how many stocks already have each (year, month) in DB/memory
  const existingCounts = new Map<string, number>();
  for (const list of store.monthlyRevenues.values()) {
    for (const r of list) {
      if (!r.rev_month || r.rev_month <= 0) continue;
      const k = `${r.year}-${r.month}`;
      existingCounts.set(k, (existingCounts.get(k) ?? 0) + 1);
    }
  }

  // Always refresh latest 3 months in case of newly filed / amended monthly revenues
  const alwaysRefreshKeys = new Set(
    candidates.slice(-3).map((m) => `${m.year}-${m.month}`)
  );

  const toFetch = opts.forceRefresh
    ? candidates
    : candidates.filter((m) => {
        const key = `${m.year}-${m.month}`;
        if (alwaysRefreshKeys.has(key)) return true;
        return (existingCounts.get(key) ?? 0) < coverageThreshold;
      });

  const skippedMonths = candidates.length - toFetch.length;
  let fetchedMonths = 0;
  let committedRows = 0;
  let doneCount = 0;

  for (let i = 0; i < toFetch.length; i += concurrency) {
    if (opts.isCancelled?.()) break;
    const chunk = toFetch.slice(i, i + concurrency);
    const chunkResults = await Promise.all(
      chunk.map(async (m) => ({
        year: m.year,
        month: m.month,
        rows: await fetchT21sc03Month(m.year, m.month),
      }))
    );

    for (const { year, month, rows } of chunkResults) {
      doneCount += 1;
      if (opts.isCancelled?.()) break;

      if (rows.length > 0) {
        fetchedMonths += 1;
        const dataYm = `${year - 1911}${String(month).padStart(2, '0')}`;
        const dbBatch: MonthlyRevenueRow[] = [];

        for (const r of rows) {
          const comp = store.companies.get(r.stock_id);
          const cname = r.company_name || comp?.short_name || comp?.company_name || '';
          const newRow: MonthlyRevenueRow = {
            stock_id: r.stock_id,
            year,
            month,
            data_ym: dataYm,
            rev_month: r.rev_month,
            rev_ytd: r.rev_ytd,
            rev_last_year: r.rev_last_year,
            rev_month_ly: r.rev_last_year,
            rev_yoy_pct: r.rev_yoy_pct,
            rev_mom_pct: r.rev_mom_pct,
            company_name: cname,
          };

          const existingList = [...(store.monthlyRevenues.get(r.stock_id) ?? [])];
          const idx = existingList.findIndex((x) => x.year === year && x.month === month);
          if (idx >= 0) existingList[idx] = newRow;
          else existingList.push(newRow);
          existingList.sort((a, b) => (b.year !== a.year ? b.year - a.year : b.month - a.month));
          store.monthlyRevenues.set(r.stock_id, existingList.slice(0, 48));
          dbBatch.push(newRow);
        }

        if (dbBatch.length > 0) {
          store.db.upsertMonthlyRevenues(dbBatch);
          store.bumpBenchmarkVersion();
          committedRows += dbBatch.length;
        }
      }

      opts.onProgress?.({
        current: doneCount,
        total: toFetch.length,
        label: `${year}/${String(month).padStart(2, '0')} (${rows.length} 檔)`,
        committedRows,
      });
    }
  }

  return { fetchedMonths, skippedMonths, committedRows };
}

async function fetchMopsSummaryPost(
  endpoint: 'ajax_t163sb04' | 'ajax_t163sb05' | 'ajax_t163sb20',
  year: number,
  quarter: number
): Promise<string> {
  const rocYear = String(year - 1911);
  const season = String(quarter).padStart(2, '0');
  const body = new URLSearchParams({
    encodeURIComponent: '1',
    step: '1',
    firstin: '1',
    off: '1',
    TYPEK: 'sii',
    year: rocYear,
    season,
  }).toString();

  const resp = await fetchWithRetry(
    `https://mopsov.twse.com.tw/mops/web/${endpoint}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) StockValuationBot/1.0',
      },
      body,
    },
    { timeoutMs: 25000, retries: 1, baseDelayMs: 500, hostKey: 'mopsov.twse.com.tw' }
  );
  if (!resp.ok) return '';
  return await resp.text();
}

/**
 * 依「季度」批次抓取 MOPS 全市場三大財務報表彙總表：
 * - ajax_t163sb04（綜合損益彙總表）
 * - ajax_t163sb05（資產負債彙總表）
 * - ajax_t163sb20（現金流量彙總表）
 * 單一季度僅需 3 次 POST 即覆蓋全部 ~1,090 家上市企業（含一般、銀行、金控、保險、證券、異業），
 * 並以非破壞性合併即時寫入 twstock.sqlite，保留任何已抓齊之 mops_ixbrl 精細欄位。
 */
export async function syncBatchMopsQuarterlyFinancials(opts: {
  quarters?: number;
  forceRefresh?: boolean;
  isCancelled?: () => boolean;
  onProgress?: (ev: BatchSyncProgressEvent) => void;
} = {}): Promise<{
  fetchedQuarters: number;
  skippedQuarters: number;
  committedRows: number;
}> {
  const targetQuarters = Math.max(8, Math.min(24, opts.quarters ?? 20));
  // Chronological oldest -> newest so Q1 & Q2 YTD values are available when de-cumulating Q2 & Q3
  const candidates = getCandidateQuarters(targetQuarters).reverse();
  const companyCount = Math.max(store.companies.size, 900);
  const coverageThreshold = Math.max(750, Math.floor(companyCount * 0.80));

  const quarterCoverage = new Map<string, number>();
  for (const list of store.mopsReports.values()) {
    for (const r of list) {
      if (r.is_estimated) continue;
      if (r.cfo === null || r.cfo === undefined) continue;
      const hasInc = r.revenue !== null || r.net_income !== null || r.pretax_income !== null;
      if (!hasInc) continue;
      const k = `${r.year}Q${r.quarter}`;
      quarterCoverage.set(k, (quarterCoverage.get(k) ?? 0) + 1);
    }
  }

  // Always refresh the latest 2 candidate quarters in case newly extended KY / Financial Holding filings landed
  const alwaysRefreshKeys = new Set(
    candidates.slice(-2).map((q) => `${q.year}Q${q.quarter}`)
  );

  const toFetch = opts.forceRefresh
    ? candidates
    : candidates.filter((q) => {
        const key = `${q.year}Q${q.quarter}`;
        if (alwaysRefreshKeys.has(key)) return true;
        return (quarterCoverage.get(key) ?? 0) < coverageThreshold;
      });

  const skippedQuarters = candidates.length - toFetch.length;
  const ytdIsByStockQuarter = new Map<string, BatchIncomeParsed>();
  let fetchedQuarters = 0;
  let committedRows = 0;

  for (let i = 0; i < toFetch.length; i++) {
    if (opts.isCancelled?.()) break;
    const { year, quarter } = toFetch[i];

    const [isHtml, bsHtml, cfHtml] = await Promise.all([
      fetchMopsSummaryPost('ajax_t163sb04', year, quarter).catch(() => ''),
      fetchMopsSummaryPost('ajax_t163sb05', year, quarter).catch(() => ''),
      fetchMopsSummaryPost('ajax_t163sb20', year, quarter).catch(() => ''),
    ]);

    const isMap = isHtml ? parseT163sb04Html(isHtml) : new Map<string, BatchIncomeParsed>();
    const bsMap = bsHtml ? parseT163sb05Html(bsHtml) : new Map<string, BatchBalanceParsed>();
    const cfMap = cfHtml ? parseT163sb20Html(cfHtml) : new Map<string, BatchCashFlowParsed>();

    // Record raw YTD IS map before de-cumulating Q2/Q3
    for (const [sid, isParsed] of isMap.entries()) {
      ytdIsByStockQuarter.set(`${sid}:${year}:${quarter}`, isParsed);
    }

    const allStockIds = new Set<string>([...isMap.keys(), ...bsMap.keys(), ...cfMap.keys()]);
    const nowTs = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const batchRows: MopsReportRow[] = [];

    for (const sid of allStockIds) {
      const existingList = store.mopsReports.get(sid) ?? [];
      const existing = existingList.find((r) => r.year === year && r.quarter === quarter && !r.is_estimated);

      const rawIs = isMap.get(sid) ?? null;
      const standaloneIs = rawIs
        ? decumulateSummaryQuarterIs(sid, year, quarter, rawIs, existingList, ytdIsByStockQuarter)
        : null;
      const bs = bsMap.get(sid) ?? null;
      const cf = cfMap.get(sid) ?? null;

      if (!standaloneIs && !bs && !cf) continue;

      const summaryRow: MopsReportRow = {
        stock_id: sid,
        year,
        quarter,
        revenue: standaloneIs?.revenue ?? null,
        gross_profit: standaloneIs?.gross_profit ?? null,
        operating_profit: standaloneIs?.operating_profit ?? null,
        net_income: standaloneIs?.net_income ?? null,
        eps_basic: standaloneIs?.eps_basic ?? null,
        operating_expenses: standaloneIs?.operating_expenses ?? null,
        selling_expenses: null,
        rd_expenses: null,
        non_op_income_expenses: standaloneIs?.non_op_income_expenses ?? null,
        pretax_income: standaloneIs?.pretax_income ?? null,
        total_assets: bs?.total_assets ?? null,
        total_liabilities: bs?.total_liabilities ?? null,
        total_equity: bs?.total_equity ?? null,
        current_assets: bs?.current_assets ?? null,
        current_liabilities: bs?.current_liabilities ?? null,
        cash_and_equivalents: bs?.cash_and_equivalents ?? null,
        inventories: null,
        accounts_receivable: null,
        accounts_payable: null,
        bad_debt_allowance: null,
        bad_debt_is_flow: 0,
        fixed_assets: null,
        share_capital: bs?.share_capital ?? null,
        cfo: cf?.cfo ?? null,
        cfi: cf?.cfi ?? null,
        cff: cf?.cff ?? null,
        capex: null,
        fcf: null,
        auditor_opinion: '無保留意見(MOPS彙總)',
        is_unqualified_opinion: 1,
        is_estimated: false,
        data_source: 'mops_summary',
        updated_at: nowTs,
      };

      const merged = mergeMopsReportPreferRicher(existing, summaryRow);
      batchRows.push(merged);
    }

    if (batchRows.length > 0) {
      upsertMopsReportsBatchIntoStore(batchRows);
      fetchedQuarters += 1;
      committedRows += batchRows.length;
    }

    opts.onProgress?.({
      current: i + 1,
      total: toFetch.length,
      label: `${year}Q${quarter} (${batchRows.length} 檔)`,
      committedRows,
    });
  }

  return { fetchedQuarters, skippedQuarters, committedRows };
}
