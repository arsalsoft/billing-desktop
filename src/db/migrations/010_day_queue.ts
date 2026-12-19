// Migration 010: changes made on the shop's phones, read from the Sync sheet by the desktop and
// waiting for (or already written to) its Drive day sheets. One row per phone change: a change
// read again (the same device and change id) is never queued, so never written, twice.
// Local table, not synced.
export const migration010 = `
CREATE TABLE sync_day_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  change_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload TEXT NOT NULL,
  queued_at TEXT NOT NULL,
  day_sheet_at TEXT,
  UNIQUE (device_id, change_id)
);
CREATE INDEX idx_sync_day_queue_waiting ON sync_day_queue (day_sheet_at);
`;
