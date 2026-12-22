// Records: every entry in a date range in one list (bills, payments, expenses, stock
// adjustments, opening balances), with filters, search and totals.
import type { EntryItem } from '../../shared/api-types';
import type { Db } from '../open';
import { likeArg } from './common';
import { itemsOf } from './entry-items';

export type RecordKind =
  | 'sale' | 'sale_return' | 'purchase' | 'purchase_return' | 'payment_in' | 'payment_out' | 'expense' | 'stock' | 'opening'
  /** estimate, sale order, purchase order, delivery challan (no money, no stock) */
  | 'document'
  /** cash added or removed, transfers between cash, cheque and bank accounts */
  | 'money';

export const RECORD_KIND_LABELS: Record<RecordKind, string> = {
  sale: 'Sale',
  sale_return: 'Sale return',
  purchase: 'Purchase',
  purchase_return: 'Purchase return',
  payment_in: 'Money received',
  payment_out: 'Money paid',
  expense: 'Expense',
  stock: 'Stock adjustment',
  opening: 'Opening balance',
  document: 'Estimate / order / challan',
  money: 'Cash / bank',
};

export interface RecordFilter {
  from?: string | null;
  to?: string | null;
  kinds?: RecordKind[];
  partyId?: string | null;
  itemId?: string | null;
  paymentTypeId?: string | null;
  /** Expenses of this category only */
  expenseCategoryId?: string | null;
  status?: 'paid' | 'partial' | 'unpaid' | null;
  includeDeleted?: boolean;
  search?: string | null;
  oldestFirst?: boolean;
  /** Rows to return (totals always cover everything filtered). Default: all. */
  limit?: number;
}

export interface RecordRow {
  id: string;
  source: 'txn' | 'adjustment' | 'move';
  kind: RecordKind;
  /** Underlying entry type, e.g. 'sale', 'opening_stock'. */
  type: string;
  date: string;
  timeSeconds: number | null;
  number: string | null;
  party: string | null;
  amountPaise: number;
  /** Received (sales) or paid (purchases, payments, expenses). */
  paidPaise: number;
  /** Still due on a bill (sales, purchases, opening balances); 0 for the rest. */
  balancePaise: number;
  paymentType: string | null;
  status: string | null;
  note: string | null;
  deleted: boolean;
  /** For opening the entry: the party (bills, payments, opening balances) or item (stock). */
  partyId: string | null;
  itemId: string | null;
  /** What was on the bill (bills, returns and documents; empty for the rest) */
  items: EntryItem[];
}

export interface RecordTotals {
  count: number;
  salesPaise: number;
  purchasesPaise: number;
  moneyInPaise: number;
  moneyOutPaise: number;
  expensesPaise: number;
  netPaise: number;
}

export interface RecordList {
  rows: RecordRow[];
  totals: RecordTotals;
  ms: number;
}

const HAS_ITEMS = new Set<RecordKind>(['sale', 'sale_return', 'purchase', 'purchase_return', 'document']);

const KIND_SQL = `CASE
  WHEN t.txn_type = 'party_opening_balance' THEN 'opening'
  WHEN t.txn_type IN ('estimate', 'sale_order', 'purchase_order', 'delivery_challan') THEN 'document'
  ELSE t.txn_type END`;

/** Bills: total - paid on the bill - linked payments. */
const DUE_SQL = `CASE WHEN t.txn_type IN ('sale', 'purchase', 'party_opening_balance') THEN
  t.total_paise - t.paid_paise - (SELECT COALESCE(SUM(pl.amount_paise), 0) FROM payment_links pl WHERE pl.bill_id = t.id AND pl.deleted_at IS NULL)
  ELSE 0 END`;

export function listRecords(db: Db, f: RecordFilter = {}): RecordList {
  const t0 = performance.now();
  const kinds = f.kinds?.length ? f.kinds : null;
  const wantTxns = !kinds || kinds.some((k) => k !== 'stock' && k !== 'money');
  const wantMoves = (!kinds || kinds.includes('money')) && !f.expenseCategoryId;
  const wantAdj = (!kinds || kinds.includes('stock') || kinds.includes('opening')) && !f.expenseCategoryId;
  const params = {
    from: f.from ?? null,
    to: f.to ?? null,
    party: f.partyId ?? null,
    item: f.itemId ?? null,
    pay: f.paymentTypeId ?? null,
    category: f.expenseCategoryId ?? null,
    status: f.status ?? null,
    deleted: f.includeDeleted ? 1 : 0,
    like: f.search?.trim() ? likeArg(f.search.trim()) : null,
  };
  const kindList = kinds ? kinds.map((k) => `'${k.replace(/[^a-z_]/g, '')}'`).join(',') : null;

  const parts: string[] = [];
  if (wantTxns) {
    parts.push(`
      SELECT t.id, 'txn' AS source, ${KIND_SQL} AS kind, t.txn_type AS type, t.txn_date AS date, t.txn_time_seconds AS timeSeconds,
             t.ref_number AS number,
             COALESCE(t.party_display_name, p.name, c.name) AS party,
             t.total_paise AS amountPaise, t.paid_paise AS paidPaise, ${DUE_SQL} AS balancePaise,
             pt.name AS paymentType,
             CASE WHEN t.txn_type IN ('sale', 'purchase') THEN t.payment_status ELSE NULL END AS status,
             t.description AS note, (t.deleted_at IS NOT NULL) AS deleted, t.party_id AS partyId, NULL AS itemId, t.created_at AS created
      FROM transactions t
      LEFT JOIN parties p ON p.id = t.party_id
      LEFT JOIN expense_categories c ON c.id = t.expense_category_id
      LEFT JOIN payment_types pt ON pt.id = t.payment_type_id
      WHERE (@deleted = 1 OR t.deleted_at IS NULL)
        AND (@from IS NULL OR t.txn_date >= @from) AND (@to IS NULL OR t.txn_date <= @to)
        ${kindList ? `AND ${KIND_SQL} IN (${kindList})` : ''}
        AND (@party IS NULL OR t.party_id = @party)
        AND (@pay IS NULL OR t.payment_type_id = @pay)
        AND (@category IS NULL OR t.expense_category_id = @category)
        AND (@status IS NULL OR (t.txn_type IN ('sale', 'purchase') AND t.payment_status = @status))
        AND (@item IS NULL OR EXISTS (SELECT 1 FROM transaction_lines l WHERE l.transaction_id = t.id AND l.item_id = @item AND l.deleted_at IS NULL))
        AND (@like IS NULL OR t.ref_number LIKE @like ESCAPE '\\' OR t.description LIKE @like ESCAPE '\\'
             OR t.party_display_name LIKE @like ESCAPE '\\' OR p.name LIKE @like ESCAPE '\\' OR c.name LIKE @like ESCAPE '\\'
             OR EXISTS (SELECT 1 FROM transaction_lines l LEFT JOIN items i ON i.id = l.item_id
                        WHERE l.transaction_id = t.id AND l.deleted_at IS NULL AND COALESCE(i.name, l.description) LIKE @like ESCAPE '\\'))`);
  }
  if (wantAdj) {
    const adjKinds = kinds ? [kinds.includes('stock') ? `'add','reduce'` : '', kinds.includes('opening') ? `'opening_stock'` : ''].filter(Boolean).join(',') : null;
    parts.push(`
      SELECT a.id, 'adjustment' AS source, CASE a.adjustment_type WHEN 'opening_stock' THEN 'opening' ELSE 'stock' END AS kind,
             a.adjustment_type AS type, a.adjustment_date AS date, NULL AS timeSeconds, NULL AS number, i.name AS party,
             ROUND(a.quantity_milli * a.price_paise / 1000.0) AS amountPaise, 0 AS paidPaise, 0 AS balancePaise, NULL AS paymentType, NULL AS status,
             (CASE a.adjustment_type WHEN 'reduce' THEN '-' ELSE '+' END) || printf('%.2f', a.quantity_milli / 1000.0)
               || COALESCE(' ' || u.short_name, '') || COALESCE(' · ' || a.description, '') AS note,
             (a.deleted_at IS NOT NULL) AS deleted, NULL AS partyId, a.item_id AS itemId, a.created_at AS created
      FROM stock_adjustments a JOIN items i ON i.id = a.item_id LEFT JOIN units u ON u.id = a.unit_id
      WHERE (@deleted = 1 OR a.deleted_at IS NULL)
        AND (@from IS NULL OR a.adjustment_date >= @from) AND (@to IS NULL OR a.adjustment_date <= @to)
        ${adjKinds ? `AND a.adjustment_type IN (${adjKinds})` : ''}
        AND @party IS NULL AND @pay IS NULL AND @status IS NULL
        AND (@item IS NULL OR a.item_id = @item)
        AND (@like IS NULL OR i.name LIKE @like ESCAPE '\\' OR a.description LIKE @like ESCAPE '\\')`);
  }
  if (wantMoves) {
    parts.push(`
      SELECT m.id, 'move' AS source, 'money' AS kind, m.move_type AS type, m.move_date AS date, NULL AS timeSeconds, NULL AS number,
             CASE m.move_type WHEN 'add' THEN 'Added to ' || tt.name WHEN 'reduce' THEN 'Taken from ' || ft.name
               ELSE ft.name || ' to ' || tt.name END AS party,
             m.amount_paise AS amountPaise, m.amount_paise AS paidPaise, 0 AS balancePaise, COALESCE(tt.name, ft.name) AS paymentType,
             NULL AS status, m.reason AS note, (m.deleted_at IS NOT NULL) AS deleted, NULL AS partyId, NULL AS itemId, m.created_at AS created
      FROM money_moves m LEFT JOIN payment_types ft ON ft.id = m.from_type_id LEFT JOIN payment_types tt ON tt.id = m.to_type_id
      WHERE (@deleted = 1 OR m.deleted_at IS NULL)
        AND (@from IS NULL OR m.move_date >= @from) AND (@to IS NULL OR m.move_date <= @to)
        AND @party IS NULL AND @item IS NULL AND @status IS NULL
        AND (@pay IS NULL OR m.from_type_id = @pay OR m.to_type_id = @pay)
        AND (@like IS NULL OR m.reason LIKE @like ESCAPE '\\' OR ft.name LIKE @like ESCAPE '\\' OR tt.name LIKE @like ESCAPE '\\')`);
  }
  if (parts.length === 0) return { rows: [], totals: emptyTotals(), ms: 0 };
  const dir = f.oldestFirst ? 'ASC' : 'DESC';
  const all = db
    .prepare(`SELECT * FROM (${parts.join(' UNION ALL ')}) ORDER BY date ${dir}, COALESCE(timeSeconds, 0) ${dir}, created ${dir}`)
    .all(params) as (Omit<RecordRow, 'deleted' | 'items'> & { deleted: number; created: string })[];

  const totals = emptyTotals();
  const rows: RecordRow[] = [];
  for (const r of all) {
    const row: RecordRow = { ...r, deleted: r.deleted === 1, amountPaise: Math.round(r.amountPaise), items: [] };
    delete (row as { created?: string }).created;
    if (!row.deleted) addToTotals(totals, row);
    if (f.limit === undefined || rows.length < f.limit) rows.push(row);
  }
  totals.netPaise = totals.moneyInPaise - totals.moneyOutPaise - totals.expensesPaise;
  const items = itemsOf(db, rows.filter((r) => r.source === 'txn' && HAS_ITEMS.has(r.kind)).map((r) => r.id));
  for (const r of rows) r.items = items.get(r.id) ?? [];
  return { rows, totals, ms: Math.round(performance.now() - t0) };
}

function emptyTotals(): RecordTotals {
  return { count: 0, salesPaise: 0, purchasesPaise: 0, moneyInPaise: 0, moneyOutPaise: 0, expensesPaise: 0, netPaise: 0 };
}

/** Sales and purchases at bill total; money in / out as paid; expenses apart. */
function addToTotals(t: RecordTotals, r: RecordRow): void {
  t.count++;
  if (r.kind === 'sale') {
    t.salesPaise += r.amountPaise;
    t.moneyInPaise += r.paidPaise;
  } else if (r.kind === 'purchase') {
    t.purchasesPaise += r.amountPaise;
    t.moneyOutPaise += r.paidPaise;
  } else if (r.kind === 'payment_in') t.moneyInPaise += r.paidPaise;
  else if (r.kind === 'payment_out') t.moneyOutPaise += r.paidPaise;
  else if (r.kind === 'expense') t.expensesPaise += r.amountPaise;
  else if (r.kind === 'sale_return') t.moneyOutPaise += r.paidPaise;
  else if (r.kind === 'purchase_return') t.moneyInPaise += r.paidPaise;
  // cash added / removed; a transfer stays inside the shop (no change to the total)
  else if (r.kind === 'money' && r.type === 'add') t.moneyInPaise += r.paidPaise;
  else if (r.kind === 'money' && r.type === 'reduce') t.moneyOutPaise += r.paidPaise;
}
