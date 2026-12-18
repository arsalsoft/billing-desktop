import { randomUUID } from 'node:crypto';
import type { Statement } from 'better-sqlite3';
import type { Db } from './open';
import { ensureDevice } from './open';
import { SYNC_COLUMNS, isSyncedTable, type SyncedTable } from './tables';
import { nowIso } from './time';

export type Row = Record<string, unknown> & { id: string; version: number };
export type Values = Record<string, unknown>;
export type Operation = 'insert' | 'update' | 'delete';

export interface WriteOptions {
  /** Marks the outbox row as part of the first full upload (used by the importer). */
  initialLoad?: boolean;
}

export class DataServiceError extends Error {}

/**
 * The single place that writes business data.
 *
 * Every insert, update and soft delete:
 *   - fills the sync fields (id, created_at, updated_at, deleted_at, device_id, version)
 *   - writes one sync_outbox row with the full row as JSON
 *   - does both inside the same SQL transaction, so neither can happen without the other.
 *
 * Rows are never hard deleted.
 */
export class DataService {
  readonly deviceId: string;
  private readonly columnCache = new Map<string, Set<string>>();
  private readonly stmtCache = new Map<string, Statement<any[], unknown>>();

  constructor(private readonly db: Db) {
    this.deviceId = ensureDevice(db);
  }

  /** Runs fn in one SQL transaction. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  insert(table: SyncedTable, values: Values, opts: WriteOptions = {}): Row {
    const cols = this.columns(table);
    this.checkValues(table, values, cols, ['id']);
    const now = nowIso();
    const row: Values = {
      ...values,
      id: (values.id as string | undefined) ?? randomUUID(),
      created_at: now,
      updated_at: now,
      deleted_at: null,
      device_id: this.deviceId,
      version: 1,
    };
    const names = Object.keys(row);
    const sql = `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names
      .map((n) => '@' + n)
      .join(', ')}) RETURNING *`;
    return this.transaction(() => {
      const saved = this.stmt(sql).get(this.bind(row)) as Row;
      this.writeOutbox(table, saved, 'insert', opts);
      return saved;
    });
  }

  update(table: SyncedTable, id: string, patch: Values, opts: WriteOptions = {}): Row {
    const cols = this.columns(table);
    this.checkValues(table, patch, cols, []);
    const names = Object.keys(patch);
    return this.transaction(() => {
      const current = this.get(table, id);
      if (!current) throw new DataServiceError(`${table} ${id} not found`);
      if (current.deleted_at) throw new DataServiceError(`${table} ${id} is deleted`);
      const sets = [...names.map((n) => `${n} = @${n}`), 'updated_at = @updated_at', 'device_id = @device_id', 'version = version + 1'];
      const sql = `UPDATE ${table} SET ${sets.join(', ')} WHERE id = @id RETURNING *`;
      const saved = this.stmt(sql).get(
        this.bind({ ...patch, id, updated_at: nowIso(), device_id: this.deviceId }),
      ) as Row;
      this.writeOutbox(table, saved, 'update', opts);
      return saved;
    });
  }

  /** Marks a row deleted. The row stays in the table. */
  softDelete(table: SyncedTable, id: string, opts: WriteOptions = {}): Row {
    this.columns(table);
    return this.transaction(() => {
      const current = this.get(table, id);
      if (!current) throw new DataServiceError(`${table} ${id} not found`);
      if (current.deleted_at) return current;
      const now = nowIso();
      const saved = this.stmt(
        `UPDATE ${table} SET deleted_at = @now, updated_at = @now, device_id = @device_id, version = version + 1 WHERE id = @id RETURNING *`,
      ).get({ id, now, device_id: this.deviceId }) as Row;
      this.writeOutbox(table, saved, 'delete', opts);
      return saved;
    });
  }

  /** Brings back a soft-deleted row. Written to the outbox as an update. */
  restore(table: SyncedTable, id: string, opts: WriteOptions = {}): Row {
    this.columns(table);
    return this.transaction(() => {
      const current = this.get(table, id);
      if (!current) throw new DataServiceError(`${table} ${id} not found`);
      if (!current.deleted_at) return current;
      const saved = this.stmt(
        `UPDATE ${table} SET deleted_at = NULL, updated_at = @now, device_id = @device_id, version = version + 1 WHERE id = @id RETURNING *`,
      ).get({ id, now: nowIso(), device_id: this.deviceId }) as Row;
      this.writeOutbox(table, saved, 'update', opts);
      return saved;
    });
  }

  get(table: SyncedTable, id: string): Row | undefined {
    this.columns(table);
    return this.stmt(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Row | undefined;
  }

  list(table: SyncedTable, opts: { includeDeleted?: boolean } = {}): Row[] {
    this.columns(table);
    const where = opts.includeDeleted ? '' : ' WHERE deleted_at IS NULL';
    return this.stmt(`SELECT * FROM ${table}${where}`).all() as Row[];
  }

  // ------------------------------------------------------------------ helpers

  private writeOutbox(table: string, row: Row, operation: Operation, opts: WriteOptions): void {
    this.stmt(
      `INSERT INTO sync_outbox (table_name, row_id, operation, payload, is_initial_load, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(table, row.id, operation, JSON.stringify(row), opts.initialLoad ? 1 : 0, nowIso());
  }

  private columns(table: string): Set<string> {
    if (!isSyncedTable(table)) throw new DataServiceError(`not a synced table: ${table}`);
    let cols = this.columnCache.get(table);
    if (!cols) {
      const info = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      cols = new Set(info.map((c) => c.name));
      this.columnCache.set(table, cols);
    }
    return cols;
  }

  private checkValues(table: string, values: Values, cols: Set<string>, allowed: string[]): void {
    for (const key of Object.keys(values)) {
      if (!cols.has(key)) throw new DataServiceError(`${table} has no column ${key}`);
      if ((SYNC_COLUMNS as readonly string[]).includes(key) && !allowed.includes(key)) {
        throw new DataServiceError(`${table}.${key} is set by the data service`);
      }
    }
  }

  /** better-sqlite3 cannot bind booleans or undefined. */
  private bind(values: Values): Values {
    const out: Values = {};
    for (const [k, v] of Object.entries(values)) {
      out[k] = v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v;
    }
    return out;
  }

  private stmt(sql: string): Statement<any[], unknown> {
    let s = this.stmtCache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmtCache.set(sql, s);
    }
    return s;
  }
}
