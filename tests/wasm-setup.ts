// Runs the shared data tests on the phone's driver (SQLite WebAssembly) instead of better-sqlite3.
// In Node the WebAssembly build has no file system, so each database lives in memory and is
// loaded from / written back to its file on open and close (enough for tests that reopen a file).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { prepareWasm } from '../src/db/wasm-sqlite';
import type { Db, OpenOptions } from '../src/db/core';

const sqlite3 = await sqlite3InitModule();
const { capi, wasm } = sqlite3;

function open(path: string, opts: OpenOptions): Db {
  const raw = new sqlite3.oo1.DB(':memory:', 'c');
  if (path !== ':memory:' && existsSync(path) && readFileSync(path).length > 0) {
    const bytes = new Uint8Array(readFileSync(path));
    // a desktop file in WAL mode: mark it as a plain journal file (bytes 18-19), as SQLite's docs
    // say for loading into memory (the phone's own files never use WAL)
    if (bytes[18] === 2 && bytes[19] === 2) bytes[18] = bytes[19] = 1;
    const p = wasm.allocFromTypedArray(bytes);
    const rc = capi.sqlite3_deserialize(raw.pointer as never, 'main', p, bytes.length, bytes.length,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE);
    if (rc) throw new Error(`Could not load ${path} (${rc})`);
  }
  const db = prepareWasm(sqlite3, raw, path, opts);
  if (path !== ':memory:') {
    const close = db.close.bind(db);
    (db as { close: () => Db }).close = () => {
      if ((db as unknown as { open: boolean }).open) writeFileSync(path, capi.sqlite3_js_db_export(raw.pointer as never));
      return close();
    };
  }
  return db;
}

(globalThis as { __openDatabaseWith?: typeof open }).__openDatabaseWith = open;
