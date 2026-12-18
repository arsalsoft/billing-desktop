// Second backup, besides Google Drive: every day a copy of the database in a folder the owner
// picks (another disk or a USB stick), made with SQLite's online backup (safe while the app is
// open), the last 30 days kept. Restore checks the copy, keeps a safety copy of the current
// data, then puts the copy in its place.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Db } from '../db/open';
import { MIGRATIONS } from '../db/open';

export const KEEP_DAYS = 30;
const NAME = /^shop-backup-(\d{4}-\d{2}-\d{2})\.db$/;

export const backupFileName = (day: string) => `shop-backup-${day}.db`;

export interface LocalBackupConfig {
  folder: string | null;
  lastAt: string | null;
  lastFile: string | null;
  lastError: string | null;
}

export function readConfig(file: string): LocalBackupConfig {
  try {
    return { folder: null, lastAt: null, lastFile: null, lastError: null, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch {
    return { folder: null, lastAt: null, lastFile: null, lastError: null };
  }
}

export function writeConfig(file: string, c: LocalBackupConfig): void {
  writeFileSync(file, JSON.stringify(c, null, 1));
}

export interface BackupFile {
  name: string;
  day: string;
  sizeBytes: number;
}

/** Backups in the folder, newest first (other files are left alone). */
export function listBackups(folder: string | null): BackupFile[] {
  if (!folder || !existsSync(folder)) return [];
  return readdirSync(folder)
    .map((name) => ({ name, m: NAME.exec(name) }))
    .filter((x) => x.m)
    .map((x) => ({ name: x.name, day: x.m![1], sizeBytes: statSync(join(folder, x.name)).size }))
    .sort((a, b) => (a.day < b.day ? 1 : -1));
}

/** Backups older than the last `keep` days (by the day in the name). */
export function backupsToRemove(names: string[], today: string, keep = KEEP_DAYS): string[] {
  const t = Date.parse(`${today}T00:00:00Z`);
  return names.filter((n) => {
    const m = NAME.exec(n);
    if (!m) return false;
    const age = Math.round((t - Date.parse(`${m[1]}T00:00:00Z`)) / 86400000);
    return age >= keep;
  });
}

/**
 * Today's copy (replacing an earlier one of the same day), then the old ones go.
 * Throws a message for the owner when the folder is not there (e.g. the USB stick is out).
 */
export async function makeLocalBackup(db: Db, folder: string, today: string): Promise<string> {
  if (!existsSync(folder)) throw new Error(`The backup folder is not there: ${folder} (is the USB drive plugged in?)`);
  const final = join(folder, backupFileName(today));
  const temp = `${final}.part`;
  rmSync(temp, { force: true });
  await db.backup(temp);
  renameSync(temp, final);
  for (const old of backupsToRemove(readdirSync(folder), today)) rmSync(join(folder, old), { force: true });
  return final;
}

/** A backup file this app can open: a shop database not newer than this app. Returns a problem or null. */
export function checkBackupFile(path: string): string | null {
  if (!existsSync(path)) return 'The backup file is not there.';
  let db: Database.Database | null = null;
  try {
    db = new Database(path, { readonly: true, fileMustExist: true });
    const version = db.pragma('user_version', { simple: true }) as number;
    if (version > MIGRATIONS.length) return 'This backup is from a newer version of the app.';
    const ok = db.pragma('quick_check', { simple: true });
    if (ok !== 'ok') return 'The backup file is damaged.';
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transactions'`).get()) return 'This is not a shop backup.';
    return null;
  } catch {
    return 'This is not a shop backup.';
  } finally {
    db?.close();
  }
}

/**
 * Puts a backup in place of the current database (which must be closed): the current one is kept
 * in the safety folder first. Returns where the current data was kept.
 */
export function restoreLocalBackup(currentPath: string, backupPath: string, safetyDir: string, now = new Date()): string {
  const problem = checkBackupFile(backupPath);
  if (problem) throw new Error(problem);
  mkdirSync(safetyDir, { recursive: true });
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const kept = join(safetyDir, `shop-before-restore-${stamp}.db`);
  if (existsSync(currentPath)) {
    copyFileSync(currentPath, kept);
    for (const ext of ['-wal', '-shm']) {
      if (existsSync(currentPath + ext)) {
        copyFileSync(currentPath + ext, kept + ext);
        rmSync(currentPath + ext, { force: true });
      }
    }
  }
  copyFileSync(backupPath, currentPath);
  return kept;
}
