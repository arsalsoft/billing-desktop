import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/open';
import { backupFileName, backupsToRemove, checkBackupFile, listBackups, makeLocalBackup, restoreLocalBackup } from '../src/main/local-backup';
import { tempDir } from './helpers';

let dir: string;
let cleanup: () => void;
beforeEach(() => ({ dir, cleanup } = tempDir()));
afterEach(() => cleanup());

describe('second backup (folder or USB)', () => {
  it('one copy a day (online backup, the app keeps working), the last 30 days kept, other files left alone', async () => {
    const db = openDatabase(join(dir, 'shop.db'));
    db.prepare(`INSERT INTO units (id, name, short_name, created_at, updated_at, device_id) VALUES ('u1', 'Kg', 'Kg', 'x', 'x', 'd')`).run();
    const folder = join(dir, 'usb');
    await expect(makeLocalBackup(db, folder, '2026-12-19')).rejects.toThrow(/USB drive/);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(folder);
    for (const day of ['2026-11-01', '2026-11-19', '2026-11-20', '2026-12-18']) writeFileSync(join(folder, backupFileName(day)), 'old');
    writeFileSync(join(folder, 'notes.txt'), 'mine');
    const file = await makeLocalBackup(db, folder, '2026-12-19');
    expect(file).toBe(join(folder, 'shop-backup-2026-12-19.db'));
    // 30 days kept: 19 Nov (30 days old) and older go
    expect(readdirSync(folder).sort()).toEqual(['notes.txt', 'shop-backup-2026-11-20.db', 'shop-backup-2026-12-18.db', 'shop-backup-2026-12-19.db']);
    expect(listBackups(folder).map((f) => f.day)).toEqual(['2026-12-19', '2026-12-18', '2026-11-20']);
    // the copy is a real, complete database; a second run the same day replaces it
    expect(checkBackupFile(file)).toBeNull();
    db.prepare(`UPDATE units SET name = 'Kilo' WHERE id = 'u1'`).run();
    await makeLocalBackup(db, folder, '2026-12-19');
    const copy = openDatabase(file);
    expect(copy.prepare(`SELECT name FROM units`).get()).toEqual({ name: 'Kilo' });
    copy.close();
    db.close();
    expect(backupsToRemove(['shop-backup-2026-12-01.db', 'x.db'], '2026-12-31')).toEqual(['shop-backup-2026-12-01.db']);
  });

  it('restore checks the copy, keeps the current data in the safety folder, and puts the copy in place', async () => {
    const current = join(dir, 'shop.db');
    const db = openDatabase(current);
    db.prepare(`INSERT INTO units (id, name, short_name, created_at, updated_at, device_id) VALUES ('u1', 'Then', 'T', 'x', 'x', 'd')`).run();
    const folder = join(dir, 'usb');
    (await import('node:fs')).mkdirSync(folder);
    const file = await makeLocalBackup(db, folder, '2026-12-18');
    db.prepare(`UPDATE units SET name = 'Now' WHERE id = 'u1'`).run();
    db.close();
    writeFileSync(join(folder, 'broken.db'), 'not a database');
    expect(() => restoreLocalBackup(current, join(folder, 'broken.db'), join(dir, 'safety'))).toThrow(/not a shop backup/);
    const kept = restoreLocalBackup(current, file, join(dir, 'safety'));
    expect(existsSync(kept)).toBe(true);
    const back = openDatabase(current);
    expect(back.prepare(`SELECT name FROM units`).get()).toEqual({ name: 'Then' });
    back.close();
    const safety = openDatabase(kept);
    expect(safety.prepare(`SELECT name FROM units`).get()).toEqual({ name: 'Now' });
    safety.close();
  });
});
