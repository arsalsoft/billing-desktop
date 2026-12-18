// Setup day: bring the old program's data in from the app itself (Settings > Data).
// The import goes into a NEW database and is checked; only a clean check switches the app
// to it, and never when this database already has sales made in the app.
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { importLegacy, type ImportSummary } from '../import/import-legacy';
import { verifyImport, type VerifyResult } from '../import/verify';
import type { Db } from './open';

/** Sales made in this app (not imported), deleted ones included. */
export function appMadeSales(db: Db): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM transactions WHERE txn_type = 'sale' AND legacy_id IS NULL`).get() as { n: number }).n;
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');

export interface PreparedImport {
  path: string;
  summary: ImportSummary;
  check: VerifyResult;
  /** True when the check found no differences and nothing was left unmapped. */
  clean: boolean;
}

/** Imports into a new file in workDir and checks it. The source is only read. */
export function prepareImport(sourcePath: string, workDir: string): PreparedImport {
  mkdirSync(workDir, { recursive: true });
  const path = join(workDir, `import-${stamp()}.db`);
  const summary = importLegacy(sourcePath, path);
  const check = verifyImport(sourcePath, path);
  return { path, summary, check, clean: check.differences.length === 0 && summary.unmapped.length === 0 };
}

/**
 * Puts the checked import in place of the current database (which must be closed).
 * The current database (and its -wal / -shm) is moved to the safety folder, not deleted.
 * Returns where the old database went.
 */
export function switchToImported(currentPath: string, importedPath: string, safetyDir: string): string | null {
  mkdirSync(safetyDir, { recursive: true });
  let kept: string | null = null;
  if (existsSync(currentPath)) {
    kept = join(safetyDir, `shop-before-import-${stamp()}.db`);
    renameSync(currentPath, kept);
    for (const ext of ['-wal', '-shm']) if (existsSync(currentPath + ext)) renameSync(currentPath + ext, kept + ext);
  }
  renameSync(importedPath, currentPath);
  for (const ext of ['-wal', '-shm']) if (existsSync(importedPath + ext)) renameSync(importedPath + ext, currentPath + ext);
  return kept;
}
