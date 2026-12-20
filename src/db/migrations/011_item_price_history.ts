// Migration 011: a dated history of each item's purchase price, so profit worked out for a past
// date keeps the price the item had then (changing the purchase price today does not change last
// month's profit). Synced like the other business tables; an app version without this table
// skips its rows (sync/apply.ts, unknownTables) and keeps working.
export const migration011 = `
CREATE TABLE item_price_history (
  id                    TEXT PRIMARY KEY,
  legacy_id             INTEGER,
  item_id               TEXT NOT NULL REFERENCES items (id),
  purchase_price_paise  INTEGER NOT NULL,
  effective_from        TEXT NOT NULL,   -- YYYY-MM-DD: the price holds from this shop day on
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_item_price_history_item ON item_price_history (item_id, effective_from);
`;
