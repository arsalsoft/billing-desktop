// The desktop's database: better-sqlite3 (native). The schema and set-up are in ./core.
import Database from 'better-sqlite3';
import { prepareDatabase, type Db, type OpenOptions } from './core';

export { MIGRATIONS, MigrationError, schemaVersion, migrate, ensureDevice, devicePrefix, setDevicePrefix, prepareDatabase } from './core';
export type { Db, OpenOptions } from './core';

/** Opens a database for tests on the phone's driver instead (set up by tests/wasm-setup.ts). */
type Opener = (path: string, opts: OpenOptions) => Db;
const testOpener = (): Opener | undefined => (globalThis as { __openDatabaseWith?: Opener }).__openDatabaseWith;

/**
 * Opens (or creates) our own database, applies migrations and sets up the device id.
 * Throws MigrationError (and closes the database) if the data cannot be brought up to date.
 */
export function openDatabase(path: string, opts: OpenOptions = {}): Db {
  const other = testOpener();
  if (other) return other(path, opts);
  const db = new Database(path);
  try {
    return prepareDatabase(db, opts);
  } catch (err) {
    db.close();
    throw err;
  }
}
