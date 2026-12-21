import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  SCAN_MARKET,
  SCAN_SCHEMA_VERSION,
  executeStrictMarketScan,
  type ScanBatchDependencies,
  type ScanErrorCode,
} from '../src/scanner.js';
import { getCompanyList, store, syncTwseData } from '../src/store.js';
import { peValuation } from '../src/valuationEngine.js';

export interface PublishedManifestV2 {
  schema_version: number;
  market: string;
  benchmark_date: string;
  benchmark_date_iso: string;
  computed_at: string;
  data_version: number;
  companies_count: number;
  total_scanned: number;
  evaluated_count: number;
  skipped_count: number;
  missing_count: number;
  missing_ratio: number;
  pe_count: number;
  pb_count: number;
  valuations_count: number;
  source: 'strict_full_market_publish';
}

export interface PublishOptions {
  outDir: string;
  skipSync?: boolean;
  syncMode?: 'light' | 'full';
  deps?: ScanBatchDependencies;
  getCompanies?: () => Array<Record<string, unknown>>;
  syncFn?: (mode: 'light' | 'full') => Promise<unknown>;
  maxMissingCount?: number;
  maxMissingRatio?: number;
}

export interface PublishOutcome {
  published: boolean;
  aborted: boolean;
  error_code: ScanErrorCode | 'MISSING_THRESHOLD_EXCEEDED' | null;
  abort_reason: string | null;
  manifest: PublishedManifestV2 | null;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data), 'utf8');
}

function replaceDirAtomic(stagingDir: string, targetDir: string): void {
  const backupDir = `${targetDir}.bak-${Date.now()}`;
  const hadExisting = fs.existsSync(targetDir);
  if (hadExisting) {
    fs.renameSync(targetDir, backupDir);
  }
  try {
    fs.renameSync(stagingDir, targetDir);
  } catch (err) {
    if (hadExisting && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
      fs.renameSync(backupDir, targetDir);
    }
    throw err;
  }
  if (hadExisting && fs.existsSync(backupDir)) {
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
}

export async function publishStrictPagesBundle(opts: PublishOptions): Promise<PublishOutcome> {
  const outDir = path.resolve(opts.outDir);
  const stagingDir = `${outDir}.staging-${process.pid}-${Date.now()}`;
  const capturedValuations = new Map<string, Record<string, unknown>>();

  if (!opts.skipSync) {
    const mode = opts.syncMode === 'full' ? 'full' : 'light';
    const runSync = opts.syncFn ?? ((m: 'light' | 'full') => syncTwseData(m));
    await runSync(mode);
    store.db.checkpointWal();
  }

  const baseEval =
    opts.deps?.evaluateStock ??
    ((params: { stock_id: string; shares_outstanding: number | null; allow_pb_mode: boolean }) =>
      peValuation(params));

  const wrappedDeps: ScanBatchDependencies = {
    ...(opts.deps ?? {}),
    evaluateStock: (params) => {
      const res = baseEval(params);
      if (res && res.status === '完成') {
        capturedValuations.set(params.stock_id, res);
      }
      return res;
    },
  };

  const scanRes = await executeStrictMarketScan(
    {
      include_pb: true,
      rr_threshold: 0,
    },
    { ...wrappedDeps, updateGlobalState: false }
  );

  if (scanRes.aborted || !scanRes.benchmark_date) {
    return {
      published: false,
      aborted: true,
      error_code: scanRes.error_code ?? 'INTERNAL_ERROR',
      abort_reason: scanRes.abort_reason ?? '掃描中止，保留前一版發布資料',
      manifest: null,
    };
  }

  const maxMissingCount = opts.maxMissingCount ?? 50;
  const maxMissingRatio = opts.maxMissingRatio ?? 0.05;
  if (scanRes.missing_count > maxMissingCount || scanRes.missing_ratio > maxMissingRatio) {
    return {
      published: false,
      aborted: true,
      error_code: 'MISSING_THRESHOLD_EXCEEDED',
      abort_reason: `發布品質門檻未達標：缺漏 ${scanRes.missing_count}/${scanRes.total_scanned} 檔 (${(scanRes.missing_ratio * 100).toFixed(1)}%)`,
      manifest: null,
    };
  }

  const allRows = scanRes.results;
  const peRows = allRows.filter(
    (r) => String(r.valuation_mode ?? r['估值模式'] ?? 'PE').toUpperCase() !== 'PB'
  );
  const pbRows = allRows.filter(
    (r) => String(r.valuation_mode ?? r['估值模式'] ?? 'PE').toUpperCase() === 'PB'
  );
  const companies = opts.getCompanies
    ? opts.getCompanies()
    : (getCompanyList(true) as unknown as Array<Record<string, unknown>>);

  const benchmarkYmd = scanRes.benchmark_date.replace(/\D/g, '');
  const manifest: PublishedManifestV2 = {
    schema_version: SCAN_SCHEMA_VERSION,
    market: SCAN_MARKET,
    benchmark_date: benchmarkYmd,
    benchmark_date_iso: scanRes.benchmark_date,
    computed_at: scanRes.computed_at,
    data_version: scanRes.data_version,
    companies_count: companies.length,
    total_scanned: scanRes.total_scanned,
    evaluated_count: scanRes.evaluated_count,
    skipped_count: scanRes.skipped_count,
    missing_count: scanRes.missing_count,
    missing_ratio: scanRes.missing_ratio,
    pe_count: peRows.length,
    pb_count: pbRows.length,
    valuations_count: capturedValuations.size,
    source: 'strict_full_market_publish',
  };

  try {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(stagingDir, 'valuations'), { recursive: true });

    writeJsonAtomic(path.join(stagingDir, 'companies.json'), companies);
    writeJsonAtomic(path.join(stagingDir, 'scan_all.json'), allRows);
    writeJsonAtomic(path.join(stagingDir, 'scan_pe.json'), peRows);

    for (const [stockId, valuation] of capturedValuations.entries()) {
      if (!/^[A-Za-z0-9_-]{1,12}$/.test(stockId)) continue;
      writeJsonAtomic(path.join(stagingDir, 'valuations', `${stockId}.json`), valuation);
    }

    writeJsonAtomic(path.join(stagingDir, 'manifest.json'), manifest);
    replaceDirAtomic(stagingDir, outDir);

    return {
      published: true,
      aborted: false,
      error_code: null,
      abort_reason: null,
      manifest,
    };
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    return {
      published: false,
      aborted: true,
      error_code: 'INTERNAL_ERROR',
      abort_reason: `發布靜態資料失敗，已回滾：${(err as Error).message}`,
      manifest: null,
    };
  }
}

function parseArg(prefix: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

async function main(): Promise<void> {
  const outArg = parseArg('--out=') || 'public/published';
  const syncModeArg = (parseArg('--sync-mode=') || process.env.SYNC_MODE || 'light').toLowerCase();
  const skipSync = process.argv.includes('--skip-sync');
  const syncMode: 'light' | 'full' = syncModeArg === 'full' ? 'full' : 'light';

  console.log(
    `[PagesPublish] Starting strict full-market publish (out=${outArg}, syncMode=${syncMode}, skipSync=${skipSync})`
  );

  const outcome = await publishStrictPagesBundle({
    outDir: outArg,
    skipSync,
    syncMode,
  });

  store.db.checkpointWal();
  if (!outcome.published || !outcome.manifest) {
    console.error(
      `[PagesPublish] ABORTED [${outcome.error_code}]: ${outcome.abort_reason} (previous published bundle preserved)`
    );
    process.exit(1);
  }

  const m = outcome.manifest;
  console.log(
    `[PagesPublish] SUCCESS benchmark=${m.benchmark_date_iso} scanned=${m.total_scanned} evaluated=${m.evaluated_count} (PE=${m.pe_count}, PB=${m.pb_count}) skipped=${m.skipped_count} missing=${m.missing_count} valuations=${m.valuations_count} dataVersion=${store.dataVersion}`
  );
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((err) => {
    console.error('[PagesPublish] Fatal error:', err);
    process.exit(1);
  });
}
