import fs from 'node:fs';
import path from 'node:path';
import { MarketDatabase } from '../src/db.js';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getFileSize(filePath: string): number {
  try {
    return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

function main(): void {
  const dbName = process.argv[2]?.trim() || 'twstock.sqlite';
  const db = new MarketDatabase(dbName);
  const walPath = `${db.dbPath}-wal`;
  const shmPath = `${db.dbPath}-shm`;

  const beforeMain = getFileSize(db.dbPath);
  const beforeWal = getFileSize(walPath);

  const res = db.checkpointWal('TRUNCATE');
  const snapRes = db.exportTextSnapshotNow();
  const counts = db.getTableRowCounts();
  db.close();

  const afterMain = getFileSize(db.dbPath);
  const afterWal = getFileSize(walPath);
  const afterShm = getFileSize(shmPath);

  console.log(`[DB Checkpoint] file=${path.relative(process.cwd(), db.dbPath)}`);
  if (snapRes) {
    console.log(
      `[DB Snapshot] seq=${snapRes.seq} shards=${snapRes.shard_count} rows=${snapRes.total_rows} size=${formatBytes(snapRes.total_bytes)} dir=${path.relative(process.cwd(), snapRes.snapshot_dir)}`
    );
  }
  console.log(
    `[DB Checkpoint] ok=${res.ok} busy=${res.busy} log=${res.log} checkpointed=${res.checkpointed}`
  );
  console.log(
    `[DB Checkpoint] main: ${formatBytes(beforeMain)} -> ${formatBytes(afterMain)} | wal: ${formatBytes(beforeWal)} -> ${formatBytes(afterWal)} | shm: ${formatBytes(afterShm)}`
  );
  console.log('[DB Checkpoint] row counts:');
  for (const [table, count] of Object.entries(counts)) {
    console.log(`  - ${table}: ${count}`);
  }

  if (!res.ok) {
    console.error(`[DB Checkpoint] FAILED: ${res.error}`);
    process.exit(1);
  }
}

main();
