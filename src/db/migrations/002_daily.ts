// Migration 002: what the daily screens need.
export const migration002 = `
-- Default payment term per party (due date of a new sale).
ALTER TABLE parties ADD COLUMN payment_term_id TEXT REFERENCES payment_terms (id);

-- Logo: the profile only keeps the image id; the bytes live in the local images table.
ALTER TABLE business_profile ADD COLUMN logo_image_id TEXT;

-- Image bytes, local only (too big for the outbox). Files go to backup in a later task.
CREATE TABLE images (
  id          TEXT PRIMARY KEY,
  mime        TEXT NOT NULL,
  data        BLOB NOT NULL,
  created_at  TEXT NOT NULL
);

-- Part of a payment set against one bill. Changes only the bill's status,
-- never a party balance (payments count in full on their own).
CREATE TABLE payment_links (
  id            TEXT PRIMARY KEY,
  legacy_id     INTEGER,
  payment_id    TEXT NOT NULL REFERENCES transactions (id),
  bill_id       TEXT NOT NULL REFERENCES transactions (id),
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_payment_links_bill ON payment_links (bill_id);
CREATE INDEX idx_payment_links_payment ON payment_links (payment_id);

-- Number series per device and entry type, e.g. this desktop "3575, 3576...",
-- a phone "M-1, M-2...". next_number only goes up, so numbers never repeat.
CREATE TABLE number_series (
  id               TEXT PRIMARY KEY,
  legacy_id        INTEGER,
  owner_device_id  TEXT NOT NULL,
  txn_type         TEXT NOT NULL,
  prefix           TEXT NOT NULL DEFAULT '',
  next_number      INTEGER NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_number_series_owner ON number_series (owner_device_id, txn_type);

-- Shop-wide settings (key / value text).
CREATE TABLE settings (
  id         TEXT PRIMARY KEY,
  legacy_id  INTEGER,
  key        TEXT NOT NULL,
  value      TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_settings_key ON settings (key);

CREATE INDEX idx_transactions_type_date ON transactions (txn_type, txn_date);
CREATE INDEX idx_transactions_ref ON transactions (txn_type, ref_number);
CREATE INDEX idx_parties_name ON parties (name);
CREATE INDEX idx_items_name ON items (name);
CREATE INDEX idx_party_item_rates_party ON party_item_rates (party_id, item_id);
`;
