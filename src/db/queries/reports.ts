import type { Dashboard, DayBook, PartyBalances, SalesByDay, StockSummary } from '../../shared/api-types';
import type { Db } from '../open';
import { linkedSql, partyNameSql } from './common';
import { listItems } from './items';
import { listParties } from './parties';

export function dashboard(db: Db, today: string): Dashboard {
  const sales = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total_paise), 0) AS total FROM transactions
       WHERE txn_type = 'sale' AND txn_date = ? AND deleted_at IS NULL`,
    )
    .get(today) as { n: number; total: number };
  // Money received today: paid on today's sales + payments received today.
  const received = db
    .prepare(
      `SELECT COALESCE(SUM(paid_paise), 0) AS r FROM transactions
       WHERE txn_type IN ('sale', 'payment_in') AND txn_date = ? AND deleted_at IS NULL`,
    )
    .get(today) as { r: number };
  const toCollect = db
    .prepare(`SELECT COALESCE(SUM(current_balance_paise), 0) AS c FROM parties WHERE deleted_at IS NULL AND current_balance_paise > 0`)
    .get() as { c: number };
  const top = db
    .prepare(
      `SELECT p.id, p.name, p.phone, p.current_balance_paise AS balancePaise,
              (SELECT days FROM payment_terms pt WHERE pt.id = p.payment_term_id) AS paymentTermDays
       FROM parties p WHERE p.deleted_at IS NULL AND p.current_balance_paise > 0
       ORDER BY p.current_balance_paise DESC LIMIT 10`,
    )
    .all() as Dashboard['topToCollect'];
  return {
    today,
    salesCount: sales.n,
    salesTotalPaise: sales.total,
    receivedTodayPaise: received.r,
    toCollectPaise: toCollect.c,
    topToCollect: top,
    lowStock: listItems(db, { lowOnly: true }),
  };
}

/** Sales per day. received = paid on the bill + payments linked to it. */
export function salesByDay(db: Db, from: string, to: string, type: 'sale' | 'purchase' = 'sale'): SalesByDay {
  const rows = db
    .prepare(
      `SELECT t.txn_date AS date, COUNT(*) AS count, SUM(t.total_paise) AS totalPaise,
              SUM(t.paid_paise + ${linkedSql('t')}) AS receivedPaise
       FROM transactions t
       WHERE t.txn_type = ? AND t.deleted_at IS NULL AND t.txn_date BETWEEN ? AND ?
       GROUP BY t.txn_date ORDER BY t.txn_date`,
    )
    .all(type, from, to) as { date: string; count: number; totalPaise: number; receivedPaise: number }[];
  const out = rows.map((r) => ({ ...r, unpaidPaise: r.totalPaise - r.receivedPaise }));
  const totals = out.reduce(
    (a, r) => ({
      count: a.count + r.count,
      totalPaise: a.totalPaise + r.totalPaise,
      receivedPaise: a.receivedPaise + r.receivedPaise,
      unpaidPaise: a.unpaidPaise + r.unpaidPaise,
    }),
    { count: 0, totalPaise: 0, receivedPaise: 0, unpaidPaise: 0 },
  );
  return { rows: out, totals };
}

export function partyBalances(db: Db): PartyBalances {
  const rows = listParties(db, { sort: 'balance' }).filter((p) => p.balancePaise !== 0);
  const toCollect = rows.filter((r) => r.balancePaise > 0).reduce((a, r) => a + r.balancePaise, 0);
  const toPay = rows.filter((r) => r.balancePaise < 0).reduce((a, r) => a - r.balancePaise, 0);
  return { rows, toCollectPaise: toCollect, toPayPaise: toPay, netPaise: toCollect - toPay };
}

/** Stock quantity and its value at purchase price. */
export function stockSummary(db: Db): StockSummary {
  const rows = (
    db
      .prepare(
        `SELECT i.id, i.name, u.short_name AS unitShort, i.stock_qty_milli AS stockMilli,
                i.purchase_price_paise AS purchasePricePaise
         FROM items i LEFT JOIN units u ON u.id = i.base_unit_id
         WHERE i.deleted_at IS NULL ORDER BY i.name COLLATE NOCASE`,
      )
      .all() as Omit<StockSummary['rows'][number], 'valuePaise'>[]
  ).map((r) => ({ ...r, valuePaise: Math.round((r.stockMilli * r.purchasePricePaise) / 1000) }));
  return {
    rows,
    totalQtyMilli: rows.reduce((a, r) => a + r.stockMilli, 0),
    totalValuePaise: rows.reduce((a, r) => a + r.valuePaise, 0),
  };
}

/** Everything entered for one date. */
export function dayBook(db: Db, date: string): DayBook {
  const rows = db
    .prepare(
      `SELECT t.id, t.txn_type AS txnType, t.ref_number AS refNumber,
              COALESCE(t.party_display_name, p.name, c.name, 'Walk-in') AS partyName,
              t.total_paise AS totalPaise, t.paid_paise AS paidPaise, t.balance_paise AS balancePaise,
              t.txn_time_seconds AS timeSeconds
       FROM transactions t LEFT JOIN parties p ON p.id = t.party_id
       LEFT JOIN expense_categories c ON c.id = t.expense_category_id
       WHERE t.txn_date = ? AND t.deleted_at IS NULL
       ORDER BY t.txn_time_seconds, t.created_at`,
    )
    .all(date) as DayBook['rows'];
  const adjustments = db
    .prepare(
      `SELECT a.id, i.name AS itemName, a.adjustment_type AS type, a.quantity_milli AS quantityMilli, a.description
       FROM stock_adjustments a JOIN items i ON i.id = a.item_id
       WHERE a.adjustment_date = ? AND a.deleted_at IS NULL ORDER BY a.created_at`,
    )
    .all(date) as DayBook['adjustments'];
  const totalsByType: DayBook['totalsByType'] = {};
  for (const r of rows) {
    const t = (totalsByType[r.txnType] ??= { count: 0, totalPaise: 0, paidPaise: 0 });
    t.count++;
    t.totalPaise += r.totalPaise;
    t.paidPaise += r.paidPaise;
  }
  return { date, rows, adjustments, totalsByType };
}

/** First and last date with any entry (for "full range" reports). */
export function dateRange(db: Db): { from: string | null; to: string | null } {
  return db
    .prepare(`SELECT MIN(txn_date) AS "from", MAX(txn_date) AS "to" FROM transactions WHERE deleted_at IS NULL`)
    .get() as { from: string | null; to: string | null };
}
