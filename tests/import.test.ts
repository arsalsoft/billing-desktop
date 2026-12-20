import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importLegacy } from '../src/import/import-legacy';
import { openLegacySource } from '../src/import/legacy-source';
import { verifyImport } from '../src/import/verify';
import { EXPECTED, buildFakeSource } from './fake-source';
import { tempDir } from './helpers';

let dir: string;
let cleanup: () => void;
let source: string;
let target: string;

const hash = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const one = (db: Database.Database, sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as any;

beforeEach(() => {
  ({ dir, cleanup } = tempDir());
  source = join(dir, 'source.data');
  target = join(dir, 'ours.db');
});
afterEach(() => cleanup());

describe('legacy import', () => {
  it('maps every table, keeps legacy ids, and never changes the source', () => {
    buildFakeSource(source);
    const before = hash(source);
    const summary = importLegacy(source, target);
    expect(hash(source)).toBe(before);

    expect(summary.unmapped).toEqual([]);
    expect(summary.balanceMismatches).toBe(0);
    expect(summary.stockMismatches).toBe(0);
    expect(summary.tables.kb_transactions).toEqual({ read: 6, written: 6 });
    expect(summary.tables.kb_lineitems).toEqual({ read: 5, written: 5 });
    expect(summary.tables.kb_names).toEqual({ read: 3, written: 3 });
    expect(summary.tables.kb_settings).toEqual({ read: 2, written: 2 });
    expect(Object.keys(summary.skippedTables)).toEqual(
      expect.arrayContaining(['recycle_bin', 'kb_fts_vtable_content']),
    );
    expect(summary.unknownTablesWithRows).toEqual({});
    // old payments are NOT set against old bills: each bill keeps the old program's paid / balance
    expect(summary.oldPaymentLinks).toBeUndefined();

    const db = new Database(target, { readonly: true });
    expect(one(db, 'SELECT COUNT(*) AS n FROM payment_links')).toEqual({ n: 0 });
    expect(one(db, "SELECT value FROM settings WHERE key = 'data.old_bills_restored_at'")).toBeTruthy();
    try {
      // types
      const types = db.prepare('SELECT legacy_id, txn_type FROM transactions ORDER BY legacy_id').all();
      expect(types).toEqual([
        { legacy_id: 1, txn_type: 'sale' },
        { legacy_id: 2, txn_type: 'sale' },
        { legacy_id: 3, txn_type: 'purchase' },
        { legacy_id: 4, txn_type: 'payment_in' },
        { legacy_id: 5, txn_type: 'payment_out' },
        { legacy_id: 6, txn_type: 'party_opening_balance' },
      ]);
      // money in paise, dates as YYYY-MM-DD, payment status
      expect(one(db, 'SELECT * FROM transactions WHERE legacy_id = 1')).toMatchObject({
        total_paise: 30000, paid_paise: 10000, balance_paise: 20000, txn_date: '2026-01-02', payment_status: 'partial', custom_data: '{"x":[]}',
      });
      expect(one(db, 'SELECT payment_status, discount_pct_milli FROM transactions WHERE legacy_id = 2')).toEqual({ payment_status: 'unpaid', discount_pct_milli: 6666 });
      // lines point at the right bill and item, quantities in thousandths
      const line = one(db, `SELECT l.*, t.legacy_id AS t_legacy, i.legacy_id AS i_legacy FROM transaction_lines l
        JOIN transactions t ON t.id = l.transaction_id JOIN items i ON i.id = l.item_id WHERE l.legacy_id = 4`);
      expect(line).toMatchObject({ t_legacy: 2, i_legacy: 2, quantity_milli: 500, price_paise: 25000, total_paise: 12500, line_no: 2 });
      // parties and expense categories
      const p1 = one(db, 'SELECT * FROM parties WHERE legacy_id = 1');
      expect(p1).toMatchObject({ name: 'Made Up Customer', party_type: 'customer', current_balance_paise: EXPECTED.party1Balance * 100, opening_balance_paise: 100000 });
      expect(one(db, 'SELECT party_type FROM parties WHERE legacy_id = 2').party_type).toBe('supplier');
      expect(one(db, 'SELECT * FROM expense_categories WHERE legacy_id = 3')).toMatchObject({ name: 'Rent', legacy_expense_type: 2 });
      expect(one(db, 'SELECT COUNT(*) n FROM parties').n).toBe(2);
      // items, units, rates
      expect(one(db, 'SELECT * FROM items WHERE legacy_id = 1')).toMatchObject({ sale_price_paise: 5000, purchase_price_paise: 4000, stock_qty_milli: 105000, hsn_sac_code: '0808' });
      expect(one(db, `SELECT u.short_name FROM items i JOIN units u ON u.id = i.base_unit_id WHERE i.legacy_id = 2`).short_name).toBe('Kg');
      expect(one(db, `SELECT r.sale_price_paise, p.legacy_id AS p, i.legacy_id AS i FROM party_item_rates r
        JOIN parties p ON p.id = r.party_id JOIN items i ON i.id = r.item_id`)).toEqual({ sale_price_paise: 4500, p: 1, i: 1 });
      expect(one(db, 'SELECT * FROM stock_adjustments WHERE legacy_id = 1')).toMatchObject({ adjustment_type: 'opening_stock', quantity_milli: 100000 });
      expect(one(db, 'SELECT name FROM business_profile').name).toBe('Test Mart');
      // the business logo goes to the local images table
      expect(summary.tables.kb_images).toEqual({ read: 1, written: 1 });
      expect(one(db, `SELECT i.mime FROM business_profile b JOIN images i ON i.id = b.logo_image_id`).mime).toBe('image/png');
      // every imported row has a uuid and an initial-load outbox row
      const synced = [
        'business_profile', 'units', 'unit_conversions', 'item_categories', 'items', 'party_groups', 'parties', 'party_addresses',
        'expense_categories', 'payment_types', 'payment_terms', 'custom_fields', 'extra_charges', 'transactions',
        'transaction_lines', 'stock_adjustments', 'party_item_rates', 'settings', 'item_price_history',
      ];
      let rows = 0;
      for (const t of synced) {
        const n = one(db, `SELECT COUNT(*) n FROM ${t}`).n;
        expect(n, t).toBeGreaterThan(0);
        const ours = t === 'settings' || t === 'item_price_history'; // made by the import, not copied rows
        expect(one(db, `SELECT COUNT(*) n FROM ${t} WHERE ${ours ? '0' : 'legacy_id IS NULL'} OR length(id) <> 36`).n, t).toBe(0);
        rows += n;
      }
      expect(one(db, 'SELECT COUNT(*) n FROM sync_outbox WHERE is_initial_load = 1 AND operation = \'insert\'').n).toBe(rows);
      expect(summary.outboxRows).toBe(one(db, 'SELECT COUNT(*) n FROM sync_outbox WHERE is_initial_load = 1').n);
      // each imported item has its purchase price in the price history
      expect(one(db, 'SELECT COUNT(*) n FROM items i WHERE NOT EXISTS (SELECT 1 FROM item_price_history h WHERE h.item_id = i.id AND h.purchase_price_paise = i.purchase_price_paise)').n).toBe(0);
    } finally {
      db.close();
    }
  });

  it('reports rows it cannot map instead of guessing', () => {
    buildFakeSource(source, { withUnknownType: true });
    const summary = importLegacy(source, target);
    expect(summary.unmapped).toEqual([{ table: 'kb_transactions', legacyId: 7, reason: 'unknown transaction type 99' }]);
  });

  it('refuses to overwrite an existing database', () => {
    buildFakeSource(source);
    importLegacy(source, target);
    expect(() => importLegacy(source, target)).toThrow(/already exists/);
  });

  it('opens the source read only', () => {
    buildFakeSource(source);
    const src = openLegacySource(source);
    try {
      expect(src.readonly).toBe(true);
      expect(() => src.prepare("INSERT INTO kb_settings VALUES (99, 'x', 'y')").run()).toThrow();
    } finally {
      src.close();
    }
    // A missing source must not be created.
    expect(() => importLegacy(join(dir, 'missing.data'), join(dir, 'other.db'))).toThrow(/not found/);
    expect(existsSync(join(dir, 'missing.data'))).toBe(false);
  });
});

describe('import check', () => {
  it('finds no differences after a clean import', () => {
    buildFakeSource(source);
    importLegacy(source, target);
    const result = verifyImport(source, target);
    expect(result.differences).toEqual([]);
    expect(result.checks.find((c) => c.name === 'party balance')!.compared).toBe(2);
    expect(result.checks.find((c) => c.name === 'item stock')!.compared).toBe(2);
    expect(result.typeTotals.find((t) => t.legacyType === 1)).toMatchObject({ ourType: 'sale', count: 2, totalPaise: 47500 });
  });

  it('reports differences in counts, amounts, balances and stock', () => {
    buildFakeSource(source, { withUnknownType: true });
    importLegacy(source, target);
    const db = new Database(target);
    db.prepare("UPDATE transactions SET paid_paise = paid_paise + 1, total_paise = total_paise + 1 WHERE legacy_id = 4").run();
    db.prepare("UPDATE items SET stock_qty_milli = 1 WHERE legacy_id = 2").run();
    db.close();
    const d = verifyImport(source, target).differences.join('\n');
    expect(d).toMatch(/count per type: type 99: source 1, imported 0/);
    expect(d).toMatch(/amount per type: type 3 total/);
    expect(d).toMatch(/party balance: legacy party 1/);
    expect(d).toMatch(/item stock: legacy item 2/);
  });
});
