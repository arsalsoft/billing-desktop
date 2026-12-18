import type { Db } from '../open';

export interface ExpenseDetail {
  id: string;
  version: number;
  categoryId: string | null;
  categoryName: string | null;
  amountPaise: number;
  paymentTypeId: string | null;
  txnDate: string;
  txnTimeSeconds: number | null;
  description: string | null;
  deleted: boolean;
}

export function getExpense(db: Db, id: string): ExpenseDetail | undefined {
  const t = db
    .prepare(`SELECT t.*, c.name AS cat FROM transactions t LEFT JOIN expense_categories c ON c.id = t.expense_category_id WHERE t.id = ? AND t.txn_type = 'expense'`)
    .get(id) as Record<string, any> | undefined;
  if (!t) return undefined;
  return {
    id: t.id,
    version: t.version,
    categoryId: t.expense_category_id,
    categoryName: t.cat,
    amountPaise: t.total_paise,
    paymentTypeId: t.payment_type_id,
    txnDate: t.txn_date,
    txnTimeSeconds: t.txn_time_seconds,
    description: t.description,
    deleted: t.deleted_at !== null,
  };
}

export function expenseCategories(db: Db): { id: string; name: string }[] {
  return db.prepare(`SELECT id, name FROM expense_categories WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE`).all() as { id: string; name: string }[];
}

/** Expenses per category in a date range. */
export function expensesByCategory(db: Db, from: string | null, to: string | null) {
  const rows = db
    .prepare(
      `SELECT COALESCE(c.name, 'No category') AS category, COUNT(*) AS count, SUM(t.total_paise) AS totalPaise
       FROM transactions t LEFT JOIN expense_categories c ON c.id = t.expense_category_id
       WHERE t.txn_type = 'expense' AND t.deleted_at IS NULL
         AND (@from IS NULL OR t.txn_date >= @from) AND (@to IS NULL OR t.txn_date <= @to)
       GROUP BY c.id ORDER BY totalPaise DESC`,
    )
    .all({ from, to }) as { category: string; count: number; totalPaise: number }[];
  return { rows, totalPaise: rows.reduce((a, r) => a + r.totalPaise, 0), count: rows.reduce((a, r) => a + r.count, 0) };
}
