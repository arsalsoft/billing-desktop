import type { OldPaymentLinkResult } from '../../shared/api-types';
import type { DataService, WriteOptions } from '../data-service';
import type { Db } from '../open';
import { getSetting, SETTING_KEYS } from '../queries/settings';
import { nowIso } from '../time';
import { refreshBillStatus } from './common';
import { setSetting } from './settings';

/**
 * Sets each party's old (imported) payments in against its old (imported) sales:
 * oldest payment first, oldest bill first, until the payment or the bills run out.
 *
 * Only rows with a legacy_id take part, so entries made in this app are never touched.
 * Links change only what a bill shows as still due, never a party balance.
 * Running it again links nothing new (it only uses what is still free on both sides).
 */
export function linkOldPayments(db: Db, ds: DataService, opts: WriteOptions = {}): OldPaymentLinkResult {
  return ds.transaction(() => {
    const parties = db
      .prepare(
        `SELECT DISTINCT party_id AS id FROM transactions
         WHERE txn_type = 'payment_in' AND legacy_id IS NOT NULL AND deleted_at IS NULL AND party_id IS NOT NULL`,
      )
      .all() as { id: string }[];

    const paymentsOf = db.prepare(
      `SELECT t.id, t.paid_paise - (SELECT COALESCE(SUM(amount_paise), 0) FROM payment_links pl
                                    WHERE pl.payment_id = t.id AND pl.deleted_at IS NULL) AS free
       FROM transactions t
       WHERE t.party_id = ? AND t.txn_type = 'payment_in' AND t.legacy_id IS NOT NULL AND t.deleted_at IS NULL
       ORDER BY t.txn_date, t.txn_time_seconds, t.created_at, t.legacy_id`,
    );
    const billsOf = db.prepare(
      `SELECT t.id, t.payment_status AS status,
              t.total_paise - t.paid_paise - (SELECT COALESCE(SUM(amount_paise), 0) FROM payment_links pl
                                              WHERE pl.bill_id = t.id AND pl.deleted_at IS NULL) AS due
       FROM transactions t
       WHERE t.party_id = ? AND t.txn_type = 'sale' AND t.legacy_id IS NOT NULL AND t.deleted_at IS NULL
       ORDER BY t.txn_date, t.txn_time_seconds, t.created_at, t.legacy_id`,
    );
    const statusOf = db.prepare(`SELECT payment_status FROM transactions WHERE id = ?`);

    let linksAdded = 0;
    let amount = 0;
    let billsChanged = 0;
    for (const party of parties) {
      const payments = (paymentsOf.all(party.id) as { id: string; free: number }[]).filter((p) => p.free > 0);
      const bills = (billsOf.all(party.id) as { id: string; status: string; due: number }[]).filter((b) => b.due > 0);
      let bi = 0;
      const touched = new Map<string, string>(); // bill id -> status before
      for (const pay of payments) {
        let free = pay.free;
        while (free > 0 && bi < bills.length) {
          const bill = bills[bi];
          const take = Math.min(free, bill.due);
          ds.insert('payment_links', { payment_id: pay.id, bill_id: bill.id, amount_paise: take }, opts);
          linksAdded++;
          amount += take;
          free -= take;
          bill.due -= take;
          if (!touched.has(bill.id)) touched.set(bill.id, bill.status);
          if (bill.due === 0) bi++;
        }
        if (bi >= bills.length) break;
      }
      for (const [billId, before] of touched) {
        refreshBillStatus(db, ds, billId, opts);
        if ((statusOf.get(billId) as { payment_status: string }).payment_status !== before) billsChanged++;
      }
    }
    const ranAt = nowIso();
    setSetting(db, ds, SETTING_KEYS.oldPaymentsLinkedAt, ranAt, opts);
    return { billsChanged, linksAdded, amountLinkedPaise: amount, ranAt };
  });
}

/** Runs linkOldPayments once for a database with imported payments (e.g. at start-up). */
export function linkOldPaymentsOnce(db: Db, ds: DataService): OldPaymentLinkResult | null {
  if (getSetting(db, SETTING_KEYS.oldPaymentsLinkedAt)) return null;
  const hasOld = db
    .prepare(`SELECT 1 FROM transactions WHERE legacy_id IS NOT NULL AND txn_type = 'payment_in' LIMIT 1`)
    .get();
  if (!hasOld) return null;
  return linkOldPayments(db, ds);
}
