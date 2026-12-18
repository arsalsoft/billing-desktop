import type { SaveResult } from '../../shared/api-types';
import type { DataService } from '../data-service';
import type { Db } from '../open';
import { FlowError, checkVersion, clean, requireDate } from './common';

export interface ExpenseInput {
  id: string;
  version?: number;
  categoryId: string;
  amountPaise: number;
  paymentTypeId: string | null;
  txnDate: string;
  txnTimeSeconds: number;
  description: string | null;
}

/** An expense: money that went out of the shop (no party, no stock). */
export function saveExpense(db: Db, ds: DataService, input: ExpenseInput): SaveResult {
  return ds.transaction(() => {
    const existing = ds.get('transactions', input.id);
    if (existing && input.version === undefined) return { id: existing.id, refNumber: null, duplicate: true, warnings: [] };
    if (existing) {
      if (existing.txn_type !== 'expense') throw new FlowError('This is not an expense.');
      checkVersion(existing, input.version, 'expense');
    } else if (input.version !== undefined) throw new FlowError('This expense no longer exists.');
    requireDate(input.txnDate);
    if (!(input.amountPaise > 0)) throw new FlowError('Enter an amount more than 0.');
    const cat = ds.get('expense_categories', input.categoryId);
    if (!cat || (cat.deleted_at && cat.id !== existing?.expense_category_id)) throw new FlowError('Pick an expense category.');
    const fields = {
      expense_category_id: cat.id,
      party_display_name: null,
      txn_date: input.txnDate,
      txn_time_seconds: input.txnTimeSeconds,
      payment_type_id: input.paymentTypeId,
      description: clean(input.description),
      total_paise: input.amountPaise,
      paid_paise: input.amountPaise,
      balance_paise: 0,
      payment_status: 'paid',
    };
    const saved = existing ? ds.update('transactions', existing.id, fields) : ds.insert('transactions', { id: input.id, txn_type: 'expense', ...fields });
    return { id: saved.id, refNumber: null, duplicate: false, warnings: [] };
  });
}

export function deleteExpense(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    const t = ds.get('transactions', id);
    if (!t || t.txn_type !== 'expense') throw new FlowError('Expense not found.');
    ds.softDelete('transactions', id);
  });
}

export function restoreExpense(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    const t = ds.get('transactions', id);
    if (!t || t.txn_type !== 'expense') throw new FlowError('Expense not found.');
    ds.restore('transactions', id);
  });
}

export function addExpenseCategory(db: Db, ds: DataService, name: string): { id: string } {
  const n = clean(name);
  if (!n) throw new FlowError('Enter the category name.');
  const same = db.prepare(`SELECT id FROM expense_categories WHERE lower(name) = lower(?) AND deleted_at IS NULL`).get(n) as { id: string } | undefined;
  if (same) return same;
  return { id: ds.insert('expense_categories', { name: n }).id };
}
