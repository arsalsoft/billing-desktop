// Migration 006: optional PIN log-in (owner / salesman) and the audit log of changes.
export const migration006 = `
CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  legacy_id   INTEGER,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('owner', 'salesman')),
  pin_salt    TEXT NOT NULL,
  pin_hash    TEXT NOT NULL,            -- scrypt of the PIN; the PIN itself is never stored
  active      INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);

-- Every edit, delete, restore and settings change: who, when, and the changed values.
CREATE TABLE audit_log (
  id          TEXT PRIMARY KEY,
  legacy_id   INTEGER,
  at          TEXT NOT NULL,            -- ISO time
  user_id     TEXT,                     -- null when nobody is logged in (no PINs set up)
  user_name   TEXT NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('edit', 'delete', 'restore', 'settings')),
  table_name  TEXT NOT NULL,
  row_id      TEXT NOT NULL,
  summary     TEXT,
  before_json TEXT,
  after_json  TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_audit_at ON audit_log (at);
`;
