import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';

/**
 * Opens the previous software's data file. Always read only: this code never
 * writes to it, and SQLite is told so as well.
 */
export function openLegacySource(path: string): Database.Database {
  if (!existsSync(path)) throw new Error(`source file not found: ${path}`);
  const db = new Database(path, { readonly: true, fileMustExist: true });
  db.pragma('query_only = ON');
  return db;
}

export function legacyTableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

export function legacyRows<T = Record<string, any>>(db: Database.Database, table: string, orderBy: string): T[] {
  if (!legacyTableExists(db, table)) return [];
  return db.prepare(`SELECT * FROM "${table}" ORDER BY ${orderBy}`).all() as T[];
}

/** Legacy transaction type number -> our type. Checked against party balances and stock. */
export const LEGACY_TXN_TYPES: Record<number, string> = {
  1: 'sale',
  2: 'purchase',
  3: 'payment_in',
  4: 'payment_out',
  5: 'party_opening_balance',
};

/** Legacy stock adjustment type number -> our type. */
export const LEGACY_ADJ_TYPES: Record<number, string> = {
  10: 'opening_stock',
};

/** Legacy party kinds: 1 = party (customer or supplier), 2 = expense category. */
export const LEGACY_NAME_PARTY = 1;
export const LEGACY_NAME_EXPENSE = 2;

/** Tables we read and import. */
export const IMPORTED_TABLES = [
  'kb_firms',
  'kb_item_units',
  'kb_item_units_mapping',
  'kb_item_categories',
  'kb_items',
  'kb_party_groups',
  'kb_names',
  'kb_address',
  'kb_paymentTypes',
  'kb_payment_terms',
  'kb_custom_fields',
  'kb_extra_charges',
  'kb_transactions',
  'kb_lineitems',
  'kb_item_adjustments',
  'kb_party_item_rate',
  'kb_settings',
];

/** Tables we do not import on purpose. */
export const SKIPPED_TABLES: Record<string, string> = {
  recycle_bin: 'deleted records, not imported (task rule)',
  kb_images: 'image data (logo/attachments), not imported in this task',
  kb_txn_message_config: 'message template settings of the previous software, not imported',
};

export const isSearchIndexTable = (name: string) => name.startsWith('kb_fts_');
