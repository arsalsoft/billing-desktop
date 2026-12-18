import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { migration001 } from './migrations/001_initial';
import { migration002 } from './migrations/002_daily';
import { migration003 } from './migrations/003_sync';
import { migration004 } from './migrations/004_records';
import { nowIso } from './time';

/** Ordered list of migrations. The database's user_version = number applied. */
const MIGRATIONS: string[] = [migration001, migration002, migration003, migration004];

export type Db = Database.Database;

export function migrate(db: Db): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}

/** Gives this install a device id the first time the database is opened. */
export function ensureDevice(db: Db): string {
  const row = db.prepare('SELECT device_id FROM device WHERE singleton = 1').get() as
    | { device_id: string }
    | undefined;
  if (row) return row.device_id;
  const deviceId = randomUUID();
  db.prepare('INSERT INTO device (singleton, device_id, created_at) VALUES (1, ?, ?)').run(
    deviceId,
    nowIso(),
  );
  return deviceId;
}

/** Opens (or creates) our own database, applies migrations and sets up the device id. */
export function openDatabase(path: string): Db {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  ensureDevice(db);
  return db;
}
