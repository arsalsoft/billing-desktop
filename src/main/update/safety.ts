// Safety copies of the shop database before an update installs and before migrations:
// <app data>/safety/shop-<version>-<date>.db, the last 5 kept.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../../db/open';

export const KEEP_SAFETY_COPIES = 5;
const PATTERN = /^shop-.+\.db$/;

const pad = (n: number) => String(n).padStart(2, '0');

/** shop-0.1.0-2026-12-18.db, or with the time added if that name is taken. */
export function safetyCopyPath(dir: string, version: string, now = new Date()): string {
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const safeVersion = version.replace(/[^0-9A-Za-z.-]/g, '');
  let p = join(dir, `shop-${safeVersion}-${day}.db`);
  if (existsSync(p)) p = join(dir, `shop-${safeVersion}-${day}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.db`);
  for (let i = 2; existsSync(p); i++) p = join(dir, `shop-${safeVersion}-${day}-${i}.db`);
  return p;
}

/** Keeps the newest `keep` safety copies; removes older ones. Only touches shop-*.db files there. */
export function rotateSafetyCopies(dir: string, keep = KEEP_SAFETY_COPIES): string[] {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => PATTERN.test(f))
    .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t || (a.f < b.f ? 1 : -1));
  const removed = files.slice(keep).map((x) => x.f);
  for (const f of removed) rmSync(join(dir, f), { force: true });
  return removed;
}

/** A consistent copy of an open database (SQLite backup), then rotation. */
export async function safetyCopyOpen(db: Db, dir: string, version: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const dest = safetyCopyPath(dir, version);
  await db.backup(dest);
  rotateSafetyCopies(dir);
  return dest;
}

/** A copy of a database that is open but not yet in use (before migrations): checkpoint, then copy. */
export function safetyCopyBeforeMigrate(db: Db, dbPath: string, dir: string, version: string): string {
  mkdirSync(dir, { recursive: true });
  db.pragma('wal_checkpoint(TRUNCATE)');
  const dest = safetyCopyPath(dir, version);
  copyFileSync(dbPath, dest);
  rotateSafetyCopies(dir);
  return dest;
}
