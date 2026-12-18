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
] as const;

export type SyncedTable = (typeof SYNCED_TABLES)[number];

/** Columns the data service owns. Callers may not set them directly. */
export const SYNC_COLUMNS = ['id', 'created_at', 'updated_at', 'deleted_at', 'device_id', 'version'] as const;

export const isSyncedTable = (name: string): name is SyncedTable =>
  (SYNCED_TABLES as readonly string[]).includes(name);
