import { fetchWithRetry } from './httpClient.js';
import { getDividends, getPeRatio, store } from './store.js';

const TIER_LABELS = [
  '1~999股', '1~5張', '5~10張', '10~15張', '15~20張',
  '20~30張', '30~40張', '40~50張', '50~100張', '100~200張',
  '200~400張', '400~600張', '600~800張', '800~1000張', '1000張以上',
];

const TDCC_TTL_MS = 6 * 60 * 60 * 1000;
let tdccCache: {
  fetchedAtMs: number;
  byStock: Map<string, any>;
} = {
  fetchedAtMs: 0,
  byStock: new Map(),
};
let tdccInFlight: Promise<Map<string, any>> | null = null;

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function attachGroupedTiers(records: any[]): any[] {
  for (const r of records) {
    const tiers = r.tiers;
    if (Array.isArray(tiers) && tiers.length === 15) {
      r.grouped_tiers = {
        retail: round2(tiers.slice(0, 3).reduce((a: number, b: number) => a + b, 0)),
        mid: round2(tiers.slice(3, 11).reduce((a: number, b: number) => a + b, 0)),
        major: round2(tiers.slice(11, 14).reduce((a: number, b: number) => a + b, 0)),
        super_major: round2(Number(tiers[14] ?? 0)),
      };
    }
  }
  return records;
}

function aggregateMonthlyRecords(weeklyRecords: any[]): any[] {
  const monthlyMap = new Map<string, any>();
  for (const r of weeklyRecords) {
    const dateStr = String(r.date ?? '');
    if (dateStr.length === 8) {
      const monthKey = dateStr.slice(0, 6);
      if (!monthlyMap.has(monthKey)) {
        monthlyMap.set(monthKey, {
          ...r,
          month_str: `${dateStr.slice(0, 4)}/${dateStr.slice(4, 6)}`,
        });
      }
    }
  }
  const list = Array.from(monthlyMap.values());
  for (let i = 0; i < list.length; i++) {
    if (i + 1 < list.length) {
      list[i].delta_1m_m400 = round2((list[i].major_400_pct ?? 0) - (list[i + 1].major_400_pct ?? 0));
      list[i].delta_1m_retail = round2((list[i].retail_pct ?? 0) - (list[i + 1].retail_pct ?? 0));
    } else {
      list[i].delta_1m_m400 = 0.0;
      list[i].delta_1m_retail = 0.0;
    }
  }
  return list;
}

function calculatePriorPeriodComparison(weeklyRecords: any[]): Record<string, unknown> {
  if (!weeklyRecords.length) return {};
  const n = weeklyRecords.length;
  const cur = weeklyRecords[0];
  const idx1w = Math.min(1, n - 1);
  const idx1m = Math.min(4, n - 1);
  const idx1q = Math.min(12, n - 1);
  const idx1y = Math.min(52, n - 1);

  const calcDiff = (past: any, actualWeeks: number) => {
    const diffTiers = Array.from({ length: 15 }, (_, i) =>
      round2(Number(cur.tiers?.[i] ?? 0) - Number(past.tiers?.[i] ?? 0))
    );
    return {
      date: past.formatted_date || past.date || '',
      actual_weeks: actualWeeks,
      major_400_diff: round2((cur.major_400_pct ?? 0) - (past.major_400_pct ?? 0)),
      major_1000_diff: round2((cur.major_1000_pct ?? 0) - (past.major_1000_pct ?? 0)),
      retail_diff: round2((cur.retail_pct ?? 0) - (past.retail_pct ?? 0)),
      tier_diffs: diffTiers,
    };
  };

  return {
    current_date: cur.formatted_date || cur.date || '',
    total_weeks_available: n,
    vs_1w: calcDiff(weeklyRecords[idx1w], idx1w),
    vs_1m: calcDiff(weeklyRecords[idx1m], idx1m),
    vs_1q: calcDiff(weeklyRecords[idx1q], idx1q),
    vs_1y: calcDiff(weeklyRecords[idx1y], idx1y),
    current_tiers: cur.tiers ?? [],
    tier_labels: TIER_LABELS,
  };
}

function calculateLongtermAnalytics(weeklyRecords: any[], stockId: string): Record<string, unknown> {
  if (!weeklyRecords.length) return {};
  const n = weeklyRecords.length;
  const latest = weeklyRecords[0];
  const curM400 = Number(latest.major_400_pct ?? 0);
  const curM1000 = Number(latest.major_1000_pct ?? 0);
  const curRetail = Number(latest.retail_pct ?? 0);

  for (let i = 0; i < n; i++) {
    if (i + 1 < n) {
      weeklyRecords[i].delta_1w_m400 = round2((weeklyRecords[i].major_400_pct ?? 0) - (weeklyRecords[i + 1].major_400_pct ?? 0));
      weeklyRecords[i].delta_1w_retail = round2((weeklyRecords[i].retail_pct ?? 0) - (weeklyRecords[i + 1].retail_pct ?? 0));
    } else {
      weeklyRecords[i].delta_1w_m400 = 0.0;
      weeklyRecords[i].delta_1w_retail = 0.0;
    }
  }

  const d4w = round2(curM400 - (weeklyRecords[Math.min(4, n - 1)]?.major_400_pct ?? curM400));
  const d12w = round2(curM400 - (weeklyRecords[Math.min(12, n - 1)]?.major_400_pct ?? curM400));
  const d52w = round2(curM400 - (weeklyRecords[Math.min(52, n - 1)]?.major_400_pct ?? curM400));

  const dM1000_4w = round2(curM1000 - (weeklyRecords[Math.min(4, n - 1)]?.major_1000_pct ?? curM1000));
  const dM1000_12w = round2(curM1000 - (weeklyRecords[Math.min(12, n - 1)]?.major_1000_pct ?? curM1000));
  const dM1000_52w = round2(curM1000 - (weeklyRecords[Math.min(52, n - 1)]?.major_1000_pct ?? curM1000));
  const dRetail12w = round2(curRetail - (weeklyRecords[Math.min(12, n - 1)]?.retail_pct ?? curRetail));

  const records52 = weeklyRecords.slice(0, Math.min(52, n));
  const m400List = records52.map((r) => Number(r.major_400_pct ?? 0));
  const high52w = m400List.length ? round2(Math.max(...m400List)) : curM400;
  const low52w = m400List.length ? round2(Math.min(...m400List)) : curM400;

  let signalBadge = '🟡 籌碼箱型整理';
  let signalColor = 'amber';
  let signalDesc = `籌碼呈區間震盪（近12週變動 ${d12w}%，近52週區間 ${low52w}% ~ ${high52w}%），尚無顯著趨勢方向。`;

  if (n < 2) {
    signalBadge = '🔵 單週官方集保快照';
    signalColor = 'indigo';
    signalDesc = `已載入 TDCC 官方最新一週股權分散資料（大股東 ${curM400}%、散戶 ${curRetail}%）；累積更多週次後將自動顯示 4W/12W/52W 趨勢。`;
  } else if (d12w >= 1.5 && curM400 >= high52w - 0.5) {
    signalBadge = '🟢 主力強烈吸籌';
    signalColor = 'emerald';
    signalDesc = `近12週大股東持股顯著增加 +${d12w}% 且創近52週新高 (${high52w}%)，散戶持續退場，籌碼高度集中。`;
  } else if (curM400 >= 80.0 && Math.abs(d12w) <= 1.0) {
    signalBadge = '🔵 籌碼穩定控盤';
    signalColor = 'indigo';
    signalDesc = `大股東持股占比維持 ${curM400}% 超高水準，近12週波動僅 ${d12w}%，主力長期穩定鎖碼。`;
  } else if (d12w <= -1.5 || dRetail12w >= 1.5) {
    signalBadge = '🔴 主力調節出貨';
    signalColor = 'rose';
    signalDesc = `近12週大股東持股減少 ${d12w}% 且散戶持股增加 +${dRetail12w}%，留意主力籌碼鬆動與調節風險。`;
  }

  const bw = getPeRatio(stockId);
  return {
    delta_4w: d4w,
    delta_12w: d12w,
    delta_52w: d52w,
    delta_m1000_4w: dM1000_4w,
    delta_m1000_12w: dM1000_12w,
    delta_m1000_52w: dM1000_52w,
    delta_retail_12w: dRetail12w,
    high_52w: high52w,
    low_52w: low52w,
    signal_badge: signalBadge,
    signal_color: signalColor,
    signal_desc: signalDesc,
    current_close: bw?.close_price ?? null,
    total_weeks_available: n,
  };
}

async function fetchTdccOpenDataSnapshot(forceRefresh = false): Promise<Map<string, any>> {
  const now = Date.now();
  const isFresh = tdccCache.byStock.size > 0 && now - tdccCache.fetchedAtMs < TDCC_TTL_MS;
  if (isFresh && (!forceRefresh || now - tdccCache.fetchedAtMs < 60_000)) {
    return tdccCache.byStock;
  }
  if (tdccInFlight) return tdccInFlight;

  tdccInFlight = (async () => {
    try {
      const resp = await fetchWithRetry(
        'https://openapi.tdcc.com.tw/v1/opendata/1-5',
        {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
        },
        { timeoutMs: 18000, retries: 2, baseDelayMs: 500 }
      );
      if (!resp.ok) throw new Error(`TDCC HTTP ${resp.status}`);
      const rows = (await resp.json()) as any[];
      if (!Array.isArray(rows) || !rows.length) {
        return tdccCache.byStock;
      }

      const grouped = new Map<string, { date: string; tiers: number[]; totalHolders: number }>();
      for (const r of rows) {
        const sid = String(r['證券代號'] ?? '').trim();
        const level = parseInt(String(r['持股分級'] ?? ''), 10);
        if (!sid || !Number.isFinite(level)) continue;
        const rawDate = String(r['\uFEFF資料日期'] ?? r['資料日期'] ?? '').trim();
        const entry = grouped.get(sid) ?? {
          date: rawDate,
          tiers: Array(15).fill(0),
          totalHolders: 0,
        };
        if (rawDate && !entry.date) entry.date = rawDate;
        if (level >= 1 && level <= 15) {
          const pct = Number(r['占集保庫存數比例%'] ?? 0);
          entry.tiers[level - 1] = Number.isFinite(pct) ? round2(pct) : 0;
        } else if (level === 17) {
          const holders = Number(r['人數'] ?? 0);
          if (Number.isFinite(holders)) entry.totalHolders = holders;
        }
        grouped.set(sid, entry);
      }

      const map = new Map<string, any>();
      for (const [sid, g] of grouped.entries()) {
        const sumPct = g.tiers.reduce((a, b) => a + b, 0);
        if (sumPct < 50 || g.date.length !== 8) continue;
        map.set(sid, {
          date: g.date,
          formatted_date: `${g.date.slice(0, 4)}/${g.date.slice(4, 6)}/${g.date.slice(6, 8)}`,
          tiers: g.tiers,
          major_400_pct: round2(g.tiers.slice(11, 15).reduce((a, b) => a + b, 0)),
          major_1000_pct: round2(g.tiers[14] ?? 0),
          retail_pct: round2(g.tiers.slice(0, 3).reduce((a, b) => a + b, 0)),
          total_holders: g.totalHolders || undefined,
        });
      }

      tdccCache = { fetchedAtMs: Date.now(), byStock: map };
      return map;
    } catch (e) {
      console.warn('[TDCC] OpenData fetch failed:', (e as Error).message);
      return tdccCache.byStock;
    } finally {
      tdccInFlight = null;
    }
  })();

  return tdccInFlight;
}

async function tryFetchTwsthr(stockId: string): Promise<Record<string, unknown> | null> {
  const url = 'https://twsthr.info/StockHolders.aspx';
  try {
    const resGet = await fetchWithRetry(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) StockValuationBot/1.0',
          Accept: 'text/html',
        },
      },
      { timeoutMs: 7000, retries: 1, baseDelayMs: 400 }
    );
    if (!resGet.ok) return null;
    const htmlGet = await resGet.text();
    const vs = htmlGet.match(/id="__VIEWSTATE"[^>]*value="([^"]*)"/)?.[1];
    if (!vs) return null;
    const gen = htmlGet.match(/id="__VIEWSTATEGENERATOR"[^>]*value="([^"]*)"/)?.[1] ?? '';
    const ev = htmlGet.match(/id="__EVENTVALIDATION"[^>]*value="([^"]*)"/)?.[1] ?? '';

    const form = new URLSearchParams({
      __EVENTTARGET: 'btnQuery',
      __EVENTARGUMENT: '',
      __VIEWSTATE: vs,
      __VIEWSTATEGENERATOR: gen,
      __EVENTVALIDATION: ev,
      txtStock: stockId,
    });

    const resPost = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) StockValuationBot/1.0',
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: url,
        },
        body: form.toString(),
      },
      { timeoutMs: 7000, retries: 1, baseDelayMs: 400 }
    );
    if (!resPost.ok) return null;
    const htmlPost = await resPost.text();

    const cnameMatch = htmlPost.match(/id="txtCName"[^>]*value="([^"]*)"/);
    const companyName = cnameMatch ? cnameMatch[1].trim() : '';

    const cellTokens = Array.from(htmlPost.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi))
      .map((m) => m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '').trim())
      .filter(Boolean);

    const weeklyRecords: any[] = [];
    for (let i = 0; i < cellTokens.length; i++) {
      const cell = cellTokens[i];
      if (/^20\d{6}$/.test(cell) && i + 15 < cellTokens.length) {
        const rawPcts = cellTokens.slice(i + 1, i + 16).map((s) => Number(s.replace(/,/g, '')));
        const sumPct = rawPcts.reduce((a, b) => a + b, 0);
        if (rawPcts.every((p) => Number.isFinite(p) && p >= 0 && p <= 100) && sumPct >= 90 && sumPct <= 110) {
          const pcts = rawPcts.map((p) => round2(p));
          if (!weeklyRecords.some((r) => r.date === cell)) {
            weeklyRecords.push({
              date: cell,
              formatted_date: `${cell.slice(0, 4)}/${cell.slice(4, 6)}/${cell.slice(6)}`,
              tiers: pcts,
              major_400_pct: round2(pcts.slice(11, 15).reduce((a, b) => a + b, 0)),
              major_1000_pct: pcts[14],
              retail_pct: round2(pcts.slice(0, 3).reduce((a, b) => a + b, 0)),
            });
          }
          i += 15;
        }
      }
    }

    if (!weeklyRecords.length) return null;

    return {
      stock_id: stockId,
      company_name: companyName,
      weekly_records: weeklyRecords,
      source: 'twsthr.info (集保股權分散)',
    };
  } catch {
    return null;
  }
}

export async function getShareholdingData(stockId: string, forceRefresh = false): Promise<Record<string, unknown>> {
  const sid = stockId.trim();
  const comp = store.companies.get(sid);

  // Start from cached weekly history if present
  const cachedEntry = store.shareholding.get(sid) as Record<string, any> | undefined;
  let weeklyRecords: any[] = Array.isArray(cachedEntry?.weekly_records)
    ? cachedEntry!.weekly_records.map((r: any) => ({ ...r }))
    : [];
  let companyName = String(cachedEntry?.company_name || comp?.short_name || comp?.company_name || '');
  let hasLiveTdcc = false;
  let hasLiveTwsthr = false;

  // 1. Always try official TDCC OpenData (fast cached bulk map or live fetch)
  const tdccMap = await fetchTdccOpenDataSnapshot(forceRefresh);
  const tdccLatest = tdccMap.get(sid);
  if (tdccLatest) {
    hasLiveTdcc = true;
    const idx = weeklyRecords.findIndex((r) => r.date === tdccLatest.date);
    if (idx >= 0) weeklyRecords[idx] = { ...tdccLatest };
    else weeklyRecords.unshift({ ...tdccLatest });
  }

  // 2. If historical weeks are scarce or forceRefresh is requested, also try twsthr.info historical weeks
  if (forceRefresh || weeklyRecords.length <= 1) {
    const scraped = await tryFetchTwsthr(sid);
    if (scraped && Array.isArray(scraped.weekly_records) && scraped.weekly_records.length > 0) {
      hasLiveTwsthr = true;
      if (scraped.company_name) companyName = String(scraped.company_name);
      for (const rec of scraped.weekly_records as any[]) {
        if (!weeklyRecords.some((w) => w.date === rec.date)) {
          weeklyRecords.push({ ...rec });
        }
      }
    }
  }

  weeklyRecords.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  let result: Record<string, unknown>;
  if (weeklyRecords.length > 0) {
    attachGroupedTiers(weeklyRecords);
    const analytics = calculateLongtermAnalytics(weeklyRecords, sid);
    const monthlyRecords = aggregateMonthlyRecords(weeklyRecords);
    attachGroupedTiers(monthlyRecords);
    const recent50 = weeklyRecords.slice(0, 50);
    attachGroupedTiers(recent50);

    const sourceDesc =
      hasLiveTdcc && weeklyRecords.length > 1
        ? 'TDCC 官方集保 OpenData + 歷史週報'
        : hasLiveTdcc
        ? 'TDCC 官方集保戶股權分散表 OpenData'
        : String(cachedEntry?.source || 'twsthr.info 歷史快取');

    result = {
      stock_id: sid,
      company_name: companyName,
      tier_labels: TIER_LABELS,
      latest_date: weeklyRecords[0]?.formatted_date ?? '',
      latest_record: weeklyRecords[0] ?? null,
      weekly_records: weeklyRecords,
      monthly_records: monthlyRecords,
      recent_50w_records: recent50,
      prior_comparison: calculatePriorPeriodComparison(weeklyRecords),
      summary_info: {},
      longterm_analytics: analytics,
      source: sourceDesc,
      updated_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      from_cache: !hasLiveTdcc && !hasLiveTwsthr,
      is_error: false,
    };

    store.shareholding.set(sid, result);
    if (hasLiveTdcc || hasLiveTwsthr) {
      try {
        store.db.upsertShareholding(sid, result);
      } catch (err) {
        console.warn('[DB] Failed to persist shareholding:', (err as Error).message);
      }
    }
  } else {
    // Honest empty state instead of fabricating fake shareholding numbers
    result = {
      stock_id: sid,
      company_name: companyName,
      tier_labels: TIER_LABELS,
      latest_date: '',
      latest_record: null,
      weekly_records: [],
      monthly_records: [],
      recent_50w_records: [],
      prior_comparison: {},
      summary_info: {},
      longterm_analytics: {},
      source: '尚無集保股權分散資料 (TDCC 與歷史來源皆無此代號)',
      is_error: true,
      from_cache: false,
      updated_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    };
  }

  result.dividends = getDividends(sid);

  const indName = comp?.industry_name || '半導體業';
  result.industry_name = indName;
  result.peer_companies = Array.from(store.companies.values())
    .filter((c) => c.industry_name === indName)
    .slice(0, 25)
    .map((c) => ({
      Code: c.stock_id,
      Name: c.short_name || c.company_name,
      Industry: c.industry_name,
    }));

  return result;
}
