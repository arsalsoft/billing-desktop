// Testing mode (ArsalSoft's shop list, "mode": "testing"): the shop practises on a copy of its
// data. The copy is its own file, <data folder>/testing/shop-billing.db; while testing, the shop's
// own database stays closed and Google Drive and the daily backup are off (main/index.ts).
// - testing starts: a fresh copy of the shop's data as it is now;
// - the app closed and opened while testing: the same copy goes on;
// - back to live: the copy is put aside (the last few are kept) and the shop's own data opens
//   exactly as it was left.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';

/** Put-aside testing copies kept. */
export const KEEP_OLD_TESTS = 3;
const OLD = /^testing-\d{8}-\d{9}\.db$/;

export interface TestingPaths {
  dir: string;
  db: string;
  /** Safety copies of the testing data: never among the shop's own. */
  safety: string;
  old: string;
}

export function testingPaths(livePath: string): TestingPaths {
  const dir = join(dirname(livePath), 'testing');
  return { dir, db: join(dir, basename(livePath)), safety: join(dir, 'safety'), old: join(dir, 'old') };
}

const SIDE_FILES = ['-wal', '-shm'];

/**
 * The testing database, made from the shop's data if testing is only starting. The shop's own
 * database must be closed in this app; it is only read. Throws if the copy cannot be made: the
 * caller must then open nothing, never the shop's own data.
 */
export function startTesting(livePath: string): { path: string; fresh: boolean } {
  const p = testingPaths(livePath);
  mkdirSync(p.dir, { recursive: true });
  if (existsSync(p.db)) return { path: p.db, fresh: false };
  for (const ext of SIDE_FILES) rmSync(p.db + ext, { force: true });
  if (existsSync(livePath)) {
    // written under another name first: a copy cut short (power cut) is never taken for a whole one
    const part = `${p.db}.new`;
    const live = new Database(livePath, { fileMustExist: true });
    try {
      writeFileSync(part, live.serialize());
    } finally {
      live.close();
    }
    renameSync(part, p.db);
  }
  return { path: p.db, fresh: true };
}

/** Puts the testing data aside (testing is over). Returns where it went; null if there was none. */
export function endTesting(livePath: string, now = new Date()): string | null {
  const p = testingPaths(livePath);
  if (!existsSync(p.db)) return null;
  mkdirSync(p.old, { recursive: true });
  const kept = join(p.old, `testing-${now.toISOString().replace(/[-:.Z]/g, '').replace('T', '-')}.db`);
  renameSync(p.db, kept);
  for (const ext of SIDE_FILES) if (existsSync(p.db + ext)) renameSync(p.db + ext, kept + ext);
  const olds = readdirSync(p.old).filter((f) => OLD.test(f)).sort().reverse();
  for (const f of olds.slice(KEEP_OLD_TESTS)) for (const ext of ['', ...SIDE_FILES]) rmSync(join(p.old, f + ext), { force: true });
  return kept;
}
