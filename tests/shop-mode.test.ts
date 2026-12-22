import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DataService } from '../src/db/data-service';
import { MIGRATIONS, openDatabase, schemaVersion } from '../src/db/open';
import { endTesting, KEEP_OLD_TESTS, startTesting, testingPaths } from '../src/main/shop-mode';
import { tempDir } from './helpers';

let dir: string;
let cleanup: () => void;
let live: string;
beforeEach(() => {
  ({ dir, cleanup } = tempDir());
  live = join(dir, 'shop-billing.db');
});
afterEach(() => cleanup());

const addParty = (path: string, name: string) => {
  const db = openDatabase(path);
  new DataService(db).insert('parties', { name });
  db.close();
};
const parties = (path: string) => {
  const db = openDatabase(path);
  const names = (db.prepare('SELECT name FROM parties ORDER BY name').all() as { name: string }[]).map((r) => r.name);
  db.close();
  return names;
};
const hash = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');

describe('testing mode: a copy of the shop data to practise on', () => {
  it('starts on a copy; what is entered there never reaches the shop data', () => {
    addParty(live, 'Real');
    const before = hash(live);
    const t = startTesting(live);
    expect(t).toEqual({ path: join(dir, 'testing', 'shop-billing.db'), fresh: true });
    const copy = openDatabase(t.path);
    expect(schemaVersion(copy)).toBe(MIGRATIONS.length);
    copy.close();
    addParty(t.path, 'Practice');
    expect(parties(t.path)).toEqual(['Practice', 'Real']);
    expect(hash(live)).toBe(before);
  });

  it('closed and opened while testing: the same copy goes on, even when the shop data changed', () => {
    addParty(live, 'Real');
    addParty(startTesting(live).path, 'Practice');
    addParty(live, 'Later');
    expect(startTesting(live)).toMatchObject({ fresh: false });
    expect(parties(testingPaths(live).db)).toEqual(['Practice', 'Real']);
  });

  it('testing over: the copy is put aside, the shop data is as it was; testing again starts from the shop data', () => {
    addParty(live, 'Real');
    addParty(startTesting(live).path, 'Practice');
    const kept = endTesting(live)!;
    expect(parties(kept)).toEqual(['Practice', 'Real']);
    expect(existsSync(testingPaths(live).db)).toBe(false);
    expect(parties(live)).toEqual(['Real']);
    expect(endTesting(live)).toBeNull(); // nothing more to put aside
    addParty(live, 'New');
    expect(startTesting(live).fresh).toBe(true);
    expect(parties(testingPaths(live).db)).toEqual(['New', 'Real']);
  });

  it('includes changes still in the write-ahead log (the app was cut off by a power cut)', () => {
    const db = openDatabase(live);
    new DataService(db).insert('parties', { name: 'Only in the log' });
    expect(existsSync(`${live}-wal`)).toBe(true); // not closed
    const { path } = startTesting(live);
    db.close();
    expect(parties(path)).toEqual(['Only in the log']);
  });

  it('a copy cut short is never used; a copy that cannot be made throws and leaves no testing data', () => {
    addParty(live, 'Real');
    const p = testingPaths(live);
    mkdirSync(p.dir, { recursive: true });
    writeFileSync(`${p.db}.new`, 'half a copy');
    expect(parties(startTesting(live).path)).toEqual(['Real']);
    endTesting(live);
    writeFileSync(live, 'this is not a database at all, but it is there');
    expect(() => startTesting(live)).toThrow();
    expect(existsSync(p.db)).toBe(false);
  });

  it('a new shop without data tests on an empty database; the last few testing copies are kept', () => {
    expect(startTesting(live)).toMatchObject({ fresh: true });
    for (let i = 0; i < KEEP_OLD_TESTS + 2; i++) {
      addParty(startTesting(live).path, `Practice ${i}`);
      endTesting(live, new Date(Date.UTC(2026, 11, 22, 10, i)));
    }
    const p = testingPaths(live);
    const olds = readdirSync(p.old).filter((f) => f.endsWith('.db')).sort();
    expect(olds).toHaveLength(KEEP_OLD_TESTS);
    expect(parties(join(p.old, olds.at(-1)!))).toEqual([`Practice ${KEEP_OLD_TESTS + 1}`]);
    expect(existsSync(live)).toBe(false); // the shop's own data was never made
  });
});

describe('testing mode in the main process', () => {
  // The main process needs Electron, so its rules are checked in its text here and in the real app
  // by scripts/testing-mode-check.mjs.
  const main = readFileSync('src/main/index.ts', 'utf8');
  it('starts no Google Drive sync and makes no second backup while testing', () => {
    const open = main.slice(main.indexOf('function openShop()'), main.indexOf('async function recheckLicense'));
    expect(open.indexOf('if (isTesting()) return;')).toBeGreaterThan(0);
    expect(open.indexOf('if (isTesting()) return;')).toBeLessThan(open.indexOf('new BackupService('));
    expect(main).toContain('if (!db || !unlocked() || isTesting()) return;');
  });
});
