import type { OldBillsRestoreResult, OldPaymentLinkResult } from '../../shared/api-types';
import type { DataService, Row, WriteOptions } from '../data-service';
import type { Db } from '../open';
import { getSetting, SETTING_KEYS } from '../queries/settings';
import { nowIso } from '../time';
import { refreshBillStatus } from './common';
import { setSetting } from './settings';

/** Rule of the current step. A database linked under an older rule is linked again once. */
export const OLD_PAYMENTS_RULE = 'opening-balance-first-v2';

const ORDER = `t.txn_date, t.txn_time_seconds, t.created_at, t.legacy_id`;

/**
 * Sets each party's old (imported) payments against its old (imported) debts:
 * first the party's opening balance, then its sale bills oldest first;
 * oldest payment first, until the payments or the debts run out.
 *
 * Only rows with a legacy_id take part, so entries made in this app are never touched,
 * and links an app payment made to an old bill are respected.
 * Links change only what a bill shows as still due, never a party balance.
 *
 * The wanted links are worked out from scratch and compared with the links already
 * there between old payments and old bills: only differences are written. So running
 * it twice changes nothing, and a database linked by an older rule is corrected.
 */
export function linkOldPayments(db: Db, ds: DataService, opts: WriteOptions = {}): OldPaymentLinkResult {
  return ds.transaction(() => {
    const parties = db
      .prepare(
        `SELECT DISTINCT party_id AS id FROM transactions
         WHERE txn_type = 'payment_in' AND legacy_id IS NOT NULL AND deleted_at IS NULL AND party_id IS NOT NULL`,
      )
      .all() as { id: string }[];

    // Amounts already taken by links that are not old-payment-to-old-bill (made in this app).
    const paymentsOf = db.prepare(
      `SELECT t.id, t.paid_paise - (SELECT COALESCE(SUM(pl.amount_paise), 0) FROM payment_links pl
                                    JOIN transactions b ON b.id = pl.bill_id
                                    WHERE pl.payment_id = t.id AND pl.deleted_at IS NULL AND b.legacy_id IS NULL) AS free
       FROM transactions t
       WHERE t.party_id = ? AND t.txn_type = 'payment_in' AND t.legacy_id IS NOT NULL AND t.deleted_at IS NULL
       ORDER BY ${ORDER}`,
    );
    const debtsOf = db.prepare(
      `SELECT t.id, t.txn_type AS type,
              t.total_paise - t.paid_paise - (SELECT COALESCE(SUM(pl.amount_paise), 0) FROM payment_links pl
                                              JOIN transactions p ON p.id = pl.payment_id
                                              WHERE pl.bill_id = t.id AND pl.deleted_at IS NULL AND p.legacy_id IS NULL) AS due
       FROM transactions t
       WHERE t.party_id = ? AND t.txn_type IN ('party_opening_balance', 'sale') AND t.legacy_id IS NOT NULL AND t.deleted_at IS NULL
       ORDER BY (t.txn_type = 'party_opening_balance') DESC, ${ORDER}`,
    );
    const existingOf = db.prepare(
      `SELECT pl.* FROM payment_links pl
       JOIN transactions p ON p.id = pl.payment_id JOIN transactions b ON b.id = pl.bill_id
       WHERE p.party_id = ? AND pl.deleted_at IS NULL AND p.legacy_id IS NOT NULL AND b.legacy_id IS NOT NULL
         AND p.txn_type = 'payment_in'`,
    );
    const statusOf = db.prepare(`SELECT payment_status FROM transactions WHERE id = ?`);

    let linksAdded = 0;
    let amount = 0;
    let billsChanged = 0;
    for (const party of parties) {
      const payments = (paymentsOf.all(party.id) as { id: string; free: number }[]).filter((p) => p.free > 0);
      const debts = (debtsOf.all(party.id) as { id: string; type: string; due: number }[]).filter((b) => b.due > 0);

      // Wanted links: payment|bill -> amount
      const wanted = new Map<string, number>();
      let bi = 0;
      for (const pay of payments) {
        let free = pay.free;
        while (free > 0 && bi < debts.length) {
          const debt = debts[bi];
          const take = Math.min(free, debt.due);
          const k = `${pay.id}|${debt.id}`;
          wanted.set(k, (wanted.get(k) ?? 0) + take);
          free -= take;
          debt.due -= take;
          if (debt.due === 0) bi++;
        }
        if (bi >= debts.length) break;
      }

      // Compare with what is there; write only the differences.
      const existing = existingOf.all(party.id) as Row[];
      const touched = new Set<string>();
      const before = new Map<string, string>();
      const remember = (billId: string) => {
        if (!before.has(billId)) before.set(billId, (statusOf.get(billId) as { payment_status: string }).payment_status);
        touched.add(billId);
      };
      const seen = new Set<string>();
      for (const link of existing) {
        const k = `${link.payment_id}|${link.bill_id}`;
        const want = wanted.get(k);
        if (seen.has(k) || want === undefined) {
          remember(link.bill_id as string);
          ds.softDelete('payment_links', link.id, opts);
        } else if (link.amount_paise !== want) {
          remember(link.bill_id as string);
          ds.update('payment_links', link.id, { amount_paise: want }, opts);
        }
        seen.add(k);
      }
      for (const [k, want] of wanted) {
        amount += want;
        if (seen.has(k)) continue;
        const [paymentId, billId] = k.split('|');
        remember(billId);
        ds.insert('payment_links', { payment_id: paymentId, bill_id: billId, amount_paise: want }, opts);
        linksAdded++;
      }
      for (const billId of touched) {
        refreshBillStatus(db, ds, billId, opts);
        if ((statusOf.get(billId) as { payment_status: string }).payment_status !== before.get(billId)) billsChanged++;
      }
    }
    const ranAt = nowIso();
    setSetting(db, ds, SETTING_KEYS.oldPaymentsLinkedAt, ranAt, opts);
    setSetting(db, ds, SETTING_KEYS.oldPaymentsRule, OLD_PAYMENTS_RULE, opts);
    return { billsChanged, linksAdded, amountLinkedPaise: amount, ranAt };
  });
}

/**
 * Puts old (imported) bills back to the paid / balance / status the old program showed:
 * removes every link between an old payment and an old bill (the importer stored each
 * bill's own paid and balance, so without those links they show again).
 * Links made in this app (a new payment set against an old bill) stay.
 * Party balances do not change: they never depend on links.
 */
export function restoreOldBillValues(db: Db, ds: DataService, opts: WriteOptions = {}): OldBillsRestoreResult {
  return ds.transaction(() => {
    const links = db
      .prepare(
        `SELECT pl.id, pl.bill_id FROM payment_links pl
         JOIN transactions p ON p.id = pl.payment_id JOIN transactions b ON b.id = pl.bill_id
         WHERE pl.deleted_at IS NULL AND p.legacy_id IS NOT NULL AND b.legacy_id IS NOT NULL`,
      )
      .all() as { id: string; bill_id: string }[];
    const statusOf = db.prepare(`SELECT payment_status FROM transactions WHERE id = ?`);
    const bills = new Map<string, string>();
    for (const l of links) {
      if (!bills.has(l.bill_id)) bills.set(l.bill_id, (statusOf.get(l.bill_id) as { payment_status: string }).payment_status);
      ds.softDelete('payment_links', l.id, opts);
    }
    let billsChanged = 0;
    for (const [billId, before] of bills) {
      refreshBillStatus(db, ds, billId, opts);
      if ((statusOf.get(billId) as { payment_status: string }).payment_status !== before) billsChanged++;
    }
    const ranAt = nowIso();
    setSetting(db, ds, SETTING_KEYS.oldBillsRestoredAt, ranAt, opts);
    if (getSetting(db, SETTING_KEYS.oldPaymentsLinkedAt)) setSetting(db, ds, SETTING_KEYS.oldPaymentsLinkedAt, null, opts);
    return { linksRemoved: links.length, billsTouched: bills.size, billsChanged, ranAt };
  });
}

/**
 * Once per database (at start-up after the update): old bills back to the old program's values.
 * Returns null when it already ran. beforeChange runs first, only when there is something to change
 * (the safety copy).
 */
export function restoreOldBillValuesOnce(db: Db, ds: DataService, beforeChange?: () => void): OldBillsRestoreResult | null {
  if (getSetting(db, SETTING_KEYS.oldBillsRestoredAt)) return null;
  const linked = db
    .prepare(
      `SELECT 1 FROM payment_links pl
       JOIN transactions p ON p.id = pl.payment_id JOIN transactions b ON b.id = pl.bill_id
       WHERE pl.deleted_at IS NULL AND p.legacy_id IS NOT NULL AND b.legacy_id IS NOT NULL LIMIT 1`,
    )
    .get();
  if (linked) beforeChange?.();
  return restoreOldBillValues(db, ds);
}
