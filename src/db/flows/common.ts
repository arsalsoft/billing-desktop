import { paymentStatus } from '../../shared/bill-math';
import type { DataService, Row, WriteOptions } from '../data-service';
import { refreshItemStock, refreshPartyBalance } from '../ledger';
import type { Db } from '../open';

/** A message the screen shows as is. */
export class FlowError extends Error {}

/** Checks an edit is based on the latest saved copy. */
export function checkVersion(row: Row, version: number | undefined, what: string): void {
  if (row.deleted_at) throw new FlowError(`This ${what} was deleted. Restore it first.`);
  if (version !== row.version) {
    throw new FlowError(`This ${what} was changed somewhere else. Close it and open it again.`);
  }
}

/** Sum of live links against a bill (optionally leaving one payment out). */
export function linkedTotal(db: Db, billId: string, exceptPaymentId?: string): number {
  return (
    db
      .prepare(
        `SELECT COALESCE(SUM(amount_paise), 0) AS s FROM payment_links
         WHERE bill_id = ? AND deleted_at IS NULL AND payment_id IS NOT ?`,
      )
      .get(billId, exceptPaymentId ?? null) as { s: number }
  ).s;
}

/** Keeps transactions.payment_status in line with what is still due. */
export function refreshBillStatus(db: Db, ds: DataService, billId: string, opts?: WriteOptions): void {
  const bill = ds.get('transactions', billId);
  if (!bill || bill.deleted_at) return;
  const due = (bill.total_paise as number) - (bill.paid_paise as number) - linkedTotal(db, billId);
  const status = paymentStatus(bill.total_paise as number, due);
  if (bill.payment_status !== status) ds.update('transactions', billId, { payment_status: status }, opts);
}

/** Recomputes cached balances and stock after a change. */
export function refreshAll(
  db: Db,
  ds: DataService,
  partyIds: (string | null | undefined)[],
  itemIds: (string | null | undefined)[],
): void {
  for (const p of new Set(partyIds.filter(Boolean) as string[])) refreshPartyBalance(db, ds, p);
  for (const i of new Set(itemIds.filter(Boolean) as string[])) refreshItemStock(db, ds, i);
}

export const clean = (s: string | null | undefined): string | null => {
  const t = (s ?? '').trim();
  return t === '' ? null : t;
};

export function requireDate(d: string, what = 'date'): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new FlowError(`Enter a valid ${what}.`);
  return d;
}
