// The database schema and set-up, without a driver: the desktop opens it with better-sqlite3
// (src/db/open.ts), the phone with SQLite compiled to WebAssembly (src/db/wasm-sqlite.ts).
// Both get the same migrations, device id and data service.
import type Database from 'better-sqlite3';
import { migration001 } from './migrations/001_initial';
import { migration002 } from './migrations/002_daily';
import { migration003 } from './migrations/003_sync';
import { migration004 } from './migrations/004_records';
import { migration005 } from './migrations/005_documents_money';
import { migration006 } from './migrations/006_users_audit';
import { migration007 } from './migrations/007_day_closing';
import { migration008 } from './migrations/008_opening_cash';
import { migration009 } from './migrations/009_device_prefix';
import { migration010 } from './migrations/010_day_queue';
import { migration011 } from './migrations/011_item_price_history';
import { migration012 } from './migrations/012_item_batches';
import { nowIso } from './time';

/** Ordered list of migrations. The database's user_version = number applied. */
export const MIGRATIONS: string[] = [migration001, migration002, migration003, migration004, migration005, migration006, migration007, migration008, migration009, migration010, migration011, migration012];

/** The database as the app uses it (better-sqlite3's interface; the phone's driver has the same). */
export type Db = Database.Database;

/** A migration failed: nothing was changed (all pending migrations run in one transaction). */
export class MigrationError extends Error {
  constructor(
    message: string,
    readonly fromVersion: number,
    readonly toVersion: number,
  ) {
    super(message);
  }
}

export const schemaVersion = (db: Db) => db.pragma('user_version', { simple: true }) as number;

/**
 * Brings the schema up to date. All pending migrations run in ONE transaction: if any
 * fails, the database stays exactly as it was. A database from a newer app is refused.
 */
export function migrate(db: Db, migrations: string[] = MIGRATIONS): void {
  const current = schemaVersion(db);
  if (current > migrations.length) {
    throw new MigrationError(`This data is from a newer version of the app (schema ${current}).`, current, migrations.length);
  }
  if (current === migrations.length) return;
  try {
    db.transaction(() => {
      for (let i = current; i < migrations.length; i++) db.exec(migrations[i]);
      db.pragma(`user_version = ${migrations.length}`);
    })();
  } catch (err) {
    throw new MigrationError(`Updating the data from schema ${current} to ${migrations.length} failed: ${(err as Error).message}`, current, migrations.length);
  }
}

/** Gives this install a device id the first time the database is opened. */
export function ensureDevice(db: Db): string {
  const row = db.prepare('SELECT device_id FROM device WHERE singleton = 1').get() as
    | { device_id: string }
    | undefined;
  if (row) return row.device_id;
  const deviceId = crypto.randomUUID();
  db.prepare('INSERT INTO device (singleton, device_id, created_at) VALUES (1, ?, ?)').run(
    deviceId,
    nowIso(),
  );
  return deviceId;
}

/** This device's own bill number prefix (phones: "M1-", "M2-"…); null on the desktop. */
export function devicePrefix(db: Db): string | null {
  const r = db.prepare('SELECT bill_prefix FROM device WHERE singleton = 1').get() as { bill_prefix: string | null } | undefined;
  return r?.bill_prefix ?? null;
}

export function setDevicePrefix(db: Db, prefix: string): void {
  db.prepare('UPDATE device SET bill_prefix = ? WHERE singleton = 1').run(prefix);
}

export interface OpenOptions {
  /** Called before migrating an existing database (e.g. to make a safety copy). */
  beforeMigrate?: (db: Db, fromVersion: number) => void;
  migrations?: string[];
}

/** Sets up a database a driver has opened: pragmas, migrations, device id. */
export function prepareDatabase(db: Db, opts: OpenOptions = {}, journal: 'WAL' | 'DELETE' = 'WAL'): Db {
  db.pragma(`journal_mode = ${journal}`);
  db.pragma('foreign_keys = ON');
  const migrations = opts.migrations ?? MIGRATIONS;
  const from = schemaVersion(db);
  if (from > 0 && from < migrations.length) opts.beforeMigrate?.(db, from);
  migrate(db, migrations);
  ensureDevice(db);
  return db;
}
