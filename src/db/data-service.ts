import type { Statement } from 'better-sqlite3';
import type { Db } from './open';
import { ensureDevice } from './core';
import { DERIVED_COLUMNS, SYNC_COLUMNS, isSyncedTable, type SyncedTable } from './tables';
import { nowIso } from './time';
import { isoDate } from '../shared/format';
import { notePurchasePrice } from './price-history';

export type Row = Record<string, unknown> & { id: string; version: number };
export type Values = Record<string, unknown>;
export type Operation = 'insert' | 'update' | 'delete';

export interface WriteOptions {
  /** Marks the outbox row as part of the first full upload (used by the importer). */
  initialLoad?: boolean;
}

/** Who makes the changes, for the audit log. */
export interface Actor {
  id: string | null;
  name: string;
}

/** Tables whose changes are not written to the audit log. */
const NOT_AUDITED = new Set(['audit_log', 'number_series', 'item_price_history']);

/** A short name for a changed row: "sale 3614", "Test Customer", "sale.round_off_default". */
function rowSummary(table: string, row: Record<string, unknown>): string {
  if (table === 'transactions') return `${row.txn_type}${row.ref_number ? ` ${row.ref_number}` : ''} · ${row.txn_date}`;
  if (table === 'settings') return String(row.key ?? '');
  return String(row.name ?? row.ref_number ?? row.move_type ?? row.adjustment_type ?? '').slice(0, 120);
}

/** Values never copied into the audit log (a PIN hash is shown as "(changed)"). */
const SECRET = new Set(['pin_hash', 'pin_salt']);
const pick = (row: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => k !== 'pin_salt').map((k) => [k === 'pin_hash' ? 'pin' : k, SECRET.has(k) ? '(changed)' : (row[k] ?? null)]));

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
  /**
   * Who is making changes now (set by the app for each request). null: nobody is logged in
   * (no PINs set up), written as "Owner".
   */
  actor: Actor | null = null;
  /** The shop day a purchase price change holds from (item_price_history). Tests set it. */
  today: () => string = () => isoDate();
  private readonly columnCache = new Map<string, Set<string>>();
  private readonly stmtCache = new Map<string, Statement<any[], unknown>>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly db: Db) {
    this.deviceId = ensureDevice(db);
  }

  /** Called after every write that adds outbox rows (e.g. to start sending). Returns an unsubscribe. */
  onOutboxWrite(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Tells listeners once, right after the current work (and its transaction) is done. */
  private notify(): void {
    if (this.pendingNotify) return;
    this.pendingNotify = true;
    queueMicrotask(() => {
      this.pendingNotify = false;
      for (const fn of this.listeners) fn();
    });
  }
  private pendingNotify = false;

  /**
   * Updates values that are worked out from other rows (cached balance, stock, bill status).
   * They are the same on every device because every device works them out itself, so they
   * do not change version or updated_at and are never sent: only the listed columns allowed.
   */
  setDerived(table: SyncedTable, id: string, values: Values): void {
    const allowed = DERIVED_COLUMNS[table] ?? [];
    const names = Object.keys(values);
    for (const n of names) {
      if (!allowed.includes(n)) throw new DataServiceError(`${table}.${n} is not a derived column`);
    }
    if (names.length === 0) return;
    this.stmt(`UPDATE ${table} SET ${names.map((n) => `${n} = @${n}`).join(', ')} WHERE id = @id`).run(this.bind({ ...values, id }));
  }

  /**
   * Writes a row exactly as another device sent it (sync fields included), without an
   * outbox row. Unknown columns (from a newer app version) are left out; derived columns
   * are left as they are here (they are worked out locally).
   */
  applyRemote(table: SyncedTable, row: Values): 'inserted' | 'updated' {
    const cols = this.columns(table);
    const derived = DERIVED_COLUMNS[table] ?? [];
    const values: Values = {};
    for (const [k, v] of Object.entries(row)) if (cols.has(k) && !derived.includes(k)) values[k] = v;
    if (typeof values.id !== 'string') throw new DataServiceError(`${table}: remote row without id`);
    const exists = this.stmt(`SELECT 1 FROM ${table} WHERE id = ?`).get(values.id);
    const names = Object.keys(values);
    if (exists) {
      const sets = names.filter((n) => n !== 'id').map((n) => `${n} = @${n}`);
      this.stmt(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = @id`).run(this.bind(values));
      return 'updated';
    }
    this.stmt(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((n) => '@' + n).join(', ')})`).run(this.bind(values));
    return 'inserted';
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
      id: (values.id as string | undefined) ?? crypto.randomUUID(),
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
      if (table === 'settings') this.audit('settings', table, saved, null, saved, ['key', 'value'], opts);
      if (table === 'users') this.audit('settings', table, saved, null, saved, ['name', 'role', 'active'], opts);
      // every purchase price an item gets is kept with its date (profit of past days stays)
      if (table === 'items' && 'purchase_price_paise' in values) notePurchasePrice(this.db, this, saved, null, this.today(), opts);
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
      const changed = names.filter((n) => current[n] !== saved[n]);
      if (changed.length) this.audit(table === 'settings' || table === 'users' ? 'settings' : 'edit', table, saved, current, saved, changed, opts);
      if (table === 'items' && changed.includes('purchase_price_paise')) {
        notePurchasePrice(this.db, this, saved, current.purchase_price_paise as number, this.today(), opts);
      }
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
      this.audit('delete', table, saved, current, saved, ['deleted_at'], opts);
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
      this.audit('restore', table, saved, current, saved, ['deleted_at'], opts);
      return saved;
    });
  }

  /** One audit_log row (synced like other data): who, when, what, and the changed values before / after. */
  private audit(
    action: 'edit' | 'delete' | 'restore' | 'settings',
    table: string,
    row: Row,
    before: Row | null,
    after: Row,
    keys: string[],
    opts: WriteOptions,
  ): void {
    if (opts.initialLoad || NOT_AUDITED.has(table)) return;
    this.insert('audit_log', {
      at: nowIso(),
      user_id: this.actor?.id ?? null,
      user_name: this.actor?.name ?? 'Owner',
      action,
      table_name: table,
      row_id: row.id,
      summary: rowSummary(table, row),
      before_json: before ? JSON.stringify(pick(before, keys)) : null,
      after_json: JSON.stringify(pick(after, keys)),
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
    this.notify();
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
