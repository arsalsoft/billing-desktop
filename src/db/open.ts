import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { migration001 } from './migrations/001_initial';
import { migration002 } from './migrations/002_daily';
import { migration003 } from './migrations/003_sync';
import { migration004 } from './migrations/004_records';
import { migration005 } from './migrations/005_documents_money';
import { migration006 } from './migrations/006_users_audit';
import { migration007 } from './migrations/007_day_closing';
import { migration008 } from './migrations/008_opening_cash';
import { nowIso } from './time';

/** Ordered list of migrations. The database's user_version = number applied. */
export const MIGRATIONS: string[] = [migration001, migration002, migration003, migration004, migration005, migration006, migration007, migration008];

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
  const deviceId = randomUUID();
  db.prepare('INSERT INTO device (singleton, device_id, created_at) VALUES (1, ?, ?)').run(
    deviceId,
    nowIso(),
  );
  return deviceId;
}

export interface OpenOptions {
  /** Called before migrating an existing database (e.g. to make a safety copy). */
  beforeMigrate?: (db: Db, fromVersion: number) => void;
  migrations?: string[];
}

/**
 * Opens (or creates) our own database, applies migrations and sets up the device id.
 * Throws MigrationError (and closes the database) if the data cannot be brought up to date.
 */
export function openDatabase(path: string, opts: OpenOptions = {}): Db {
  const db = new Database(path);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    const migrations = opts.migrations ?? MIGRATIONS;
    const from = schemaVersion(db);
    if (from > 0 && from < migrations.length) opts.beforeMigrate?.(db, from);
    migrate(db, migrations);
    ensureDevice(db);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}
