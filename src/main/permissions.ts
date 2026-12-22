// What a salesman may do (the owner may do everything). Checked in the main process for every
// request, so the screens cannot get round it; the screens also hide what is not allowed.
import type { PartyStatement } from '../shared/api-types';
import { BILL_KINDS, isBillKind } from '../shared/bill-kinds';
import type { ReceiptDoc } from '../shared/receipt/types';

export type Role = 'owner' | 'salesman';
export interface Session {
  id: string | null;
  name: string;
  role: Role;
}

/** Requests a salesman may make. Everything else is for the owner only. */
const SALESMAN_MAY = new Set([
  // read what selling needs
  'lookups', 'appSettings', 'businessProfile', 'receiptSettings', 'receiptDoc', 'reminderTemplate', 'reminderMessages',
  'home', 'dashboard', 'dateRange',
  'searchParties', 'partyOption', 'listParties', 'party', 'partyRates', 'partyStatement', 'saveParty',
  'searchItems', 'listItems', 'item', 'itemHistory', 'categories', 'units',
  'bill', 'listBills', 'saveSale', 'payment', 'unpaidBills', 'savePayment',
  // closing the day at the counter
  'daySummary', 'closeDay',
]);

export const OWNER_ONLY_MESSAGE = 'Only the owner can do this.';

export interface CallContext {
  today: string;
  /** Date of a saved entry (null when there is none) */
  entryDate: (id: string) => string | null;
}

/** null when allowed; otherwise the message to show. */
export function checkCall(method: string, args: unknown[], session: Session | null, ctx: CallContext): string | null {
  if (!session || session.role === 'owner') return null;
  if (!SALESMAN_MAY.has(method)) return OWNER_ONLY_MESSAGE;
  const input = (args[0] ?? {}) as Record<string, unknown>;
  if (method === 'listBills') {
    const type = input.txnType as string;
    if (isBillKind(type) && BILL_KINDS[type].side === 'supplier') return OWNER_ONLY_MESSAGE;
    if (type === 'payment_out') return OWNER_ONLY_MESSAGE;
  }
  if (method === 'saveSale' || method === 'savePayment') {
    if (method === 'saveSale') {
      const kind = (input.kind as string) ?? 'sale';
      if (!isBillKind(kind) || BILL_KINDS[kind].side === 'supplier') return OWNER_ONLY_MESSAGE;
    }
    if (method === 'savePayment' && input.kind === 'out') return OWNER_ONLY_MESSAGE;
    if (typeof input.txnDate === 'string' && input.txnDate < ctx.today) return 'A salesman cannot date an entry before today.';
    if (input.version !== undefined && typeof input.id === 'string') {
      const saved = ctx.entryDate(input.id);
      if (saved && saved < ctx.today) return 'A salesman cannot change an entry from before today.';
    }
  }
  return null;
}

/** Keys a salesman does not get: purchase prices and what is worked out from them. */
const HIDDEN = new Set(['purchasePricePaise', 'itemPurchasePaise', 'stockValuePaise', 'valuePaise']);

/** What a salesman gets back from a request: purchase prices taken out. */
export function forSalesman(method: string, value: unknown): unknown {
  if (method === 'itemHistory' && Array.isArray(value)) {
    // prices on purchase lines and stock adjustments are purchase prices
    return value.map((r: Record<string, unknown>) => (r.kind === 'adjustment' || (isBillKind(r.txnType) && BILL_KINDS[r.txnType].side === 'supplier') ? { ...r, pricePaise: null } : r));
  }
  if (method === 'partyStatement' && value) return withoutSupplierPrices(value as PartyStatement);
  if (method === 'receiptDoc' && (value as ReceiptDoc | null)?.kind === 'statement') {
    return withoutSupplierPrices(value as Extract<ReceiptDoc, { kind: 'statement' }>);
  }
  return hidePurchasePrices(value);
}

/** A party's record without the prices on supplier bills. */
function withoutSupplierPrices<T extends { rows: { txnType: string; items: { pricePaise: number | null; totalPaise: number | null }[] }[]; items: { side: 'sold' | 'bought' }[] }>(st: T): T {
  return {
    ...st,
    rows: st.rows.map((r) => (isBillKind(r.txnType) && BILL_KINDS[r.txnType].side === 'supplier' ? { ...r, items: r.items.map((i) => ({ ...i, pricePaise: null, totalPaise: null })) } : r)),
    items: st.items.filter((i) => i.side === 'sold'),
  };
}

/** A copy of a reply without purchase prices (for a salesman). */
export function hidePurchasePrices<T>(value: T): T {
  if (Array.isArray(value)) return value.map(hidePurchasePrices) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = HIDDEN.has(k) ? null : hidePurchasePrices(v);
    return out as T;
  }
  return value;
}
