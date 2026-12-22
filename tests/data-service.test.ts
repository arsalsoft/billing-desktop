import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DataService, DataServiceError } from '../src/db/data-service';
import { openDatabase, type Db } from '../src/db/open';
import { computeItemStock, computePartyBalance, refreshPartyBalance } from '../src/db/ledger';
import { SYNCED_TABLES } from '../src/db/tables';

let db: Db;
let ds: DataService;

/** Outbox rows of the business tables (audit rows are checked in their own test). */
const outbox = () =>
  db.prepare(`SELECT * FROM sync_outbox WHERE table_name <> 'audit_log' ORDER BY id`).all() as {
    table_name: string;
    row_id: string;
    operation: string;
    payload: string;
    is_initial_load: number;
    sent_at: string | null;
    attempts: number;
  }[];

beforeEach(() => {
  db = openDatabase(':memory:');
  ds = new DataService(db);
});
afterEach(() => db.close());

describe('database setup', () => {
  it('gives the install one device id that stays the same', () => {
    const row = db.prepare('SELECT device_id FROM device').get() as { device_id: string };
    expect(row.device_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new DataService(db).deviceId).toBe(row.device_id);
  });

  it('has the sync fields on every synced table', () => {
    for (const t of SYNCED_TABLES) {
      const cols = (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string; type: string }[]).map((c) => c.name);
      for (const c of ['id', 'legacy_id', 'created_at', 'updated_at', 'deleted_at', 'device_id', 'version']) {
        expect(cols, `${t}.${c}`).toContain(c);
      }
    }
  });
});

describe('data service writes', () => {
  it('insert fills sync fields and adds one outbox row', () => {
    const row = ds.insert('units', { name: 'Box', short_name: 'Box' });
    expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.version).toBe(1);
    expect(row.device_id).toBe(ds.deviceId);
    expect(row.created_at).toMatch(/Z$/);
    expect(row.deleted_at).toBeNull();
    const ob = outbox();
    expect(ob).toHaveLength(1);
    expect(ob[0]).toMatchObject({ table_name: 'units', row_id: row.id, operation: 'insert', is_initial_load: 0, sent_at: null, attempts: 0 });
    expect(JSON.parse(ob[0].payload)).toEqual(row);
  });

  it('every write on every synced table adds an outbox row', () => {
    // Build one valid row per table, update it, delete it: 3 outbox rows each.
    const unit = ds.insert('units', { name: 'Kg', short_name: 'Kg' });
    const unit2 = ds.insert('units', { name: 'Gm', short_name: 'Gm' });
    const party = ds.insert('parties', { name: 'Test Party' });
    const item = ds.insert('items', { name: 'Test Item' });
    const txn = ds.insert('transactions', { txn_type: 'sale', txn_date: '2026-01-01' });
    const samples: Record<string, Record<string, unknown>> = {
      business_profile: { name: 'Test Shop' },
      unit_conversions: { base_unit_id: unit.id, secondary_unit_id: unit2.id, rate: 1000 },
      item_categories: { name: 'General' },
      party_groups: { name: 'General' },
      party_addresses: { party_id: party.id, address: 'Somewhere' },
      expense_categories: { name: 'Rent' },
      payment_types: { kind: 'cash', name: 'Cash' },
      payment_terms: { name: 'Net 15', days: 15 },
      custom_fields: { name: 'Note' },
      extra_charges: { name: 'Delivery' },
      transaction_lines: { transaction_id: txn.id, line_no: 1, item_id: item.id },
      stock_adjustments: { item_id: item.id, adjustment_type: 'add', quantity_milli: 1000, adjustment_date: '2026-01-01' },
      party_item_rates: { party_id: party.id, item_id: item.id, sale_price_paise: 100 },
      payment_links: { payment_id: txn.id, bill_id: txn.id, amount_paise: 100 },
      money_moves: { move_type: 'add', move_date: '2026-01-01', amount_paise: 100 },
      users: { name: 'Owner', role: 'owner', pin_salt: 'aa', pin_hash: 'bb' },
      audit_log: { at: '2026-01-01T00:00:00Z', user_name: 'Owner', action: 'edit', table_name: 'units', row_id: 'x' },
      day_closings: { closing_date: '2026-01-01', expected_paise: 0, counted_paise: 0, difference_paise: 0, user_name: 'Owner', closed_at: '2026-01-01T00:00:00Z' },
      number_series: { owner_device_id: ds.deviceId, txn_type: 'sale', next_number: 1 },
      settings: { key: 'some.key', value: '1' },
      item_batches: { item_id: item.id, batch_no: 'B1' },
      item_price_history: { item_id: item.id, purchase_price_paise: 100, effective_from: '2026-01-01' },
    };
    const created = [unit, unit2, party, item, txn];
    for (const [table, values] of Object.entries(samples)) created.push(ds.insert(table as any, values));
    const ids = new Set(created.map((r) => r.id));
    const own = (db.prepare('SELECT row_id FROM sync_outbox').all() as { row_id: string }[]).filter((o) => ids.has(o.row_id));
    expect(own).toHaveLength(created.length); // one insert row each

    const tables = ['units', 'units', 'parties', 'items', 'transactions', ...Object.keys(samples)];
    expect(new Set(tables)).toEqual(new Set(SYNCED_TABLES));
    const all = () => db.prepare('SELECT * FROM sync_outbox ORDER BY id').all() as { table_name: string; row_id: string; operation: string }[];
    tables.forEach((table, i) => {
      const before = all().length;
      ds.update(table as any, created[i].id, {});
      ds.softDelete(table as any, created[i].id);
      // the row's own outbox rows (a delete also writes an audit row, synced as well)
      const after = all().slice(before).filter((o) => o.row_id === created[i].id && o.table_name === table);
      expect(after.map((o) => o.operation), table).toEqual(['update', 'delete']);
    });
  });

  it('update bumps version and updated_at and writes the outbox', async () => {
    const row = ds.insert('parties', { name: 'A' });
    await new Promise((r) => setTimeout(r, 5));
    const updated = ds.update('parties', row.id, { phone: '123' });
    expect(updated.version).toBe(2);
    expect(updated.phone).toBe('123');
    expect(String(updated.updated_at) > String(row.updated_at)).toBe(true);
    expect(updated.created_at).toBe(row.created_at);
    const last = outbox().at(-1)!;
    expect(last.operation).toBe('update');
    expect(JSON.parse(last.payload).version).toBe(2);
  });

  it('soft delete keeps the row and marks it deleted', () => {
    const row = ds.insert('items', { name: 'Old item' });
    const deleted = ds.softDelete('items', row.id);
    expect(deleted.deleted_at).not.toBeNull();
    expect(deleted.version).toBe(2);
    const stillThere = db.prepare('SELECT * FROM items WHERE id = ?').get(row.id) as any;
    expect(stillThere).toBeTruthy();
    expect(stillThere.name).toBe('Old item');
    expect(ds.list('items')).toHaveLength(0);
    expect(ds.list('items', { includeDeleted: true })).toHaveLength(1);
    expect(outbox().at(-1)!.operation).toBe('delete');
    expect(() => ds.update('items', row.id, { name: 'x' })).toThrow(DataServiceError);
  });

  it('restore brings a soft-deleted row back and writes the outbox', () => {
    const row = ds.insert('items', { name: 'Back again' });
    ds.softDelete('items', row.id);
    const back = ds.restore('items', row.id);
    expect(back.deleted_at).toBeNull();
    expect(back.version).toBe(3);
    expect(outbox().map((o) => o.operation)).toEqual(['insert', 'delete', 'update']);
  });

  it('rolls back the row and the outbox together', () => {
    expect(() =>
      ds.transaction(() => {
        ds.insert('units', { name: 'Box', short_name: 'Box' });
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(ds.list('units', { includeDeleted: true })).toHaveLength(0);
    expect(outbox()).toHaveLength(0);
  });

  it('refuses unknown tables, unknown columns and sync columns', () => {
    expect(() => ds.insert('sync_outbox' as any, {})).toThrow(DataServiceError);
    expect(() => ds.insert('units', { name: 'a', short_name: 'a', nope: 1 })).toThrow(DataServiceError);
    const row = ds.insert('units', { name: 'a', short_name: 'a' });
    expect(() => ds.update('units', row.id, { version: 9 })).toThrow(DataServiceError);
    expect(() => ds.update('units', row.id, { deleted_at: 'x' })).toThrow(DataServiceError);
    expect(() => ds.insert('units', { name: 'b', short_name: 'b', device_id: 'x' })).toThrow(DataServiceError);
  });

  it('marks initial-load outbox rows when asked', () => {
    ds.insert('units', { name: 'a', short_name: 'a' }, { initialLoad: true });
    expect(outbox()[0].is_initial_load).toBe(1);
  });
});

describe('balance and stock formulas', () => {
  it('computes party balance and item stock from entries, ignoring deleted ones', () => {
    const p = ds.insert('parties', { name: 'P' });
    const item = ds.insert('items', { name: 'I' });
    ds.insert('stock_adjustments', { item_id: item.id, adjustment_type: 'opening_stock', quantity_milli: 10_000, adjustment_date: '2026-01-01' });
    const sale = ds.insert('transactions', { txn_type: 'sale', txn_date: '2026-01-02', party_id: p.id, total_paise: 500, paid_paise: 200, balance_paise: 300 });
    ds.insert('transaction_lines', { transaction_id: sale.id, line_no: 1, item_id: item.id, quantity_milli: 2_500 });
    ds.insert('transactions', { txn_type: 'payment_in', txn_date: '2026-01-03', party_id: p.id, total_paise: 100, paid_paise: 100 });
    expect(computePartyBalance(db, p.id)).toBe(200);
    expect(computeItemStock(db, item.id)).toBe(7_500);

    refreshPartyBalance(db, ds, p.id);
    expect(ds.get('parties', p.id)!.current_balance_paise).toBe(200);

    ds.softDelete('transactions', sale.id);
    expect(computePartyBalance(db, p.id)).toBe(-100);
    expect(computeItemStock(db, item.id)).toBe(10_000);
  });
});

describe('derived values and remote rows', () => {
  it('derived values (balance, stock, bill status) change without version, updated_at or outbox', () => {
    const p = ds.insert('parties', { name: 'P' });
    const before = outbox().length;
    ds.setDerived('parties', p.id, { current_balance_paise: 500 });
    const after = ds.get('parties', p.id)!;
    expect(after).toMatchObject({ current_balance_paise: 500, version: 1, updated_at: p.updated_at });
    expect(outbox()).toHaveLength(before);
    expect(() => ds.setDerived('parties', p.id, { name: 'x' })).toThrow(DataServiceError);
  });

  it('applies another device\'s row as sent, without an outbox row, ignoring unknown and derived columns', () => {
    const row = {
      id: '11111111-1111-1111-1111-111111111111', name: 'From phone', party_type: 'customer', opening_balance_paise: 0,
      current_balance_paise: 999, credit_limit_enabled: 0, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z',
      deleted_at: null, device_id: 'phone-1', version: 4, column_from_newer_app: 'x',
    };
    expect(ds.applyRemote('parties', row)).toBe('inserted');
    expect(ds.get('parties', row.id)).toMatchObject({ name: 'From phone', version: 4, device_id: 'phone-1', updated_at: row.updated_at, current_balance_paise: 0 });
    expect(ds.applyRemote('parties', { ...row, name: 'Renamed', version: 5 })).toBe('updated');
    expect(ds.get('parties', row.id)).toMatchObject({ name: 'Renamed', version: 5 });
    expect(outbox()).toHaveLength(0);
  });

  it('tells listeners once after a transaction with outbox writes', async () => {
    let calls = 0;
    const off = ds.onOutboxWrite(() => calls++);
    ds.transaction(() => {
      ds.insert('units', { name: 'a', short_name: 'a' });
      ds.insert('units', { name: 'b', short_name: 'b' });
    });
    await Promise.resolve();
    expect(calls).toBe(1);
    ds.insert('units', { name: 'c', short_name: 'c' });
    await Promise.resolve();
    expect(calls).toBe(2);
    off();
  });
});

describe('audit log', () => {
  it('records edits, deletes, restores and settings changes with who and before / after; synced; not for imports', () => {
    const party = ds.insert('parties', { name: 'A', phone: '1' });
    ds.actor = { id: 'u1', name: 'Saleem' };
    ds.update('parties', party.id, { phone: '2', name: 'A' }); // name unchanged: only phone is recorded
    ds.softDelete('parties', party.id);
    ds.restore('parties', party.id);
    ds.actor = null;
    ds.insert('settings', { key: 'sale.round_off_default', value: '1' });
    ds.update('parties', party.id, {}); // nothing changed: no audit row
    ds.update('parties', party.id, { phone: '3' }, { initialLoad: true }); // the importer: no audit row
    const rows = db.prepare(`SELECT * FROM audit_log ORDER BY at, rowid`).all() as Record<string, string>[];
    expect(rows.map((r) => [r.action, r.user_name, r.user_id, r.table_name, r.summary, r.before_json, r.after_json])).toEqual([
      ['edit', 'Saleem', 'u1', 'parties', 'A', '{"phone":"1"}', '{"phone":"2"}'],
      ['delete', 'Saleem', 'u1', 'parties', 'A', '{"deleted_at":null}', expect.stringMatching(/^\{"deleted_at":"20/)],
      ['restore', 'Saleem', 'u1', 'parties', 'A', expect.stringMatching(/^\{"deleted_at":"20/), '{"deleted_at":null}'],
      ['settings', 'Owner', null, 'settings', 'sale.round_off_default', null, '{"key":"sale.round_off_default","value":"1"}'],
    ]);
    const synced = db.prepare(`SELECT COUNT(*) AS n FROM sync_outbox WHERE table_name = 'audit_log'`).get() as { n: number };
    expect(synced.n).toBe(4);
  });
});
