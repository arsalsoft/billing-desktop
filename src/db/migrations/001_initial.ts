// Migration 001: first schema. Plain SQL kept in a TS string so it bundles with the app.
export const migration001 = `
-- 001_initial: first schema for Shop Billing.
--
-- Conventions (see docs/data-and-sync.md):
--   * Every synced table has: id (UUID text), created_at, updated_at,
--     deleted_at (soft delete), device_id, version, legacy_id.
--   * Money is INTEGER paise. Quantities are INTEGER thousandths ("_milli").
--     Percentages are INTEGER thousandths of a percent ("_pct_milli", 1% = 1000).
--   * Business dates are 'YYYY-MM-DD' text in shop local time.
--     created_at / updated_at / deleted_at are UTC ISO-8601 text.
--   * Rows are never hard deleted; deleted_at is set instead.

-- ---------------------------------------------------------------- local only

CREATE TABLE device (
  singleton   INTEGER PRIMARY KEY CHECK (singleton = 1),
  device_id   TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE TABLE sync_outbox (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name       TEXT NOT NULL,
  row_id           TEXT NOT NULL,
  operation        TEXT NOT NULL CHECK (operation IN ('insert', 'update', 'delete')),
  payload          TEXT NOT NULL,            -- full row as JSON after the change
  is_initial_load  INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  sent_at          TEXT,
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_error       TEXT
);
CREATE INDEX idx_sync_outbox_pending ON sync_outbox (sent_at, id);

-- Settings copied as-is from the previous software, kept for reference only.
CREATE TABLE legacy_settings (
  legacy_id  INTEGER PRIMARY KEY,
  key        TEXT NOT NULL,
  value      TEXT
);

-- -------------------------------------------------------------------- synced

CREATE TABLE business_profile (
  id                    TEXT PRIMARY KEY,
  legacy_id             INTEGER,
  name                  TEXT NOT NULL,
  phone                 TEXT,
  email                 TEXT,
  address               TEXT,
  pincode               TEXT,
  state                 TEXT,
  gstin                 TEXT,
  tin                   TEXT,
  business_type         INTEGER,
  business_category     TEXT,
  description           TEXT,
  invoice_prefix        TEXT,
  next_invoice_number   INTEGER,
  bank_name             TEXT,
  bank_account_number   TEXT,
  bank_ifsc             TEXT,
  upi_account_number    TEXT,
  upi_ifsc              TEXT,
  dispatch_address      TEXT,
  dispatch_pincode      TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE units (
  id          TEXT PRIMARY KEY,
  legacy_id   INTEGER,
  name        TEXT NOT NULL,
  short_name  TEXT NOT NULL,
  is_builtin  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE unit_conversions (
  id                 TEXT PRIMARY KEY,
  legacy_id          INTEGER,
  base_unit_id       TEXT NOT NULL REFERENCES units (id),
  secondary_unit_id  TEXT NOT NULL REFERENCES units (id),
  rate               REAL NOT NULL,        -- 1 base unit = rate secondary units
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE item_categories (
  id         TEXT PRIMARY KEY,
  legacy_id  INTEGER,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE items (
  id                        TEXT PRIMARY KEY,
  legacy_id                 INTEGER,
  name                      TEXT NOT NULL,
  code                      TEXT,
  description               TEXT,
  category_id               TEXT REFERENCES item_categories (id),
  base_unit_id              TEXT REFERENCES units (id),
  secondary_unit_id         TEXT REFERENCES units (id),
  unit_conversion_id        TEXT REFERENCES unit_conversions (id),
  sale_price_paise          INTEGER NOT NULL DEFAULT 0,
  purchase_price_paise      INTEGER NOT NULL DEFAULT 0,
  wholesale_price_paise     INTEGER NOT NULL DEFAULT 0,
  wholesale_min_qty_milli   INTEGER NOT NULL DEFAULT 0,
  mrp_paise                 INTEGER NOT NULL DEFAULT 0,
  discount_type             INTEGER,
  discount_pct_milli               INTEGER NOT NULL DEFAULT 0,
  hsn_sac_code              TEXT,
  tax_rate_pct_milli               INTEGER,       -- NULL = no tax set
  sale_price_tax_inclusive      INTEGER NOT NULL DEFAULT 0,
  purchase_price_tax_inclusive  INTEGER NOT NULL DEFAULT 0,
  stock_qty_milli           INTEGER NOT NULL DEFAULT 0,  -- kept equal to the stock formula
  min_stock_qty_milli       INTEGER NOT NULL DEFAULT 0,
  location                  TEXT,
  is_active                 INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE party_groups (
  id         TEXT PRIMARY KEY,
  legacy_id  INTEGER,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE parties (
  id                     TEXT PRIMARY KEY,
  legacy_id              INTEGER,
  name                   TEXT NOT NULL,
  party_type             TEXT NOT NULL DEFAULT 'customer'
                           CHECK (party_type IN ('customer', 'supplier', 'both')),
  group_id               TEXT REFERENCES party_groups (id),
  phone                  TEXT,
  email                  TEXT,
  address                TEXT,
  shipping_address       TEXT,
  pincode                TEXT,
  shipping_pincode       TEXT,
  state                  TEXT,
  gstin                  TEXT,
  tin                    TEXT,
  -- Positive = the party owes the shop (receivable). Negative = shop owes the party.
  opening_balance_paise  INTEGER NOT NULL DEFAULT 0,  -- copy of the opening-balance transaction
  current_balance_paise  INTEGER NOT NULL DEFAULT 0,  -- kept equal to the balance formula
  credit_limit_paise     INTEGER,
  credit_limit_enabled   INTEGER NOT NULL DEFAULT 0,
  last_txn_date          TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE party_addresses (
  id          TEXT PRIMARY KEY,
  legacy_id   INTEGER,
  party_id    TEXT NOT NULL REFERENCES parties (id),
  kind        INTEGER,
  address     TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE expense_categories (
  id                   TEXT PRIMARY KEY,
  legacy_id            INTEGER,
  name                 TEXT NOT NULL,
  legacy_expense_type  INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE payment_types (
  id                     TEXT PRIMARY KEY,
  legacy_id              INTEGER,
  kind                   TEXT NOT NULL,     -- 'cash', 'cheque', 'bank', ...
  name                   TEXT NOT NULL,
  bank_name              TEXT,
  account_number         TEXT,
  ifsc                   TEXT,
  account_holder         TEXT,
  upi_id                 TEXT,
  opening_balance_paise  INTEGER NOT NULL DEFAULT 0,
  opening_date           TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE payment_terms (
  id          TEXT PRIMARY KEY,
  legacy_id   INTEGER,
  name        TEXT NOT NULL,
  days        INTEGER NOT NULL DEFAULT 0,
  is_default  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE custom_fields (
  id          TEXT PRIMARY KEY,
  legacy_id   INTEGER,
  name        TEXT NOT NULL,
  field_type  INTEGER,
  is_visible  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE extra_charges (
  id         TEXT PRIMARY KEY,
  legacy_id  INTEGER,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE transactions (
  id                       TEXT PRIMARY KEY,
  legacy_id                INTEGER,
  txn_type                 TEXT NOT NULL CHECK (txn_type IN (
                             'sale', 'purchase', 'payment_in', 'payment_out',
                             'party_opening_balance', 'sale_return', 'purchase_return',
                             'expense', 'estimate', 'sale_order', 'purchase_order',
                             'delivery_challan')),
  legacy_type              INTEGER,
  party_id                 TEXT REFERENCES parties (id),
  party_display_name       TEXT,
  txn_date                 TEXT NOT NULL,        -- YYYY-MM-DD, shop local
  txn_time_seconds         INTEGER,              -- seconds after local midnight
  due_date                 TEXT,
  ref_number               TEXT,
  invoice_prefix           TEXT,
  description              TEXT,
  payment_type_id          TEXT REFERENCES payment_types (id),
  payment_reference        TEXT,
  payment_term_id          TEXT REFERENCES payment_terms (id),
  discount_pct_milli              INTEGER NOT NULL DEFAULT 0,
  discount_paise           INTEGER NOT NULL DEFAULT 0,
  tax_pct_milli                   INTEGER NOT NULL DEFAULT 0,
  tax_paise                INTEGER NOT NULL DEFAULT 0,
  round_off_paise          INTEGER NOT NULL DEFAULT 0,
  extra_charge_1_paise     INTEGER NOT NULL DEFAULT 0,
  extra_charge_2_paise     INTEGER NOT NULL DEFAULT 0,
  extra_charge_3_paise     INTEGER NOT NULL DEFAULT 0,
  total_paise              INTEGER NOT NULL DEFAULT 0,   -- = paid + balance
  paid_paise               INTEGER NOT NULL DEFAULT 0,   -- paid at the time of the entry
  balance_paise            INTEGER NOT NULL DEFAULT 0,   -- left unpaid on this entry
  payment_status           TEXT NOT NULL DEFAULT 'paid'
                             CHECK (payment_status IN ('paid', 'partial', 'unpaid')),
  tax_inclusive            INTEGER,
  place_of_supply          TEXT,
  billing_address          TEXT,
  shipping_address         TEXT,
  po_date                  TEXT,
  po_ref_number            TEXT,
  eway_bill_number         TEXT,
  custom_data              TEXT,                 -- JSON
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_transactions_party ON transactions (party_id);
CREATE INDEX idx_transactions_date ON transactions (txn_date);

CREATE TABLE transaction_lines (
  id                   TEXT PRIMARY KEY,
  legacy_id            INTEGER,
  transaction_id       TEXT NOT NULL REFERENCES transactions (id),
  line_no              INTEGER NOT NULL,
  item_id              TEXT REFERENCES items (id),
  description          TEXT,
  quantity_milli       INTEGER NOT NULL DEFAULT 0,
  free_quantity_milli  INTEGER NOT NULL DEFAULT 0,
  unit_id              TEXT REFERENCES units (id),
  unit_conversion_id   TEXT REFERENCES unit_conversions (id),
  price_paise          INTEGER NOT NULL DEFAULT 0,   -- per unit
  mrp_paise            INTEGER NOT NULL DEFAULT 0,
  discount_pct_milli          INTEGER NOT NULL DEFAULT 0,
  discount_paise       INTEGER NOT NULL DEFAULT 0,
  tax_rate_pct_milli          INTEGER,
  tax_paise            INTEGER NOT NULL DEFAULT 0,
  cess_paise           INTEGER NOT NULL DEFAULT 0,
  total_paise          INTEGER NOT NULL DEFAULT 0,
  batch_number         TEXT,
  serial_number        TEXT,
  expiry_date          TEXT,
  manufacturing_date   TEXT,
  size                 TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_transaction_lines_txn ON transaction_lines (transaction_id);
CREATE INDEX idx_transaction_lines_item ON transaction_lines (item_id);

CREATE TABLE stock_adjustments (
  id                TEXT PRIMARY KEY,
  legacy_id         INTEGER,
  item_id           TEXT NOT NULL REFERENCES items (id),
  adjustment_type   TEXT NOT NULL CHECK (adjustment_type IN ('opening_stock', 'add', 'reduce')),
  legacy_type       INTEGER,
  quantity_milli    INTEGER NOT NULL,       -- always positive; type gives the sign
  price_paise       INTEGER NOT NULL DEFAULT 0,
  unit_id           TEXT REFERENCES units (id),
  adjustment_date   TEXT NOT NULL,
  description       TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_stock_adjustments_item ON stock_adjustments (item_id);

CREATE TABLE party_item_rates (
  id                    TEXT PRIMARY KEY,
  legacy_id             INTEGER,
  party_id              TEXT NOT NULL REFERENCES parties (id),
  item_id               TEXT NOT NULL REFERENCES items (id),
  sale_price_paise      INTEGER,
  purchase_price_paise  INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
`;
