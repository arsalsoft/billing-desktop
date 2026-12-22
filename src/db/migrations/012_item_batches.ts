// Migration 012: batches of an item (batch number, issue date, expiry date), typed on the item
// form. For the shop's information: stock stays per item and is not split by batch. Synced like
// the other business tables; an app version without this table skips its rows.
export const migration012 = `
CREATE TABLE item_batches (
  id           TEXT PRIMARY KEY,
  legacy_id    INTEGER,
  item_id      TEXT NOT NULL REFERENCES items (id),
  batch_no     TEXT,
  issue_date   TEXT,   -- YYYY-MM-DD
  expiry_date  TEXT,   -- YYYY-MM-DD
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_item_batches_item ON item_batches (item_id);
`;
