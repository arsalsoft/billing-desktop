import type { PartyInput, SaveResult } from '../../shared/api-types';
import type { DataService, Row } from '../data-service';
import type { Db } from '../open';
import { FlowError, checkVersion, clean, refreshAll, requireDate } from './common';

/**
 * Creates or edits a party, its opening balance (kept as an opening balance
 * entry dated openingBalanceDate) and its special item rates.
 */
export function saveParty(db: Db, ds: DataService, input: PartyInput): SaveResult {
  return ds.transaction(() => {
    const existing = ds.get('parties', input.id);
    if (existing && input.version === undefined) {
      return { id: existing.id, refNumber: null, duplicate: true, warnings: [] };
    }
    if (existing) checkVersion(existing, input.version, 'party');
    else if (input.version !== undefined) throw new FlowError('This party no longer exists.');

    const name = clean(input.name);
    if (!name) throw new FlowError('Enter the party name.');
    if (!['customer', 'supplier', 'both'].includes(input.partyType)) throw new FlowError('Pick customer, supplier or both.');
    if (input.paymentTermId && !ds.get('payment_terms', input.paymentTermId)) throw new FlowError('Payment term not found.');
    if (input.openingBalancePaise !== 0) requireDate(input.openingBalanceDate, 'opening balance date');
    if (input.creditLimitPaise !== undefined && input.creditLimitPaise !== null && !(input.creditLimitPaise >= 0)) {
      throw new FlowError('The credit limit cannot be negative.');
    }

    const fields = {
      name,
      phone: clean(input.phone),
      address: clean(input.address),
      party_type: input.partyType,
      payment_term_id: input.paymentTermId,
      opening_balance_paise: input.openingBalancePaise,
      ...(input.creditLimitPaise === undefined
        ? {}
        : { credit_limit_paise: input.creditLimitPaise, credit_limit_enabled: input.creditLimitPaise === null ? 0 : 1 }),
    };
    const party = existing ? ds.update('parties', existing.id, fields) : ds.insert('parties', { id: input.id, ...fields });

    // Opening balance entry.
    const openings = db
      .prepare(
        `SELECT * FROM transactions WHERE party_id = ? AND txn_type = 'party_opening_balance' AND deleted_at IS NULL
         ORDER BY txn_date`,
      )
      .all(party.id) as Row[];
    const [first, ...extra] = openings;
    for (const o of extra) ds.softDelete('transactions', o.id); // only one opening balance per party
    const amount = input.openingBalancePaise;
    if (amount === 0) {
      if (first) ds.softDelete('transactions', first.id);
    } else {
      const values = {
        total_paise: amount,
        paid_paise: 0,
        balance_paise: amount,
        txn_date: input.openingBalanceDate,
        payment_status: amount > 0 ? 'unpaid' : 'paid',
      };
      if (!first) {
        ds.insert('transactions', { txn_type: 'party_opening_balance', party_id: party.id, ...values });
      } else if (first.balance_paise !== amount || first.txn_date !== input.openingBalanceDate) {
        ds.update('transactions', first.id, values);
      }
    }

    // Special rates.
    const oldRates = db
      .prepare(`SELECT * FROM party_item_rates WHERE party_id = ? AND deleted_at IS NULL`)
      .all(party.id) as Row[];
    const oldByItem = new Map(oldRates.map((r) => [r.item_id as string, r]));
    const keep = new Set<string>();
    for (const r of input.rates) {
      if (r.salePricePaise < 0) throw new FlowError('A special rate cannot be negative.');
      if (keep.has(r.itemId)) throw new FlowError('An item has two special rates.');
      if (!ds.get('items', r.itemId)) throw new FlowError('Item of a special rate not found.');
      keep.add(r.itemId);
      const old = oldByItem.get(r.itemId);
      if (!old) ds.insert('party_item_rates', { party_id: party.id, item_id: r.itemId, sale_price_paise: r.salePricePaise });
      else if (old.sale_price_paise !== r.salePricePaise) {
        ds.update('party_item_rates', old.id, { sale_price_paise: r.salePricePaise });
      }
    }
    for (const old of oldRates) {
      if (!keep.has(old.item_id as string)) {
        // Keep purchase rates; drop only the sale rate.
        if (old.purchase_price_paise !== null) ds.update('party_item_rates', old.id, { sale_price_paise: null });
        else ds.softDelete('party_item_rates', old.id);
      }
    }

    refreshAll(db, ds, [party.id], []);
    return { id: party.id, refNumber: null, duplicate: false, warnings: [] };
  });
}

/** Soft deletes a party. Old bills keep showing its name. */
export function deleteParty(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    const p = ds.get('parties', id);
    if (!p) throw new FlowError('Party not found.');
    ds.softDelete('parties', id);
  });
}

export function restoreParty(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    if (!ds.get('parties', id)) throw new FlowError('Party not found.');
    ds.restore('parties', id);
  });
}
