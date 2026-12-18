// Migration 003: Google Drive backup and sync (all local-only tables).
export const migration003 = `
-- When this change was written to its human day sheet (NULL = not yet / not needed).
ALTER TABLE sync_outbox ADD COLUMN day_sheet_at TEXT;
CREATE INDEX idx_sync_outbox_day_sheet ON sync_outbox (sent_at, day_sheet_at);

-- Ids of the files this app made in Drive, so it never searches Drive by name.
-- Keys: root, sync_folder, sync_sheet, year:2026, month:2026-12, day:2026-12-18, daysheet:2026-12-18
CREATE TABLE sync_files (
  key         TEXT PRIMARY KEY,
  file_id     TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

-- Small sync settings: last row read, linked account, row counts of day sheet tabs, ...
CREATE TABLE sync_state (
  key    TEXT PRIMARY KEY,
  value  TEXT
);

-- Versions that lost when two devices changed the same row. Nothing is silently lost.
CREATE TABLE sync_conflicts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name       TEXT NOT NULL,
  row_id           TEXT NOT NULL,
  kept_device_id   TEXT,
  kept_version     INTEGER,
  kept_updated_at  TEXT,
  lost_device_id   TEXT,
  lost_version     INTEGER,
  lost_updated_at  TEXT,
  lost_payload     TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  resolved_at      TEXT
);

-- Parts of a big change read so far, until all parts are in.
CREATE TABLE sync_parts (
  device_id   TEXT NOT NULL,
  change_id   TEXT NOT NULL,
  part_no     INTEGER NOT NULL,
  part_count  INTEGER NOT NULL,
  chunk       TEXT NOT NULL,
  PRIMARY KEY (device_id, change_id, part_no)
);
`;
