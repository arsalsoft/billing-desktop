import type { PaymentInput, SaveResult } from '../../shared/api-types';
import { formatAmount } from '../../shared/format';
import type { DataService, Row } from '../data-service';
import type { Db } from '../open';
import { FlowError, checkVersion, clean, linkedTotal, refreshAll, refreshBillStatus, requireDate } from './common';
import { takeNumber } from './numbering';

/**
 * Creates or edits a payment in (money received) or payment out (money paid).
 * The full amount always counts in the party balance. Links only say which
 * bills it pays, so those bills show as paid or part paid.
 */
export function savePayment(db: Db, ds: DataService, input: PaymentInput): SaveResult {
  const txnType = input.kind === 'in' ? 'payment_in' : 'payment_out';
  const billType = input.kind === 'in' ? 'sale' : 'purchase';
  return ds.transaction(() => {
    const existing = ds.get('transactions', input.id);
    if (existing && input.version === undefined) {
      return { id: existing.id, refNumber: existing.ref_number as string, duplicate: true, warnings: [] };
    }
    if (existing) {
      if (existing.txn_type !== txnType) throw new FlowError('This is not that kind of payment.');
      checkVersion(existing, input.version, 'payment');
    } else if (input.version !== undefined) {
      throw new FlowError('This payment no longer exists.');
    }

    requireDate(input.txnDate);
    if (!(input.amountPaise > 0)) throw new FlowError('Enter an amount more than 0.');
    const party = input.partyId ? ds.get('parties', input.partyId) : undefined;
    if (!party) throw new FlowError('Pick a party.');
    if (party.deleted_at && party.id !== existing?.party_id) throw new FlowError('This party was deleted.');

    // Check links: bills of this party, of the right type, not over what is due.
    let linkSum = 0;
    const seen = new Set<string>();
    for (const l of input.links) {
      if (!(l.amountPaise > 0)) throw new FlowError('Linked amounts must be more than 0.');
      if (seen.has(l.billId)) throw new FlowError('A bill is linked twice.');
      seen.add(l.billId);
      const bill = ds.get('transactions', l.billId);
      if (!bill || bill.deleted_at || bill.txn_type !== billType || bill.party_id !== party.id) {
        throw new FlowError('A linked bill does not belong to this party.');
      }
      const due = (bill.total_paise as number) - (bill.paid_paise as number) - linkedTotal(db, l.billId, input.id);
      if (l.amountPaise > due) {
        throw new FlowError(`Bill ${bill.ref_number ?? ''} has only Rs ${formatAmount(Math.max(0, due))} due.`);
      }
      linkSum += l.amountPaise;
    }
    if (linkSum > input.amountPaise) throw new FlowError('Linked amounts are more than the payment.');

    const fields = {
      party_id: party.id,
      txn_date: input.txnDate,
      txn_time_seconds: input.txnTimeSeconds,
      description: clean(input.description),
      payment_type_id: input.paymentTypeId,
      payment_reference: clean(input.reference),
      total_paise: input.amountPaise,
      paid_paise: input.amountPaise,
      balance_paise: 0,
      payment_status: 'paid',
    };
    const saved = existing
      ? ds.update('transactions', existing.id, fields)
      : ds.insert('transactions', { id: input.id, txn_type: txnType, ref_number: takeNumber(db, ds, txnType), ...fields });

    // Links: update, add, remove.
    const oldLinks = db
      .prepare(`SELECT * FROM payment_links WHERE payment_id = ? AND deleted_at IS NULL`)
      .all(saved.id) as Row[];
    const oldByBill = new Map(oldLinks.map((l) => [l.bill_id as string, l]));
    for (const l of input.links) {
      const old = oldByBill.get(l.billId);
      if (old) {
        if (old.amount_paise !== l.amountPaise) ds.update('payment_links', old.id, { amount_paise: l.amountPaise });
      } else {
        ds.insert('payment_links', { payment_id: saved.id, bill_id: l.billId, amount_paise: l.amountPaise });
      }
    }
    for (const old of oldLinks) if (!seen.has(old.bill_id as string)) ds.softDelete('payment_links', old.id);

    for (const billId of new Set([...seen, ...oldLinks.map((l) => l.bill_id as string)])) refreshBillStatus(db, ds, billId);
    refreshAll(db, ds, [party.id, existing?.party_id as string | null], []);
    return { id: saved.id, refNumber: saved.ref_number as string, duplicate: false, warnings: [] };
  });
}

/** Soft deletes a payment and its links. */
export function deletePayment(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    const p = ds.get('transactions', id);
    if (!p || (p.txn_type !== 'payment_in' && p.txn_type !== 'payment_out')) throw new FlowError('Payment not found.');
    if (p.deleted_at) return;
    const links = db.prepare(`SELECT * FROM payment_links WHERE payment_id = ? AND deleted_at IS NULL`).all(id) as Row[];
    for (const l of links) ds.softDelete('payment_links', l.id);
    ds.softDelete('transactions', id);
    for (const l of links) refreshBillStatus(db, ds, l.bill_id as string);
    refreshAll(db, ds, [p.party_id as string], []);
  });
}

/** Brings a deleted payment back, without its old links. */
export function restorePayment(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    const p = ds.get('transactions', id);
    if (!p || (p.txn_type !== 'payment_in' && p.txn_type !== 'payment_out')) throw new FlowError('Payment not found.');
    if (!p.deleted_at) return;
    const party = p.party_id ? ds.get('parties', p.party_id as string) : undefined;
    if (party?.deleted_at) throw new FlowError('The party of this payment was deleted. Restore the party first.');
    ds.restore('transactions', id);
    refreshAll(db, ds, [p.party_id as string], []);
  });
}
