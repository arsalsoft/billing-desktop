import type { HomeSummary } from '../../shared/api-types';
import type { Db } from '../open';
import { dateRange, stockSummary } from './reports';

const TOP = 3;

/** Days between two ISO dates, both counted. */
const spanDays = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;

/** Percent change from prev to now, one decimal; null when there is nothing to compare with. */
export function changePct(now: number, prev: number | null): number | null {
  if (prev === null || prev === 0) return null;
  return Math.round(((now - prev) / Math.abs(prev)) * 1000) / 10;
}

/**
 * Everything the Home screen shows. from / to = the chosen period (null = all dates);
 * prevFrom / prevTo = the period before it, for the sales change (null = none).
 */
export function homeSummary(
  db: Db,
  p: { today: string; from: string | null; to: string | null; prevFrom: string | null; prevTo: string | null },
): HomeSummary {
  const live = `t.deleted_at IS NULL`;
  const inPeriod = `(@from IS NULL OR t.txn_date >= @from) AND (@to IS NULL OR t.txn_date <= @to)`;
  const range = { from: p.from, to: p.to };

  // Today strip
  const today = db
    .prepare(
      `SELECT COUNT(CASE WHEN t.txn_type = 'sale' THEN 1 END) AS bills,
              COALESCE(SUM(CASE WHEN t.txn_type = 'sale' THEN t.total_paise END), 0) AS sales,
              COALESCE(SUM(CASE WHEN t.txn_type IN ('sale', 'payment_in') THEN t.paid_paise END), 0) AS received
       FROM transactions t WHERE ${live} AND t.txn_date = ?`,
    )
    .get(p.today) as { bills: number; sales: number; received: number };

  // Period totals by type
  const totals = db
    .prepare(
      `SELECT t.txn_type AS type, COUNT(*) AS n, COALESCE(SUM(t.total_paise), 0) AS total
       FROM transactions t WHERE ${live} AND t.txn_type IN ('sale', 'purchase', 'expense') AND ${inPeriod}
       GROUP BY t.txn_type`,
    )
    .all(range) as { type: string; n: number; total: number }[];
  const of = (type: string) => totals.find((x) => x.type === type) ?? { n: 0, total: 0 };
  const prevSales =
    p.prevFrom && p.prevTo
      ? (db
          .prepare(`SELECT COALESCE(SUM(t.total_paise), 0) AS s FROM transactions t WHERE ${live} AND t.txn_type = 'sale' AND t.txn_date BETWEEN ? AND ?`)
          .get(p.prevFrom, p.prevTo) as { s: number }).s
      : null;

  // Small charts: by day, or by month when the period is long (or all dates)
  const span = p.from && p.to ? { from: p.from, to: p.to } : (() => {
    const r = dateRange(db);
    return { from: p.from ?? r.from ?? p.today, to: p.to ?? r.to ?? p.today };
  })();
  const byMonth = spanDays(span.from, span.to) > 92;
  const bucket = byMonth ? `substr(t.txn_date, 1, 7)` : `t.txn_date`;
  const series = (type: string) =>
    db
      .prepare(
        `SELECT ${bucket} AS k, SUM(t.total_paise) AS v FROM transactions t
         WHERE ${live} AND t.txn_type = @type AND ${inPeriod} GROUP BY k ORDER BY k`,
      )
      .all({ ...range, type }) as { k: string; v: number }[];

  // Parties: positive balance = to receive, negative = to pay
  const side = (sign: '>' | '<') => {
    const sum = db
      .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(current_balance_paise), 0) AS s FROM parties WHERE deleted_at IS NULL AND current_balance_paise ${sign} 0`)
      .get() as { n: number; s: number };
    const top = db
      .prepare(
        `SELECT id, name, ABS(current_balance_paise) AS amountPaise FROM parties
         WHERE deleted_at IS NULL AND current_balance_paise ${sign} 0
         ORDER BY ABS(current_balance_paise) DESC, name LIMIT ${TOP}`,
      )
      .all() as { id: string; name: string; amountPaise: number }[];
    return { totalPaise: Math.abs(sum.s), count: sum.n, top, more: Math.max(0, sum.n - TOP) };
  };

  // Low stock: stock at or below the minimum (as the shop knows it)
  const low = db
    .prepare(`SELECT COUNT(*) AS n FROM items WHERE deleted_at IS NULL AND stock_qty_milli <= min_stock_qty_milli`)
    .get() as { n: number };
  const lowTop = db
    .prepare(
      `SELECT i.id, i.name, i.stock_qty_milli AS stockMilli, i.min_stock_qty_milli AS minStockMilli, u.short_name AS unitShort
       FROM items i LEFT JOIN units u ON u.id = i.base_unit_id
       WHERE i.deleted_at IS NULL AND i.stock_qty_milli <= i.min_stock_qty_milli
       ORDER BY (i.stock_qty_milli - i.min_stock_qty_milli), i.name COLLATE NOCASE LIMIT ${TOP}`,
    )
    .all() as HomeSummary['lowStock']['top'];

  // Money by payment type, all dates: opening + in - out - expenses (as Records "Net").
  // Entries without a payment type count as cash.
  const types = db
    .prepare(`SELECT id, name, kind, opening_balance_paise AS opening FROM payment_types WHERE deleted_at IS NULL ORDER BY (kind <> 'cash'), legacy_id IS NULL, legacy_id, name`)
    .all() as { id: string; name: string; kind: string; opening: number }[];
  const flows = db
    .prepare(
      `SELECT t.payment_type_id AS id, SUM(CASE
           WHEN t.txn_type IN ('sale', 'payment_in', 'purchase_return') THEN t.paid_paise
           WHEN t.txn_type IN ('purchase', 'payment_out', 'sale_return') THEN -t.paid_paise
           WHEN t.txn_type = 'expense' THEN -t.total_paise
           ELSE 0 END) AS net
       FROM transactions t WHERE ${live} GROUP BY t.payment_type_id`,
    )
    .all() as { id: string | null; net: number }[];
  const cashId = types.find((t) => t.kind === 'cash')?.id ?? null;
  const net = new Map<string | null, number>();
  for (const f of flows) {
    const id = f.id !== null && types.some((t) => t.id === f.id) ? f.id : cashId;
    net.set(id, (net.get(id) ?? 0) + f.net);
  }
  const money = types.map((t) => ({ id: t.id, name: t.name, kind: t.kind, amountPaise: t.opening + (net.get(t.id) ?? 0) }));

  return {
    today: { date: p.today, salesPaise: today.sales, bills: today.bills, receivedPaise: today.received },
    sales: {
      totalPaise: of('sale').total,
      count: of('sale').n,
      prevTotalPaise: prevSales,
      changePct: changePct(of('sale').total, prevSales),
      series: series('sale'),
      byMonth,
    },
    expenses: { totalPaise: of('expense').total, count: of('expense').n, series: series('expense'), byMonth },
    purchases: { totalPaise: of('purchase').total, count: of('purchase').n },
    receive: side('>'),
    pay: side('<'),
    stockValuePaise: stockSummary(db).totalValuePaise,
    lowStock: { count: low.n, top: lowTop },
    cashInHandPaise: money.filter((m) => m.kind === 'cash').reduce((a, m) => a + m.amountPaise, 0),
    money,
  };
}
