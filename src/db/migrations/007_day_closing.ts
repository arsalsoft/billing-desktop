// Migration 007: closing the day (cash counted against cash expected).
export const migration007 = `
CREATE TABLE day_closings (
  id               TEXT PRIMARY KEY,
  legacy_id        INTEGER,
  closing_date     TEXT NOT NULL,        -- the shop day (YYYY-MM-DD)
  expected_paise   INTEGER NOT NULL,     -- cash in - cash out - cash expenses that day
  counted_paise    INTEGER NOT NULL,     -- what was counted in the drawer
  difference_paise INTEGER NOT NULL,     -- counted - expected (minus = short)
  note             TEXT,
  user_name        TEXT NOT NULL,
  closed_at        TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_day_closings_date ON day_closings (closing_date);
`;
