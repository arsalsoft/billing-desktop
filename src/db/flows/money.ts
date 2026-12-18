// Cash and bank: bank accounts, cash added or removed (with a reason), transfers between
// cash, cheque and bank accounts, and the state of cheques. All through the data service.
import { randomUUID } from 'node:crypto';
import type { DataService, Row } from '../data-service';
import type { Db } from '../open';
import { FlowError, checkVersion, clean, requireDate } from './common';

export interface BankAccountInput {
  id: string;
  version?: number;
  name: string;
  bankName?: string | null;
  /** Only the last 4 digits of the account number are kept. */
  last4?: string | null;
  openingPaise: number;
  openingDate?: string | null;
}

export function saveBankAccount(db: Db, ds: DataService, input: BankAccountInput): { id: string } {
  return ds.transaction(() => {
    const name = clean(input.name);
    if (!name) throw new FlowError('Enter the account name.');
    const last4 = clean(input.last4);
    if (last4 && !/^\d{4}$/.test(last4)) throw new FlowError('Enter only the last 4 digits of the account number.');
    if (!Number.isSafeInteger(input.openingPaise)) throw new FlowError('Enter a valid opening balance.');
    if (input.openingDate) requireDate(input.openingDate, 'opening date');
    const clash = db
      .prepare(`SELECT 1 FROM payment_types WHERE lower(name) = lower(?) AND deleted_at IS NULL AND id <> ?`)
      .get(name, input.id);
    if (clash) throw new FlowError(`There is already an account or payment type called ${name}.`);
    const fields = {
      kind: 'bank',
      name,
      bank_name: clean(input.bankName),
      account_number: last4,
      opening_balance_paise: input.openingPaise,
      opening_date: input.openingDate ?? null,
    };
    const existing = ds.get('payment_types', input.id);
    if (existing) {
      if (existing.kind !== 'bank') throw new FlowError('This is not a bank account.');
      checkVersion(existing, input.version, 'account');
      ds.update('payment_types', existing.id, fields);
    } else {
      ds.insert('payment_types', { id: input.id, ...fields });
    }
    return { id: input.id };
  });
}

export interface MoneyMoveInput {
  id: string;
  /** add: money comes into an account (e.g. opening cash); reduce: money leaves it (e.g. owner
   * withdrawal); transfer: from one account to another (cash to bank, bank to cash). */
  type: 'add' | 'reduce' | 'transfer';
  date: string;
  amountPaise: number;
  fromTypeId?: string | null;
  toTypeId?: string | null;
  reason?: string | null;
}

const liveType = (ds: DataService, id: string | null | undefined, what: string): Row => {
  const t = id ? ds.get('payment_types', id) : undefined;
  if (!t || t.deleted_at) throw new FlowError(`Pick the account ${what}.`);
  return t;
};

export function saveMoneyMove(db: Db, ds: DataService, input: MoneyMoveInput, sourceTxnId: string | null = null): { id: string } {
  return ds.transaction(() => {
    if (ds.get('money_moves', input.id)) return { id: input.id }; // saved already (double click)
    requireDate(input.date);
    if (!(input.amountPaise > 0) || !Number.isSafeInteger(input.amountPaise)) throw new FlowError('Enter an amount more than 0.');
    const reason = clean(input.reason);
    let from: string | null = null;
    let to: string | null = null;
    if (input.type === 'add') {
      to = liveType(ds, input.toTypeId, 'the money goes into').id;
      if (!reason) throw new FlowError('Enter the reason (for example: opening cash).');
    } else if (input.type === 'reduce') {
      from = liveType(ds, input.fromTypeId, 'the money comes from').id;
      if (!reason) throw new FlowError('Enter the reason (for example: owner took cash).');
    } else if (input.type === 'transfer') {
      from = liveType(ds, input.fromTypeId, 'the money comes from').id;
      to = liveType(ds, input.toTypeId, 'the money goes into').id;
      if (from === to) throw new FlowError('Pick two different accounts.');
    } else {
      throw new FlowError('Pick add, remove or transfer.');
    }
    ds.insert('money_moves', {
      id: input.id,
      move_type: input.type,
      move_date: input.date,
      amount_paise: input.amountPaise,
      from_type_id: from,
      to_type_id: to,
      reason,
      source_txn_id: sourceTxnId,
    });
    return { id: input.id };
  });
}

export function deleteMoneyMove(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    const m = ds.get('money_moves', id);
    if (!m) throw new FlowError('Entry not found.');
    if (m.source_txn_id && !m.deleted_at) throw new FlowError('This came from a deposited cheque: set the cheque back to Open instead.');
    if (!m.deleted_at) ds.softDelete('money_moves', id);
  });
}

export interface ChequeStatusInput {
  txnId: string;
  status: 'open' | 'deposited' | 'cleared';
  date?: string | null;
  /** A received cheque deposited into this account: the money moves from Cheque to it. */
  depositToTypeId?: string | null;
}

/** Marks a cheque Deposited / Cleared on a date, or back to Open. */
export function setChequeStatus(db: Db, ds: DataService, input: ChequeStatusInput): void {
  ds.transaction(() => {
    const t = ds.get('transactions', input.txnId);
    if (!t || t.deleted_at) throw new FlowError('Entry not found.');
    const type = t.payment_type_id ? ds.get('payment_types', t.payment_type_id as string) : undefined;
    if (!type || type.kind !== 'cheque' || !((t.paid_paise as number) > 0)) throw new FlowError('This entry was not paid by cheque.');
    // the transfer made when it was deposited earlier goes away first
    const moves = db.prepare(`SELECT id FROM money_moves WHERE source_txn_id = ? AND deleted_at IS NULL`).all(t.id) as { id: string }[];
    for (const m of moves) ds.softDelete('money_moves', m.id);
    if (input.status === 'open') {
      ds.update('transactions', t.id, { cheque_status: null, cheque_status_date: null });
      return;
    }
    if (input.status !== 'deposited' && input.status !== 'cleared') throw new FlowError('Pick deposited or cleared.');
    const date = requireDate(input.date ?? '', 'date');
    if (date < (t.txn_date as string)) throw new FlowError('The date cannot be before the cheque was received or given.');
    ds.update('transactions', t.id, { cheque_status: input.status, cheque_status_date: date });
    const incoming = t.txn_type === 'payment_in' || t.txn_type === 'sale' || t.txn_type === 'purchase_return';
    if (input.status === 'deposited' && input.depositToTypeId) {
      if (!incoming) throw new FlowError('Only a cheque received can be deposited into an account.');
      saveMoneyMove(
        db,
        ds,
        { id: randomUUID(), type: 'transfer', date, amountPaise: t.paid_paise as number, fromTypeId: type.id, toTypeId: input.depositToTypeId, reason: `Cheque ${t.payment_reference ?? t.ref_number ?? ''} deposited`.replace(/\s+/g, ' ').trim() },
        t.id,
      );
    }
  });
}
