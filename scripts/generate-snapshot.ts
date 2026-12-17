import fs from 'node:fs';
import path from 'node:path';
import {
  cleanJsonData,
  getCompanyList,
  getDividends,
  getMopsReports,
  isExcludedIndustry,
  resolveRootPath,
  store,
  SyncMode,
  syncTwseData,
} from '../src/store.js';
import { peValuation } from '../src/valuationEngine.js';
import { runFullMarketScan } from '../src/scanner.js';
import { ensureComprehensiveFinancialHistory } from '../src/financialHistoryFetcher.js';
import { getShareholdingData } from '../src/shareholding.js';

const FEATURED_PRIORITY_IDS = [
  '2330', // 台積電
  '2317', // 鴻海
  '2454', // 聯發科
  '2308', // 台達電
  '2382', // 廣達
  '2303', // 聯電
  '3711', // 日月光投控
  '3008', // 大立光
  '2412', // 中華電
  '2881', // 富邦金 (PB)
  '2882', // 國泰金 (PB)
  '2891', // 中信金 (PB)
  '2542', // 興富發 (PB)
  '2603', // 長榮
  '2002', // 中鋼
  '1216', // 統一
  '1301', // 台塑
  '1101', // 台泥
  '2357', // 華碩
  '3231', // 緯創
  '2912', // 統一超
  '2207', // 和泰車
  '2237', // 華孚
  '2302', // 麗正
];

const FEATURED_SHAREHOLDING_IDS = ['2330', '2317', '2454', '2302'];

function parseCliOptions() {
  const args = process.argv.slice(2);
  const shouldSync = args.includes('--sync') || process.env.SNAPSHOT_SYNC === '1';
  let syncMode: SyncMode = 'light';
  const modeArg = args.find((a) => a.startsWith('--mode='));
  const rawMode = (modeArg ? modeArg.split('=')[1] : process.env.SYNC_MODE || 'light').toLowerCase();
  if (rawMode === 'full') syncMode = 'full';
  return { shouldSync, syncMode };
}

function loadPreviousSnapshot(outPath: string): Record<string, any> | null {
  try {
    if (!fs.existsSync(outPath)) return null;
    return JSON.parse(fs.readFileSync(outPath, 'utf-8'));
  } catch {
    return null;
  }
}

async function main() {
  const { shouldSync, syncMode } = parseCliOptions();
  const outPath = resolveRootPath(path.join('public', 'snapshot.json'));
  const prevSnapshot = loadPreviousSnapshot(outPath);

  if (shouldSync) {
    console.log(`[Snapshot] Syncing live TWSE market data (mode=${syncMode})...`);
    try {
      const syncResult = await syncTwseData(syncMode);
      console.log('[Snapshot] TWSE sync result:', JSON.stringify(syncResult));
    } catch (err) {
      console.warn('[Snapshot] Live TWSE sync failed, continuing with available data:', (err as Error).message);
    }
  }

  const companies = getCompanyList(true).map((c) => {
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

  // Compute full market scan (including PB) for offline Tab 3 filtering/sorting/export
  const fullScan = await runFullMarketScan({
    rr_threshold: 0,
    include_pb: true,
    sort_by: 'best_risk_reward',
    sort_dir: 'desc',
    force: shouldSync,
  });

  const scanResults = (fullScan.results || []).map((r: any) => ({
    stock_id: r.stock_id,
    company_name: r.company_name,
    industry: r.industry,
    valuation_mode: r.valuation_mode,
    price_current: r.price_current,
    eps_this_year: r.eps_this_year,
    eps_next_year: r.eps_next_year,
    revenue_growth_rate: r.revenue_growth_rate,
    avg_net_margin: r.avg_net_margin,
    best_risk_reward: r.best_risk_reward,
    cash_div: r.cash_div,
    tier: r.classification?.tier ?? 0,
    classification: r.classification,
    price_range_conservative: r.price_range_conservative,
  }));

  // Pick featured stocks across industries (prioritized + top-ranked scan leaders)
  const targetIds = new Set<string>();
  for (const id of FEATURED_PRIORITY_IDS) {
    if (store.companies.has(id)) targetIds.add(id);
  }
  for (const row of scanResults) {
    if (targetIds.size >= 30) break;
    if (row.stock_id && !targetIds.has(row.stock_id)) {
      targetIds.add(row.stock_id);
    }
  }

  const valuations: Record<string, any> = {};
  const mopsReports: Record<string, any[]> = {};
  const shareholding: Record<string, any> = {};

  for (const sid of targetIds) {
    if (Object.keys(valuations).length >= 16) break;
    if (shouldSync) {
      try {
        await ensureComprehensiveFinancialHistory(sid);
      } catch (err) {
        console.warn(`[Snapshot] Comprehensive history sync skipped for ${sid}:`, (err as Error).message);
      }
    }
    const val = peValuation({ stock_id: sid });
    if (val && val.status === '完成') {
      valuations[sid] = cleanJsonData(val);
      const mops = getMopsReports(sid);
      if (mops && mops.length > 0) {
        mopsReports[sid] = cleanJsonData(mops.slice(0, 6));
      } else if (prevSnapshot?.mops_reports?.[sid]?.length) {
        mopsReports[sid] = prevSnapshot.mops_reports[sid];
      }
    }
  }

  if (shouldSync) {
    for (const sid of FEATURED_SHAREHOLDING_IDS) {
      try {
        await getShareholdingData(sid, false);
      } catch (err) {
        console.warn(`[Snapshot] Shareholding fetch skipped for ${sid}:`, (err as Error).message);
      }
    }
  }

  // Export any cached shareholding payloads from SQLite/memory
  for (const [sid, shRaw] of store.shareholding.entries()) {
    if (!shRaw || shRaw.is_error || !Array.isArray(shRaw.weekly_records) || shRaw.weekly_records.length === 0) {
      continue;
    }
    const comp = store.companies.get(sid);
    const indName = comp?.industry_name || '半導體業';
    const weeklyTrimmed = shRaw.weekly_records.slice(0, 60);
    const monthlyTrimmed = Array.isArray(shRaw.monthly_records) ? shRaw.monthly_records.slice(0, 24) : [];
    const recent50 = Array.isArray(shRaw.recent_50w_records)
      ? shRaw.recent_50w_records.slice(0, 50)
      : weeklyTrimmed.slice(0, 50);

    shareholding[sid] = cleanJsonData({
      ...shRaw,
      weekly_records: weeklyTrimmed,
      monthly_records: monthlyTrimmed,
      recent_50w_records: recent50,
      dividends: getDividends(sid).slice(0, 6),
      industry_name: indName,
      peer_companies: Array.from(store.companies.values())
        .filter((c) => c.industry_name === indName)
        .slice(0, 25)
        .map((c) => ({
          Code: c.stock_id,
          Name: c.short_name || c.company_name,
          Industry: c.industry_name,
        })),
      from_cache: true,
      is_error: false,
    });
  }

  // Preserve previous shareholding snapshot entries if live TDCC fetch was unavailable
  if (prevSnapshot?.shareholding && typeof prevSnapshot.shareholding === 'object') {
    for (const [sid, prevSh] of Object.entries(prevSnapshot.shareholding)) {
      if (!shareholding[sid] && prevSh && !(prevSh as any).is_error) {
        shareholding[sid] = prevSh;
      }
    }
  }

  const dbStatus = store.getDbStatus();
  const snapshot = {
    meta: {
      generated_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      last_quote_date: dbStatus.last_quote_date || null,
      last_sync_time: dbStatus.last_sync_time || null,
      companies_count: companies.length,
      featured_valuation_ids: Object.keys(valuations),
      shareholding_ids: Object.keys(shareholding),
      mops_ids: Object.keys(mopsReports),
    },
    companies,
    scan: {
      total_scanned: fullScan.total_scanned || scanResults.length,
      completed_at: fullScan.completed_at || new Date().toISOString().slice(0, 19).replace('T', ' '),
      results: scanResults,
    },
    valuations,
    shareholding,
    mops_reports: mopsReports,
  };

  fs.writeFileSync(outPath, JSON.stringify(cleanJsonData(snapshot)), 'utf-8');
  const sizeKb = Math.round(fs.statSync(outPath).size / 1024);
  console.log(
    `Generated ${outPath} (${sizeKb} KB) | companies=${companies.length}, scan=${scanResults.length}, valuations=${Object.keys(valuations).length}, shareholding=${Object.keys(shareholding).length}, mops=${Object.keys(mopsReports).length}`
  );
  store.db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
