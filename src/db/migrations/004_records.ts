// Migration 004: expenses get a category; indexes for the Records screen.
export const migration004 = `
ALTER TABLE transactions ADD COLUMN expense_category_id TEXT REFERENCES expense_categories (id);
CREATE INDEX idx_transactions_date_type ON transactions (txn_date, txn_type);
CREATE INDEX idx_stock_adjustments_date ON stock_adjustments (adjustment_date);
`;
