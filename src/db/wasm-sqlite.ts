// The phone's database driver: SQLite compiled to WebAssembly (sqlite.org's own build), wrapped
// so it looks like better-sqlite3. The schema, migrations, data service, flows and sync then run
// unchanged on the phone. Only what the shared code uses is here: prepare/run/get/all/iterate,
// exec, pragma, transaction, close.
import type { Database as WasmDb, PreparedStatement, Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { prepareDatabase, type Db, type OpenOptions } from './core';

type Value = string | number | bigint | Uint8Array | null;

/** What better-sqlite3 accepts as statement arguments: values, arrays of values, one object of named values. */
function flatten(args: unknown[]): { positional: unknown[]; named: Record<string, unknown> | null } {
  const positional: unknown[] = [];
  let named: Record<string, unknown> | null = null;
  for (const a of args) {
    if (Array.isArray(a)) positional.push(...a);
    else if (a !== null && typeof a === 'object' && !(a instanceof Uint8Array)) named = { ...(named ?? {}), ...(a as Record<string, unknown>) };
    else positional.push(a);
  }
  return { positional, named };
}

function toValue(v: unknown, where: string): Value {
  if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' || v instanceof Uint8Array) return v;
  // better-sqlite3 refuses these too; the same error keeps both platforms honest
  throw new TypeError(`SQLite can only bind numbers, strings, bigints, buffers, and null (${where})`);
}

class WasmStatement {
  readonly reader: boolean;

  constructor(
    private readonly owner: WasmDatabase,
    private readonly stmt: PreparedStatement,
    readonly source: string,
  ) {
    this.reader = stmt.columnCount > 0;
  }

  private bindAll(args: unknown[]): void {
    const s = this.stmt;
    s.reset(true);
    const { positional, named } = flatten(args);
    const count = s.parameterCount;
    const capi = this.owner.sqlite3.capi;
    let next = 0;
    for (let i = 1; i <= count; i++) {
      const name = capi.sqlite3_bind_parameter_name(s.pointer as never, i);
      if (name && name[0] !== '?') {
        const key = name.slice(1);
        if (!named || !(key in named)) throw new RangeError(`Missing named parameter "${key}"`);
        s.bind(i, toValue(named[key], key) as never);
      } else {
        if (next >= positional.length) throw new RangeError('Too few parameter values were provided');
        s.bind(i, toValue(positional[next++], `parameter ${i}`) as never);
      }
    }
    if (next < positional.length) throw new RangeError('Too many parameter values were provided');
  }

  run(...args: unknown[]): { changes: number; lastInsertRowid: number | bigint } {
    this.bindAll(args);
    try {
      while (this.stmt.step()) {
        /* a statement with rows run for its side effects (e.g. RETURNING): read them all */
      }
    } finally {
      this.stmt.reset();
    }
    const capi = this.owner.sqlite3.capi;
    const rowid = capi.sqlite3_last_insert_rowid(this.owner.db.pointer as never);
    return {
      changes: capi.sqlite3_changes(this.owner.db.pointer as never),
      lastInsertRowid: typeof rowid === 'bigint' && rowid <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(rowid) : rowid,
    };
  }

  get(...args: unknown[]): Record<string, unknown> | undefined {
    this.bindAll(args);
    try {
      return this.stmt.step() ? (this.stmt.get({}) as Record<string, unknown>) : undefined;
    } finally {
      this.stmt.reset();
    }
  }

  all(...args: unknown[]): Record<string, unknown>[] {
    this.bindAll(args);
    const rows: Record<string, unknown>[] = [];
    try {
      while (this.stmt.step()) rows.push(this.stmt.get({}) as Record<string, unknown>);
    } finally {
      this.stmt.reset();
    }
    return rows;
  }

  *iterate(...args: unknown[]): IterableIterator<Record<string, unknown>> {
    yield* this.all(...args);
  }

  finalize(): void {
    this.stmt.finalize();
  }
}

export class WasmDatabase {
  private depth = 0;
  private statements = new Set<WasmStatement>();
  open = true;

  constructor(
    readonly sqlite3: Sqlite3Static,
    readonly db: WasmDb,
    readonly name: string,
  ) {}

  get inTransaction(): boolean {
    return this.sqlite3.capi.sqlite3_get_autocommit(this.db.pointer as never) === 0;
  }

  prepare(sql: string): WasmStatement {
    const s = new WasmStatement(this, this.db.prepare(sql), sql);
    this.statements.add(s);
    return s;
  }

  exec(sql: string): this {
    this.db.exec(sql);
    return this;
  }

  pragma(source: string, opts: { simple?: boolean } = {}): unknown {
    const rows = this.db.exec({ sql: `PRAGMA ${source}`, rowMode: 'object', returnValue: 'resultRows' }) as Record<string, unknown>[];
    if (opts.simple) {
      const first = rows[0];
      return first ? Object.values(first)[0] : undefined;
    }
    return rows;
  }

  /** Like better-sqlite3: BEGIN for the outer call, SAVEPOINT inside; rolled back on any error. */
  transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    const run = (begin: string) => (...args: A): R => {
      const nested = this.depth > 0 || this.inTransaction;
      const sp = `wasm_tx_${this.depth}`;
      this.db.exec(nested ? `SAVEPOINT ${sp}` : begin);
      this.depth++;
      try {
        const out = fn(...args);
        this.depth--;
        this.db.exec(nested ? `RELEASE ${sp}` : 'COMMIT');
        return out;
      } catch (err) {
        this.depth--;
        if (nested) this.db.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
        else if (this.inTransaction) this.db.exec('ROLLBACK');
        throw err;
      }
    };
    return Object.assign(run('BEGIN'), {
      deferred: run('BEGIN DEFERRED'),
      immediate: run('BEGIN IMMEDIATE'),
      exclusive: run('BEGIN EXCLUSIVE'),
    });
  }

  close(): this {
    if (!this.open) return this;
    for (const s of this.statements) {
      try {
        s.finalize();
      } catch {
        /* already finalized */
      }
    }
    this.statements.clear();
    this.db.close();
    this.open = false;
    return this;
  }
}

/** The WASM database seen as the app's Db type. */
export const asDb = (w: WasmDatabase) => w as unknown as Db;

/** Sets up an opened WASM database and brings it up to date (rollback journal: the phone's storage has no WAL). */
export function prepareWasm(sqlite3: Sqlite3Static, raw: WasmDb, name: string, opts: OpenOptions = {}): Db {
  const db = asDb(new WasmDatabase(sqlite3, raw, name));
  try {
    return prepareDatabase(db, opts, 'DELETE');
  } catch (err) {
    db.close();
    throw err;
  }
}
