import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type { DatabaseSync } from 'node:sqlite';

const gzipAsync = promisify(zlib.gzip);

export const SNAPSHOT_SCHEMA_VERSION = 1;
export const DEFAULT_MAX_SHARD_PAYLOAD_BYTES = 420 * 1024;

export const SNAPSHOT_TABLES = [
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
  'sync_metadata',
  'sync_checkpoints',
  'stock_data_flags',
] as const;

export type SnapshotTableName = (typeof SNAPSHOT_TABLES)[number];

const CORE_COUNT_TABLES: SnapshotTableName[] = [
  'companies',
  'daily_bwibbu',
  'monthly_revenues',
  'annual_prices',
  'mops_financial_reports',
];

export interface SnapshotShardMeta {
  file: string;
  table: SnapshotTableName;
  rows: number;
  bytes: number;
}

export interface SnapshotManifest {
  schema_version: number;
  seq: number;
  exported_at: string;
  total_rows: number;
  core_rows: number;
  table_counts: Record<string, number>;
  shards: SnapshotShardMeta[];
}

export interface SnapshotShardPayload {
  table: SnapshotTableName;
  encoding: 'gzip+base64+json';
  rows: number;
  payload: string;
}

export interface SnapshotExportResult {
  exported: boolean;
  seq: number;
  total_rows: number;
  core_rows: number;
  shard_count: number;
  total_bytes: number;
  snapshot_dir: string;
}

export interface SnapshotRestoreResult {
  restored: boolean;
  reason: string;
  seq: number;
  total_rows: number;
}

function quoteIdent(name: string): string {
  if (!/^[a-zA-Z0-9_]+$/.test(name)) {
    throw new Error(`Invalid SQLite identifier: ${name}`);
  }
  return `"${name}"`;
}

function readTableColumns(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

function readTableCount(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS c FROM ${quoteIdent(table)}`).get() as { c?: number } | undefined;
  return Number(row?.c ?? 0);
}

function readCoreRowsCount(db: DatabaseSync): number {
  let total = 0;
  for (const t of CORE_COUNT_TABLES) {
    total += readTableCount(db, t);
  }
  return total;
}

function readDbSnapshotSeq(db: DatabaseSync): number {
  const row = db
    .prepare(`SELECT value FROM sync_metadata WHERE key = 'text_snapshot_seq'`)
    .get() as { value?: string } | undefined;
  const n = Number(row?.value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function readSnapshotManifest(snapshotDir: string): SnapshotManifest | null {
  const manifestPath = path.join(snapshotDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as SnapshotManifest;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schema_version !== SNAPSHOT_SCHEMA_VERSION ||
      !Array.isArray(parsed.shards)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function encodeRowsChunk(
  table: SnapshotTableName,
  rows: Array<Record<string, unknown>>,
  maxPayloadBytes: number
): Array<{ rows: Array<Record<string, unknown>>; encoded: string }> {
  if (rows.length === 0) return [];
  const out: Array<{ rows: Array<Record<string, unknown>>; encoded: string }> = [];

  let cursor = 0;
  let batchSize = Math.min(rows.length, 3000);

  while (cursor < rows.length) {
    let take = Math.min(batchSize, rows.length - cursor);
    let encoded = '';

    while (take >= 1) {
      const slice = rows.slice(cursor, cursor + take);
      const gz = zlib.gzipSync(Buffer.from(JSON.stringify(slice), 'utf8'), { level: 6 });
      encoded = gz.toString('base64');
      if (encoded.length <= maxPayloadBytes || take === 1) {
        out.push({ rows: slice, encoded });
        cursor += take;
        if (take === batchSize && encoded.length < maxPayloadBytes * 0.5 && batchSize < 6000) {
          batchSize = Math.min(rows.length - cursor, Math.round(batchSize * 1.4));
        } else {
          batchSize = Math.max(50, take);
        }
        break;
      }
      take = Math.max(1, Math.floor(take * 0.6));
    }
  }

  return out;
}

/**
 * 將目前 SQLite 內全部資料表匯出為小型純文字 JSON 分片（<= 450 KB / 檔，gzip+base64 UTF-8 JSON），
 * 供專案快照／Git／容器重建時完整保留資料。
 */
export function exportDatabaseToTextSnapshot(
  db: DatabaseSync,
  snapshotDir: string,
  opts: { maxShardPayloadBytes?: number } = {}
): SnapshotExportResult {
  const maxPayloadBytes = Math.max(16 * 1024, opts.maxShardPayloadBytes ?? DEFAULT_MAX_SHARD_PAYLOAD_BYTES);
  fs.mkdirSync(snapshotDir, { recursive: true });

  const prevManifest = readSnapshotManifest(snapshotDir);
  const prevSeq = Math.max(Number(prevManifest?.seq ?? 0), readDbSnapshotSeq(db));
  const nextSeq = prevSeq + 1;
  const exportedAt = new Date().toISOString();

  db.prepare(
    `INSERT OR REPLACE INTO sync_metadata (key, value, updated_at) VALUES ('text_snapshot_seq', ?, ?)`
  ).run(String(nextSeq), exportedAt.slice(0, 19).replace('T', ' '));

  const shards: SnapshotShardMeta[] = [];
  const tableCounts: Record<string, number> = {};
  let totalRows = 0;
  let coreRows = 0;
  let totalBytes = 0;
  let shardIdx = 0;
  const writtenFiles = new Set<string>();

  for (const table of SNAPSHOT_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(table)}`).all() as Array<Record<string, unknown>>;
    tableCounts[table] = rows.length;
    totalRows += rows.length;
    if (CORE_COUNT_TABLES.includes(table)) {
      coreRows += rows.length;
    }

    const chunks = encodeRowsChunk(table, rows, maxPayloadBytes);
    for (const chunk of chunks) {
      shardIdx += 1;
      const fileName = `shard_${String(shardIdx).padStart(3, '0')}.json`;
      const body: SnapshotShardPayload = {
        table,
        encoding: 'gzip+base64+json',
        rows: chunk.rows.length,
        payload: chunk.encoded,
      };
      const jsonText = JSON.stringify(body);
      const targetPath = path.join(snapshotDir, fileName);
      const tmpPath = `${targetPath}.tmp`;
      fs.writeFileSync(tmpPath, jsonText, 'utf8');
      fs.renameSync(tmpPath, targetPath);

      const byteLen = Buffer.byteLength(jsonText, 'utf8');
      totalBytes += byteLen;
      writtenFiles.add(fileName);
      shards.push({
        file: fileName,
        table,
        rows: chunk.rows.length,
        bytes: byteLen,
      });
    }
  }

  const manifest: SnapshotManifest = {
    schema_version: SNAPSHOT_SCHEMA_VERSION,
    seq: nextSeq,
    exported_at: exportedAt,
    total_rows: totalRows,
    core_rows: coreRows,
    table_counts: tableCounts,
    shards,
  };
  const manifestPath = path.join(snapshotDir, 'manifest.json');
  const manifestTmp = `${manifestPath}.tmp`;
  const manifestText = JSON.stringify(manifest, null, 2);
  fs.writeFileSync(manifestTmp, manifestText, 'utf8');
  fs.renameSync(manifestTmp, manifestPath);
  totalBytes += Buffer.byteLength(manifestText, 'utf8');

  // Remove stale shard files from older exports
  try {
    for (const entry of fs.readdirSync(snapshotDir)) {
      if (entry.startsWith('shard_') && entry.endsWith('.json') && !writtenFiles.has(entry)) {
        fs.unlinkSync(path.join(snapshotDir, entry));
      }
      if (entry.endsWith('.tmp')) {
        fs.unlinkSync(path.join(snapshotDir, entry));
      }
    }
  } catch {
    // ignore cleanup failures
  }

  return {
    exported: true,
    seq: nextSeq,
    total_rows: totalRows,
    core_rows: coreRows,
    shard_count: shards.length,
    total_bytes: totalBytes,
    snapshot_dir: snapshotDir,
  };
}

/**
 * 非同步版純文字 JSON 分片匯出：gzip 與檔案寫入皆交由 libuv 背景執行緒池處理，
 * 避免在同步寫入期間阻塞 Express 主執行緒導致前端輪詢逾時或回傳非 JSON 錯誤頁。
 */
export async function exportDatabaseToTextSnapshotAsync(
  db: DatabaseSync,
  snapshotDir: string,
  opts: { maxShardPayloadBytes?: number } = {}
): Promise<SnapshotExportResult> {
  const maxPayloadBytes = Math.max(16 * 1024, opts.maxShardPayloadBytes ?? DEFAULT_MAX_SHARD_PAYLOAD_BYTES);
  await fs.promises.mkdir(snapshotDir, { recursive: true });

  const prevManifest = readSnapshotManifest(snapshotDir);
  const prevSeq = Math.max(Number(prevManifest?.seq ?? 0), readDbSnapshotSeq(db));
  const nextSeq = prevSeq + 1;
  const exportedAt = new Date().toISOString();

  db.prepare(
    `INSERT OR REPLACE INTO sync_metadata (key, value, updated_at) VALUES ('text_snapshot_seq', ?, ?)`
  ).run(String(nextSeq), exportedAt.slice(0, 19).replace('T', ' '));

  const shards: SnapshotShardMeta[] = [];
  const tableCounts: Record<string, number> = {};
  let totalRows = 0;
  let coreRows = 0;
  let totalBytes = 0;
  let shardIdx = 0;
  const writtenFiles = new Set<string>();

  for (const table of SNAPSHOT_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(table)}`).all() as Array<Record<string, unknown>>;
    tableCounts[table] = rows.length;
    totalRows += rows.length;
    if (CORE_COUNT_TABLES.includes(table)) {
      coreRows += rows.length;
    }
    if (rows.length === 0) continue;

    let cursor = 0;
    let batchSize = Math.min(rows.length, 3000);
    while (cursor < rows.length) {
      let take = Math.min(batchSize, rows.length - cursor);
      let encoded = '';
      let sliceRowsCount = take;

      while (take >= 1) {
        const slice = rows.slice(cursor, cursor + take);
        const gz = (await gzipAsync(Buffer.from(JSON.stringify(slice), 'utf8'), { level: 4 })) as Buffer;
        encoded = gz.toString('base64');
        if (encoded.length <= maxPayloadBytes || take === 1) {
          sliceRowsCount = slice.length;
          cursor += take;
          if (take === batchSize && encoded.length < maxPayloadBytes * 0.5 && batchSize < 6000) {
            batchSize = Math.min(rows.length - cursor, Math.round(batchSize * 1.4));
          } else {
            batchSize = Math.max(50, take);
          }
          break;
        }
        take = Math.max(1, Math.floor(take * 0.6));
      }

      shardIdx += 1;
      const fileName = `shard_${String(shardIdx).padStart(3, '0')}.json`;
      const body: SnapshotShardPayload = {
        table,
        encoding: 'gzip+base64+json',
        rows: sliceRowsCount,
        payload: encoded,
      };
      const jsonText = JSON.stringify(body);
      const targetPath = path.join(snapshotDir, fileName);
      const tmpPath = `${targetPath}.tmp`;
      await fs.promises.writeFile(tmpPath, jsonText, 'utf8');
      await fs.promises.rename(tmpPath, targetPath);

      const byteLen = Buffer.byteLength(jsonText, 'utf8');
      totalBytes += byteLen;
      writtenFiles.add(fileName);
      shards.push({
        file: fileName,
        table,
        rows: sliceRowsCount,
        bytes: byteLen,
      });
    }
  }

  const manifest: SnapshotManifest = {
    schema_version: SNAPSHOT_SCHEMA_VERSION,
    seq: nextSeq,
    exported_at: exportedAt,
    total_rows: totalRows,
    core_rows: coreRows,
    table_counts: tableCounts,
    shards,
  };
  const manifestPath = path.join(snapshotDir, 'manifest.json');
  const manifestTmp = `${manifestPath}.tmp`;
  const manifestText = JSON.stringify(manifest, null, 2);
  await fs.promises.writeFile(manifestTmp, manifestText, 'utf8');
  await fs.promises.rename(manifestTmp, manifestPath);
  totalBytes += Buffer.byteLength(manifestText, 'utf8');

  try {
    const entries = await fs.promises.readdir(snapshotDir);
    for (const entry of entries) {
      if (entry.startsWith('shard_') && entry.endsWith('.json') && !writtenFiles.has(entry)) {
        await fs.promises.unlink(path.join(snapshotDir, entry));
      }
      if (entry.endsWith('.tmp')) {
        await fs.promises.unlink(path.join(snapshotDir, entry));
      }
    }
  } catch {
    // ignore cleanup failures
  }

  return {
    exported: true,
    seq: nextSeq,
    total_rows: totalRows,
    core_rows: coreRows,
    shard_count: shards.length,
    total_bytes: totalBytes,
    snapshot_dir: snapshotDir,
  };
}

/**
 * 啟動時檢查 SQLite 是否為空、遺失或退回較舊快照；若是則從純文字 JSON 分片無損還原回 SQLite。
 */
export function restoreDatabaseFromTextSnapshotIfNeeded(
  db: DatabaseSync,
  snapshotDir: string
): SnapshotRestoreResult {
  const manifest = readSnapshotManifest(snapshotDir);
  if (!manifest || manifest.total_rows <= 0) {
    return { restored: false, reason: 'no_snapshot', seq: 0, total_rows: 0 };
  }

  const dbCoreRows = readCoreRowsCount(db);
  const dbSeq = readDbSnapshotSeq(db);
  const snapSeq = Number(manifest.seq || 0);
  const snapCoreRows = Number(manifest.core_rows || 0);

  const isDbEmpty = dbCoreRows === 0 && snapCoreRows > 0;
  const isDbBehindSeq = snapSeq > dbSeq && snapCoreRows >= dbCoreRows;
  const isDbLegacyStale = dbSeq === 0 && snapCoreRows > dbCoreRows;

  if (!isDbEmpty && !isDbBehindSeq && !isDbLegacyStale) {
    return { restored: false, reason: 'db_up_to_date', seq: dbSeq, total_rows: 0 };
  }

  // Decode and validate all shards before modifying SQLite
  const decodedByTable = new Map<SnapshotTableName, Array<Record<string, unknown>>>();
  for (const shardMeta of manifest.shards) {
    const shardPath = path.join(snapshotDir, shardMeta.file);
    if (!fs.existsSync(shardPath)) {
      return {
        restored: false,
        reason: `missing_shard:${shardMeta.file}`,
        seq: dbSeq,
        total_rows: 0,
      };
    }
    try {
      const shardRaw = JSON.parse(fs.readFileSync(shardPath, 'utf8')) as SnapshotShardPayload;
      if (shardRaw.encoding !== 'gzip+base64+json' || typeof shardRaw.payload !== 'string') {
        throw new Error(`Unsupported shard encoding in ${shardMeta.file}`);
      }
      const unzipped = zlib.gunzipSync(Buffer.from(shardRaw.payload, 'base64')).toString('utf8');
      const rows = JSON.parse(unzipped) as Array<Record<string, unknown>>;
      if (!Array.isArray(rows)) {
        throw new Error(`Invalid shard rows in ${shardMeta.file}`);
      }
      const existing = decodedByTable.get(shardMeta.table) ?? [];
      for (const r of rows) existing.push(r);
      decodedByTable.set(shardMeta.table, existing);
    } catch (err) {
      return {
        restored: false,
        reason: `corrupt_shard:${shardMeta.file}:${(err as Error).message}`,
        seq: dbSeq,
        total_rows: 0,
      };
    }
  }

  let restoredRows = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of SNAPSHOT_TABLES) {
      const rows = decodedByTable.get(table) ?? [];
      const tableCols = readTableColumns(db, table);
      if (tableCols.length === 0) continue;

      // Clear before restoring when DB was empty or restoring a newer snapshot sequence
      if (isDbEmpty || isDbBehindSeq || isDbLegacyStale) {
        db.exec(`DELETE FROM ${quoteIdent(table)}`);
      }
      if (rows.length === 0) continue;

      const colSet = new Set(tableCols);
      const rowCols = Object.keys(rows[0]).filter((c) => colSet.has(c));
      if (rowCols.length === 0) continue;

      const placeholders = rowCols.map(() => '?').join(', ');
      const colSql = rowCols.map(quoteIdent).join(', ');
      const stmt = db.prepare(
        `INSERT OR REPLACE INTO ${quoteIdent(table)} (${colSql}) VALUES (${placeholders})`
      );

      for (const row of rows) {
        const vals = rowCols.map((c) => {
          const v = row[c];
          return v === undefined ? null : (v as string | number | bigint | Uint8Array | null);
        });
        stmt.run(...vals);
        restoredRows += 1;
      }
    }

    db.prepare(
      `INSERT OR REPLACE INTO sync_metadata (key, value, updated_at) VALUES ('text_snapshot_seq', ?, ?)`
    ).run(String(snapSeq), new Date().toISOString().slice(0, 19).replace('T', ' '));

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }

  const reason = isDbEmpty ? 'db_empty' : isDbBehindSeq ? 'db_behind_seq' : 'db_legacy_stale';
  console.info(
    `[DB Snapshot] Restored ${restoredRows} rows (seq=${snapSeq}, reason=${reason}) from ${snapshotDir}`
  );
  return {
    restored: true,
    reason,
    seq: snapSeq,
    total_rows: restoredRows,
  };
}
