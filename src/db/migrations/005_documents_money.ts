// Migration 005: documents (estimate, orders, delivery challan), returns, cheques and
// money moves (cash added / removed, transfers between cash, cheque and bank accounts).
export const migration005 = `
-- A return: the original bill (optional). A bill made from a document: that document.
ALTER TABLE transactions ADD COLUMN source_txn_id TEXT REFERENCES transactions (id);
-- Estimate, sale order, purchase order, delivery challan: 'open' or 'converted'
ALTER TABLE transactions ADD COLUMN doc_status TEXT;
-- The bill a document became
ALTER TABLE transactions ADD COLUMN converted_to_id TEXT REFERENCES transactions (id);
-- Entries paid by cheque: null (= open), 'deposited' or 'cleared', and on which date
ALTER TABLE transactions ADD COLUMN cheque_status TEXT;
ALTER TABLE transactions ADD COLUMN cheque_status_date TEXT;
CREATE INDEX idx_transactions_source ON transactions (source_txn_id);

-- Money that moves without a party: cash added or removed (with a reason), and transfers
-- between payment types (cash, cheque, bank accounts).
CREATE TABLE money_moves (
  id             TEXT PRIMARY KEY,
  legacy_id      INTEGER,
  move_type      TEXT NOT NULL CHECK (move_type IN ('add', 'reduce', 'transfer')),
  move_date      TEXT NOT NULL,
  amount_paise   INTEGER NOT NULL CHECK (amount_paise > 0),
  from_type_id   TEXT REFERENCES payment_types (id),   -- reduce, transfer
  to_type_id     TEXT REFERENCES payment_types (id),   -- add, transfer
  reason         TEXT,
  source_txn_id  TEXT REFERENCES transactions (id),    -- a cheque deposited into an account
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT,
  device_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_money_moves_date ON money_moves (move_date);
`;
