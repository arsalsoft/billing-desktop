// Closing the day: the cash the day should have left in the drawer against what is counted.
import type { DataService } from '../data-service';
import type { Db } from '../open';
import { moneyRows } from '../reports/business';
import { nowIso } from '../time';
import { FlowError, clean, requireDate } from './common';

export interface DaySummary {
  date: string;
  sales: { count: number; totalPaise: number; cashPaise: number; otherPaidPaise: number; creditPaise: number };
  paymentsIn: { count: number; totalPaise: number; cashPaise: number };
  paymentsOut: { count: number; totalPaise: number; cashPaise: number };
  purchases: { count: number; totalPaise: number; cashPaise: number };
  expenses: { count: number; totalPaise: number; cashPaise: number };
  returns: { cashInPaise: number; cashOutPaise: number };
  moves: { cashInPaise: number; cashOutPaise: number };
  cashInPaise: number;
  cashOutPaise: number;
  /** Cash already in the drawer when the day started (typed when closing; 0 if none) */
  openingPaise: number;
  /** opening cash + cash in - cash out (cash expenses included in out): what the drawer should hold */
  expectedPaise: number;
  /** The last count before this day, as a suggestion for the opening cash */
  lastCountedPaise: number | null;
  closing: { openingPaise: number; countedPaise: number; differencePaise: number; note: string | null; userName: string; closedAt: string } | null;
}

/** Everything the day did, and the cash it should have left (Cash payment type; none = cash). */
export function daySummary(db: Db, date: string, openingPaise?: number): DaySummary {
  const types = db.prepare(`SELECT id, kind FROM payment_types WHERE deleted_at IS NULL`).all() as { id: string; kind: string }[];
  const isCash = (id: string | null) => {
    const t = id ? types.find((x) => x.id === id) : undefined;
    return !t ? true : t.kind === 'cash';
  };
  const entries = db
    .prepare(
      `SELECT txn_type AS type, total_paise AS total, paid_paise AS paid, balance_paise AS balance, payment_type_id AS pt
       FROM transactions WHERE deleted_at IS NULL AND txn_date = ?
         AND txn_type IN ('sale', 'payment_in', 'payment_out', 'purchase', 'expense', 'sale_return', 'purchase_return')`,
    )
    .all(date) as { type: string; total: number; paid: number; balance: number; pt: string | null }[];
  const of = (type: string) => entries.filter((e) => e.type === type);
  const sum = (rows: typeof entries, f: (e: (typeof entries)[number]) => number) => rows.reduce((a, e) => a + f(e), 0);
  const cashPaid = (rows: typeof entries) => sum(rows.filter((e) => isCash(e.pt)), (e) => e.paid);
  const sales = of('sale');
  const expenses = of('expense');
  const moves = moneyRows(db).filter((r) => r.date === date && (r.type === 'move_in' || r.type === 'move_out') && isCash(r.paymentTypeId));
  const s: DaySummary = {
    date,
    sales: {
      count: sales.length,
      totalPaise: sum(sales, (e) => e.total),
      cashPaise: cashPaid(sales),
      otherPaidPaise: sum(sales.filter((e) => !isCash(e.pt)), (e) => e.paid),
      creditPaise: sum(sales, (e) => Math.max(0, e.balance)),
    },
    paymentsIn: { count: of('payment_in').length, totalPaise: sum(of('payment_in'), (e) => e.paid), cashPaise: cashPaid(of('payment_in')) },
    paymentsOut: { count: of('payment_out').length, totalPaise: sum(of('payment_out'), (e) => e.paid), cashPaise: cashPaid(of('payment_out')) },
    purchases: { count: of('purchase').length, totalPaise: sum(of('purchase'), (e) => e.total), cashPaise: cashPaid(of('purchase')) },
    expenses: { count: expenses.length, totalPaise: sum(expenses, (e) => e.total), cashPaise: sum(expenses.filter((e) => isCash(e.pt)), (e) => e.total) },
    returns: { cashInPaise: cashPaid(of('purchase_return')), cashOutPaise: cashPaid(of('sale_return')) },
    moves: {
      cashInPaise: moves.filter((m) => m.type === 'move_in').reduce((a, m) => a + m.amount, 0),
      cashOutPaise: moves.filter((m) => m.type === 'move_out').reduce((a, m) => a + m.amount, 0),
    },
    cashInPaise: 0,
    cashOutPaise: 0,
    openingPaise: 0,
    expectedPaise: 0,
    lastCountedPaise: null,
    closing: null,
  };
  s.cashInPaise = s.sales.cashPaise + s.paymentsIn.cashPaise + s.returns.cashInPaise + s.moves.cashInPaise;
  s.cashOutPaise = s.paymentsOut.cashPaise + s.purchases.cashPaise + s.expenses.cashPaise + s.returns.cashOutPaise + s.moves.cashOutPaise;
  const c = db
    .prepare(
      `SELECT opening_paise AS openingPaise, counted_paise AS countedPaise, difference_paise AS differencePaise, note, user_name AS userName, closed_at AS closedAt
       FROM day_closings WHERE closing_date = ? AND deleted_at IS NULL ORDER BY closed_at DESC LIMIT 1`,
    )
    .get(date) as DaySummary['closing'] | undefined;
  s.closing = c ?? null;
  // the opening cash: as typed now, else as saved with this day's count, else none
  s.openingPaise = openingPaise ?? c?.openingPaise ?? 0;
  s.expectedPaise = s.openingPaise + s.cashInPaise - s.cashOutPaise;
  s.lastCountedPaise =
    (db.prepare(`SELECT counted_paise AS n FROM day_closings WHERE closing_date < ? AND deleted_at IS NULL ORDER BY closing_date DESC, closed_at DESC LIMIT 1`).get(date) as
      | { n: number }
      | undefined)?.n ?? null;
  return s;
}

/** Saves the count for a day (closing again replaces the earlier count; the audit log keeps it). */
export function closeDay(db: Db, ds: DataService, input: { date: string; countedPaise: number; openingPaise?: number; note?: string | null }): DaySummary {
  return ds.transaction(() => {
    requireDate(input.date);
    if (!Number.isSafeInteger(input.countedPaise) || input.countedPaise < 0) throw new FlowError('Enter the cash counted.');
    const opening = input.openingPaise ?? 0;
    if (!Number.isSafeInteger(opening) || opening < 0) throw new FlowError('Enter the opening cash (0 if none).');
    const s = daySummary(db, input.date, opening);
    const values = {
      closing_date: input.date,
      opening_paise: opening,
      expected_paise: s.expectedPaise,
      counted_paise: input.countedPaise,
      difference_paise: input.countedPaise - s.expectedPaise,
      note: clean(input.note),
      user_name: ds.actor?.name ?? 'Owner',
      closed_at: nowIso(),
    };
    if (values.difference_paise !== 0 && !values.note) throw new FlowError('The count differs: write a short note why (or count again).');
    const existing = db.prepare(`SELECT id FROM day_closings WHERE closing_date = ? AND deleted_at IS NULL`).get(input.date) as { id: string } | undefined;
    if (existing) ds.update('day_closings', existing.id, values);
    else ds.insert('day_closings', values);
    return daySummary(db, input.date);
  });
}
