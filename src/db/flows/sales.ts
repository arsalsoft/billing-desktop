import type { SaleInput, SaveResult } from '../../shared/api-types';
import { calcBill, paymentStatus } from '../../shared/bill-math';
import { formatAmount, formatQty } from '../../shared/format';
import type { DataService, Row } from '../data-service';
import type { Db } from '../open';
import { FlowError, checkVersion, clean, linkedTotal, refreshAll, refreshBillStatus, requireDate } from './common';
import { takeNumber } from './numbering';
import { BILL_KINDS, isBillKind, type BillKind } from '../../shared/bill-kinds';

/**
 * Creates or edits a sale bill. Everything happens in one SQL transaction:
 * bill, lines, number, links, stock and balance.
 *
 * Saving again with the same id and no version (double click, second window)
 * changes nothing and returns the saved bill.
 */
export function saveSale(db: Db, ds: DataService, input: SaleInput): SaveResult {
  const kind: BillKind = input.kind ?? 'sale';
  if (!isBillKind(kind)) throw new FlowError('Unknown kind of bill.');
  const info = BILL_KINDS[kind];
  const word = info.label.toLowerCase();
  return ds.transaction(() => {
    const existing = ds.get('transactions', input.id);
    if (existing && input.version === undefined) {
      return { id: existing.id, refNumber: existing.ref_number as string, duplicate: true, warnings: [] };
    }
    if (existing) {
      if (existing.txn_type !== kind) throw new FlowError(`This is not a ${word}.`);
      checkVersion(existing, input.version, 'bill');
    } else if (input.version !== undefined) {
      throw new FlowError('This bill no longer exists.');
    }

    const warnings: string[] = [];
    requireDate(input.txnDate, 'bill date');
    requireDate(input.dueDate, 'due date');
    if (input.dueDate < input.txnDate) throw new FlowError('Due date cannot be before the bill date.');
    if (input.lines.length === 0) throw new FlowError('Add at least one item.');

    // Party: a saved party, or a walk-in name.
    let partyId: string | null = input.partyId;
    if (partyId) {
      const party = ds.get('parties', partyId);
      if (!party) throw new FlowError('Party not found.');
      if (party.deleted_at && partyId !== existing?.party_id) throw new FlowError('This party was deleted.');
    } else {
      partyId = null;
      if (info.side === 'supplier') throw new FlowError('Pick the supplier.');
    }

    // Documents take no money; returns and bills may.
    const received = info.money ? input.receivedPaise : 0;

    // Where it comes from: a return's original bill, or the document a new bill is made from.
    let source: Row | null = null;
    if (input.sourceId) {
      source = ds.get('transactions', input.sourceId) ?? null;
      if (!source || source.deleted_at) throw new FlowError('The original entry was not found.');
      if (info.returnOf) {
        if (source.txn_type !== info.returnOf) throw new FlowError(`Pick a ${BILL_KINDS[info.returnOf].label.toLowerCase()} as the original bill.`);
        if (source.party_id !== partyId) throw new FlowError('The original bill belongs to another party.');
      } else if (!existing) {
        const from = isBillKind(source.txn_type) ? BILL_KINDS[source.txn_type] : null;
        if (!from?.document || from.convertsTo !== kind) throw new FlowError(`This cannot become a ${word}.`);
        if (source.doc_status === 'converted') throw new FlowError(`${from.label} ${source.ref_number ?? ''} was already converted.`);
      }
    }

    // Lines: new lines need a live item; old lines may keep a deleted item.
    const oldLines = existing
      ? (db
          .prepare(`SELECT * FROM transaction_lines WHERE transaction_id = ? AND deleted_at IS NULL`)
          .all(existing.id) as Row[])
      : [];
    const oldById = new Map(oldLines.map((l) => [l.id, l]));
    for (const l of input.lines) {
      if (!(l.quantityMilli > 0)) throw new FlowError('Quantity must be more than 0.');
      if (l.pricePaise < 0) throw new FlowError('Price cannot be negative.');
      const item = ds.get('items', l.itemId);
      if (!item) throw new FlowError('Item not found.');
      const old = l.id ? oldById.get(l.id) : undefined;
      if (item.deleted_at && old?.item_id !== l.itemId) throw new FlowError(`Item "${item.name}" was deleted.`);
    }

    const math = calcBill({
      lines: input.lines,
      discountMode: input.discountMode,
      discountPctMilli: input.discountPctMilli,
      discountPaise: input.discountPaise,
      roundOff: input.roundOff,
    });
    if (math.discountPaise > math.subtotalPaise) throw new FlowError('Discount is more than the bill.');
    if (received < 0) throw new FlowError('Received cannot be negative.');
    if (info.money && info.side === 'customer' && !partyId && received !== math.totalPaise) {
      throw new FlowError(
        kind === 'sale_return'
          ? 'A walk-in return must be paid back in full. Pick a saved party to put it on their account.'
          : 'A walk-in sale must be paid in full. Pick a saved party to sell on credit.',
      );
    }
    // A document has no balance: nothing is owed until it becomes a bill.
    const balance = info.money ? math.totalPaise - received : 0;
    if (balance < 0) {
      warnings.push(`Received is Rs ${formatAmount(-balance)} more than the bill; it is kept as advance for the party.`);
    }

    const fields = {
      party_id: partyId,
      // Walk-in name, or the customer's name on a counter-party sale (the bill stays with the party).
      party_display_name: info.side === 'customer' ? clean(input.walkInName) : null,
      txn_date: input.txnDate,
      txn_time_seconds: input.txnTimeSeconds,
      due_date: input.dueDate,
      description: clean(input.description),
      payment_type_id: input.paymentTypeId,
      payment_reference: clean(input.reference),
      discount_pct_milli: math.discountPctMilli,
      discount_paise: math.discountPaise,
      round_off_paise: math.roundOffPaise,
      total_paise: math.totalPaise,
      paid_paise: received,
      balance_paise: balance,
      payment_status: info.money ? paymentStatus(math.totalPaise, balance) : 'unpaid',
      ...(info.returnOf ? { source_txn_id: source?.id ?? null } : {}),
    };

    let saved: Row;
    if (!existing) {
      const ref = info.number === 'auto' ? takeNumber(db, ds, kind) : clean(input.refNumber);
      saved = ds.insert('transactions', {
        id: input.id,
        txn_type: kind,
        ref_number: ref,
        ...fields,
        ...(info.document ? { doc_status: 'open' } : {}),
        ...(source && !info.returnOf ? { source_txn_id: source.id } : {}),
      });
      // Made from a document: the document is now Converted.
      if (source && !info.returnOf) ds.update('transactions', source.id, { doc_status: 'converted', converted_to_id: saved.id });
    } else {
      saved = ds.update('transactions', existing.id, info.number === 'typed' ? { ...fields, ref_number: clean(input.refNumber) } : fields);
      // Links of another party's payments cannot stay on this bill.
      const links = db
        .prepare(`SELECT * FROM payment_links WHERE bill_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`)
        .all(existing.id) as Row[];
      let unlinked = 0;
      if (partyId !== existing.party_id) {
        for (const l of links) {
          ds.softDelete('payment_links', l.id);
          unlinked += l.amount_paise as number;
        }
      } else {
        // Total went below what was paid: free the newest links first.
        let over = linkedTotal(db, existing.id) - Math.max(0, balance);
        for (const l of links) {
          if (over <= 0) break;
          const amount = l.amount_paise as number;
          if (amount <= over) {
            ds.softDelete('payment_links', l.id);
            over -= amount;
            unlinked += amount;
          } else {
            ds.update('payment_links', l.id, { amount_paise: amount - over });
            unlinked += over;
            over = 0;
          }
        }
      }
      if (unlinked > 0) {
        warnings.push(`Rs ${formatAmount(unlinked)} of linked payments no longer fits this bill; it stays with the party as advance.`);
      }
      refreshBillStatus(db, ds, existing.id);
    }

    // Lines: update kept ones, add new ones, soft delete removed ones.
    const keep = new Set<string>();
    const conversionOf = db.prepare(
      `SELECT uc.id FROM unit_conversions uc JOIN items i ON i.base_unit_id = uc.base_unit_id
       WHERE i.id = ? AND uc.secondary_unit_id = ? AND uc.deleted_at IS NULL ORDER BY uc.created_at LIMIT 1`,
    );
    input.lines.forEach((l, i) => {
      // A line in another unit than the item's own: remember the conversion, so stock counts right.
      const base = (ds.get('items', l.itemId)?.base_unit_id as string | null) ?? null;
      const conversion =
        l.unitId && base && l.unitId !== base ? ((conversionOf.get(l.itemId, l.unitId) as { id: string } | undefined)?.id ?? null) : null;
      const values = {
        line_no: i + 1,
        item_id: l.itemId,
        quantity_milli: l.quantityMilli,
        unit_id: l.unitId,
        unit_conversion_id: conversion,
        price_paise: l.pricePaise,
        total_paise: math.lineTotals[i],
      };
      const old = l.id ? oldById.get(l.id) : undefined;
      if (old) {
        keep.add(old.id);
        const changed = Object.entries(values).some(([k, v]) => old[k] !== v);
        if (changed) ds.update('transaction_lines', old.id, values);
      } else {
        ds.insert('transaction_lines', { transaction_id: saved.id, ...values });
      }
    });
    for (const old of oldLines) if (!keep.has(old.id)) ds.softDelete('transaction_lines', old.id);

    const itemIds = [...input.lines.map((l) => l.itemId), ...oldLines.map((l) => l.item_id as string)];
    refreshAll(db, ds, [partyId, existing?.party_id as string | null], itemIds);
    // A return against its original bill also lowers that bill's due amount.
    if (info.returnOf) linkReturn(db, ds, ds.get('transactions', saved.id)!);

    // Purchase: the price paid becomes the item's purchase price (when asked).
    if (kind === 'purchase' && input.updateItemPrices) {
      const last = new Map(input.lines.map((l) => [l.itemId, l.pricePaise]));
      for (const [itemId, price] of last) {
        const item = ds.get('items', itemId);
        if (item && !item.deleted_at && item.purchase_price_paise !== price) ds.update('items', itemId, { purchase_price_paise: price });
      }
    }

    // Warn (never block) when a sale takes the party over its credit limit.
    if (kind === 'sale' && partyId) {
      const party = ds.get('parties', partyId)!;
      const limit = party.credit_limit_enabled ? (party.credit_limit_paise as number | null) : null;
      const now = party.current_balance_paise as number;
      if (limit !== null && now > limit) {
        warnings.push(`${party.name} now owes Rs ${formatAmount(now)}, Rs ${formatAmount(now - limit)} over the credit limit of Rs ${formatAmount(limit)}.`);
      }
    }

    // Warn (never block) when a sale took stock below zero.
    for (const id of kind === 'sale' ? new Set(input.lines.map((l) => l.itemId)) : []) {
      const item = ds.get('items', id)!;
      if ((item.stock_qty_milli as number) < 0) {
        warnings.push(`"${item.name}" stock is now ${formatQty(item.stock_qty_milli as number)}.`);
      }
    }
    return { id: saved.id, refNumber: saved.ref_number as string, duplicate: false, warnings };
  });
}

/**
 * Soft deletes a sale with its lines. Payments linked to it are unlinked and stay
 * with the party as advance. Returns warnings to show.
 */
export function deleteSale(db: Db, ds: DataService, id: string): { warnings: string[] } {
  return ds.transaction(() => {
    const bill = ds.get('transactions', id);
    if (!bill || !isBillKind(bill.txn_type)) throw new FlowError('Bill not found.');
    if (bill.deleted_at) return { warnings: [] };
    const warnings: string[] = [];
    const links = db
      .prepare(`SELECT * FROM payment_links WHERE bill_id = ? AND deleted_at IS NULL`)
      .all(id) as Row[];
    let unlinked = 0;
    for (const l of links) {
      ds.softDelete('payment_links', l.id);
      unlinked += l.amount_paise as number;
    }
    if (unlinked > 0) {
      warnings.push(`Rs ${formatAmount(unlinked)} of payments was linked to this bill. It stays with the party as advance.`);
    }
    // A bill made from a document: the document is Open again (it can be converted again).
    reopenSource(ds, bill);
    // A return: its credit no longer lowers the original bill.
    const made = db.prepare(`SELECT * FROM payment_links WHERE payment_id = ? AND deleted_at IS NULL`).all(id) as Row[];
    for (const l of made) {
      ds.softDelete('payment_links', l.id);
      refreshBillStatus(db, ds, l.bill_id as string);
    }
    // Bill first, then its lines: lines deleted with the bill have deleted_at >= the bill's.
    ds.softDelete('transactions', id);
    const lines = db
      .prepare(`SELECT * FROM transaction_lines WHERE transaction_id = ? AND deleted_at IS NULL`)
      .all(id) as Row[];
    for (const l of lines) ds.softDelete('transaction_lines', l.id);
    refreshAll(db, ds, [bill.party_id as string], lines.map((l) => l.item_id as string));
    return { warnings };
  });
}

/** Brings a deleted sale back with the lines deleted with it. Its number is kept. */
export function restoreSale(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    const bill = ds.get('transactions', id);
    if (!bill || !isBillKind(bill.txn_type)) throw new FlowError('Bill not found.');
    if (!bill.deleted_at) return;
    if (bill.party_id) {
      const party = ds.get('parties', bill.party_id as string);
      if (party?.deleted_at) throw new FlowError('The party of this bill was deleted. Restore the party first.');
    }
    const lines = db
      .prepare(`SELECT * FROM transaction_lines WHERE transaction_id = ? AND deleted_at >= ?`)
      .all(id, bill.deleted_at) as Row[];
    ds.restore('transactions', id);
    for (const l of lines) ds.restore('transaction_lines', l.id);
    if (isBillKind(bill.txn_type) && BILL_KINDS[bill.txn_type].returnOf) linkReturn(db, ds, ds.get('transactions', id)!);
    // Made from a document that is still open: it is Converted again.
    const src = bill.source_txn_id ? ds.get('transactions', bill.source_txn_id as string) : undefined;
    if (src && !src.deleted_at && isBillKind(src.txn_type) && BILL_KINDS[src.txn_type].document && src.doc_status !== 'converted') {
      ds.update('transactions', src.id, { doc_status: 'converted', converted_to_id: bill.id });
    }
    refreshBillStatus(db, ds, id);
    refreshAll(db, ds, [bill.party_id as string], lines.map((l) => l.item_id as string));
  });
}

/** The document a deleted bill was made from goes back to Open. */
function reopenSource(ds: DataService, bill: Row): void {
  if (!bill.source_txn_id) return;
  const src = ds.get('transactions', bill.source_txn_id as string);
  if (src && !src.deleted_at && src.converted_to_id === bill.id) ds.update('transactions', src.id, { doc_status: 'open', converted_to_id: null });
}

/**
 * A return (credit / debit note) linked to its original bill lowers that bill's due amount by
 * the return's credit (the part not paid back), at most what the bill still has due. It is
 * kept as a link from the return to the bill, so the bill's due, status and "unpaid bills" lists
 * follow; party balances never depend on links. An unlinked return changes no bill.
 */
export function linkReturn(db: Db, ds: DataService, ret: Row): void {
  const old = db.prepare(`SELECT * FROM payment_links WHERE payment_id = ? AND deleted_at IS NULL`).all(ret.id) as Row[];
  let want: { billId: string; amount: number } | null = null;
  const src = ret.source_txn_id && !ret.deleted_at ? ds.get('transactions', ret.source_txn_id as string) : undefined;
  if (src && !src.deleted_at && (ret.balance_paise as number) > 0) {
    const due = (src.total_paise as number) - (src.paid_paise as number) - linkedTotal(db, src.id as string, ret.id as string);
    const amount = Math.min(ret.balance_paise as number, due);
    if (amount > 0) want = { billId: src.id as string, amount };
  }
  // nothing to change: no outbox rows
  if (want && old.length === 1 && old[0].bill_id === want.billId && old[0].amount_paise === want.amount) return;
  if (!want && old.length === 0) return;
  const touched = new Set(old.map((l) => l.bill_id as string));
  for (const l of old) ds.softDelete('payment_links', l.id);
  if (want) {
    ds.insert('payment_links', { payment_id: ret.id, bill_id: want.billId, amount_paise: want.amount });
    touched.add(want.billId);
  }
  for (const b of touched) refreshBillStatus(db, ds, b);
}
