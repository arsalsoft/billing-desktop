// Every kind of bill the bill form makes. Sales and purchases move stock and balances;
// returns move them back; documents (estimate, orders, delivery challan) change nothing
// until they are converted into a sale or purchase.

export type BillKind = 'sale' | 'purchase' | 'estimate' | 'sale_order' | 'delivery_challan' | 'purchase_order' | 'sale_return' | 'purchase_return';

export interface BillKindInfo {
  /** "Estimate", "Sale return" (titles, lists) */
  label: string;
  /** Plural for lists and tabs */
  plural: string;
  /** Printed title (receipts, PDFs) */
  printTitle: string;
  /** customer = sale side (sale prices, special rates); supplier = purchase side */
  side: 'customer' | 'supplier';
  /** Money changes hands on it (received / paid now) */
  money: boolean;
  /** A document: no stock, no balance; Open until converted */
  document: boolean;
  /** Its number: given by the app, or typed (a supplier's own bill number) */
  number: 'auto' | 'typed';
  /** A document becomes this when converted */
  convertsTo?: 'sale' | 'purchase';
  /** A return may point at a bill of this kind */
  returnOf?: 'sale' | 'purchase';
}

export const BILL_KINDS: Record<BillKind, BillKindInfo> = {
  sale: { label: 'Sale bill', plural: 'Sales', printTitle: 'Invoice', side: 'customer', money: true, document: false, number: 'auto' },
  purchase: { label: 'Purchase bill', plural: 'Purchases', printTitle: 'Purchase', side: 'supplier', money: true, document: false, number: 'typed' },
  estimate: { label: 'Estimate', plural: 'Estimates', printTitle: 'Estimate', side: 'customer', money: false, document: true, number: 'auto', convertsTo: 'sale' },
  sale_order: { label: 'Sale order', plural: 'Sale orders', printTitle: 'Sale Order', side: 'customer', money: false, document: true, number: 'auto', convertsTo: 'sale' },
  delivery_challan: { label: 'Delivery challan', plural: 'Delivery challans', printTitle: 'Delivery Challan', side: 'customer', money: false, document: true, number: 'auto', convertsTo: 'sale' },
  purchase_order: { label: 'Purchase order', plural: 'Purchase orders', printTitle: 'Purchase Order', side: 'supplier', money: false, document: true, number: 'auto', convertsTo: 'purchase' },
  sale_return: { label: 'Sale return', plural: 'Sale returns', printTitle: 'Credit Note', side: 'customer', money: true, document: false, number: 'auto', returnOf: 'sale' },
  purchase_return: { label: 'Purchase return', plural: 'Purchase returns', printTitle: 'Debit Note', side: 'supplier', money: true, document: false, number: 'auto', returnOf: 'purchase' },
};

export const isBillKind = (k: unknown): k is BillKind => typeof k === 'string' && k in BILL_KINDS;
export const DOCUMENT_KINDS: BillKind[] = ['estimate', 'sale_order', 'delivery_challan', 'purchase_order', 'sale_return', 'purchase_return'];
