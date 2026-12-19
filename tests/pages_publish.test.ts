import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { publishStrictPagesBundle } from '../scripts/publish-strict-pages-data.js';

function makeEvalResult(stockId: string, mode: 'PE' | 'PB' = 'PE', rr = 2.4): Record<string, unknown> {
  return {
    status: '完成',
    stock_id: stockId,
    company_name: `公司${stockId}`,
    industry: mode === 'PB' ? '金融保險業' : '半導體業',
    valuation_mode: mode,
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

test('publishStrictPagesBundle atomically writes manifest, companies, scan_pe, scan_all, and per-stock valuations', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'twstock-publish-'));
  const outDir = path.join(tmpRoot, 'published');
  try {
    const targets = [
      { stock_id: '2330', company_name: '台積電', short_name: '台積電', industry_name: '半導體業', industry_code: '24', shares_outstanding: 100 },
      { stock_id: '2881', company_name: '富邦金', short_name: '富邦金', industry_name: '金融保險業', industry_code: '17', shares_outstanding: 100 },
    ];
    const outcome = await publishStrictPagesBundle({
      outDir,
      skipSync: true,
      getCompanies: () => targets.map((t) => ({ ...t, valuation_mode: t.stock_id === '2881' ? 'PB' : 'PE' })),
      deps: {
        getTargets: () => targets,
        getBenchmarkDate: () => '20261218',
        getPrevBenchmarkDate: () => null,
        setLastBenchmarkDate: () => {},
        isStockComplete: () => true,
        evaluateStock: ({ stock_id }) => makeEvalResult(stock_id, stock_id === '2881' ? 'PB' : 'PE', 2.6),
        readCache: () => null,
        writeCache: () => {},
        nowMs: () => Date.parse('2026-12-18T10:00:00Z'),
        sleepMs: async () => {},
      },
    });

    assert.equal(outcome.published, true);
    assert.equal(outcome.aborted, false);
    assert.ok(outcome.manifest);
    assert.equal(outcome.manifest.schema_version, 2);
    assert.equal(outcome.manifest.source, 'strict_full_market_publish');
    assert.equal(outcome.manifest.benchmark_date_iso, '2026-12-18');
    assert.equal(outcome.manifest.pe_count, 1);
    assert.equal(outcome.manifest.pb_count, 1);
    assert.equal(outcome.manifest.valuations_count, 2);

    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.total_scanned, 2);

    const scanPe = JSON.parse(fs.readFileSync(path.join(outDir, 'scan_pe.json'), 'utf8'));
    assert.equal(scanPe.length, 1);
    assert.equal(scanPe[0].stock_id, '2330');

    const scanAll = JSON.parse(fs.readFileSync(path.join(outDir, 'scan_all.json'), 'utf8'));
    assert.equal(scanAll.length, 2);

    const val2330 = JSON.parse(fs.readFileSync(path.join(outDir, 'valuations', '2330.json'), 'utf8'));
    assert.equal(val2330.stock_id, '2330');
    assert.equal(val2330.best_risk_reward, 2.6);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('publishStrictPagesBundle aborts and preserves previous published bundle when missing ratio exceeds threshold', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'twstock-publish-abort-'));
  const outDir = path.join(tmpRoot, 'published');
  try {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify({ sentinel: 'keep-prev' }), 'utf8');

    const targets = Array.from({ length: 10 }, (_, i) => ({
      stock_id: String(1000 + i),
      company_name: `測試${i}`,
      short_name: `測試${i}`,
      industry_name: '半導體業',
      industry_code: '24',
      shares_outstanding: 100,
    }));

    const outcome = await publishStrictPagesBundle({
      outDir,
      skipSync: true,
      getCompanies: () => targets,
      deps: {
        getTargets: () => targets,
        getBenchmarkDate: () => '20261218',
        getPrevBenchmarkDate: () => null,
        setLastBenchmarkDate: () => {},
        isStockComplete: () => true,
        evaluateStock: ({ stock_id }) => {
          if (stock_id === '1000') throw new Error('missing data');
          return makeEvalResult(stock_id, 'PE', 2.0);
        },
        readCache: () => null,
        writeCache: () => {},
        nowMs: () => Date.parse('2026-12-18T10:00:00Z'),
        sleepMs: async () => {},
        abortMissingCount: 50,
        abortMissingRatio: 0.05,
        backfillConcurrency: 1,
      },
    });

    assert.equal(outcome.published, false);
    assert.equal(outcome.aborted, true);
    assert.equal(outcome.error_code, 'MISSING_THRESHOLD_EXCEEDED');

    // Previous published bundle MUST remain untouched
    const existing = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    assert.equal(existing.sentinel, 'keep-prev');

    // No leftover staging directories
    const entries = fs.readdirSync(tmpRoot);
    assert.deepEqual(entries, ['published']);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
