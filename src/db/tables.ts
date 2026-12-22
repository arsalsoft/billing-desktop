/** Business tables that carry sync fields and go through the outbox. */
export const SYNCED_TABLES = [
  'business_profile',
  'units',
  'unit_conversions',
  'item_categories',
  'items',
  'party_groups',
  'parties',
  'party_addresses',
  'expense_categories',
  'payment_types',
  'payment_terms',
  'custom_fields',
  'extra_charges',
  'transactions',
  'transaction_lines',
  'stock_adjustments',
  'party_item_rates',
  'payment_links',
  'number_series',
  'settings',
  'money_moves',
  'users',
  'audit_log',
  'day_closings',
  'item_price_history',
  'item_batches',
] as const;

export type SyncedTable = (typeof SYNCED_TABLES)[number];

/** Synced tables added after 0.2.4 (item_price_history in 0.2.5, item_batches in 0.3.0). */
const ADDED_LATER: readonly string[] = ['item_price_history', 'item_batches'];

/**
 * The synced tables app versions up to 0.2.4 knew (before item_price_history). A device that kept
 * no list of the tables it read with (sync store `tables_read_with`) read with these.
 */
export const TABLES_BEFORE_PRICE_HISTORY: readonly string[] = SYNCED_TABLES.filter((t) => !ADDED_LATER.includes(t));

/** Columns the data service owns. Callers may not set them directly. */
export const SYNC_COLUMNS = ['id', 'created_at', 'updated_at', 'deleted_at', 'device_id', 'version'] as const;

export const isSyncedTable = (name: string): name is SyncedTable =>
  (SYNCED_TABLES as readonly string[]).includes(name);

/**
 * Columns worked out from other rows on each device. Never sent as numbers, never
 * taken from another device: stock and balances always come from the rows.
 */
export const DERIVED_COLUMNS: Partial<Record<SyncedTable, string[]>> = {
  parties: ['current_balance_paise'],
  items: ['stock_qty_milli'],
  transactions: ['payment_status'],
};
