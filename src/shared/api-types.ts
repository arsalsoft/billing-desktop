import type { BillKind } from './bill-kinds';
// Shapes passed between the main process and the screen. Money in paise,
// quantities in thousandths, percentages in thousandths of a percent,
// dates 'YYYY-MM-DD'.

import type { DiscountMode } from './bill-math';

export type TxnType =
  | 'sale'
  | 'purchase'
  | 'payment_in'
  | 'payment_out'
  | 'party_opening_balance'
  | 'sale_return'
  | 'purchase_return'
  | 'expense';

export type PartyType = 'customer' | 'supplier' | 'both';
export type PayStatus = 'paid' | 'partial' | 'unpaid';

export const TXN_LABELS: Record<string, string> = {
  sale: 'Sale invoice',
  purchase: 'Purchase bill',
  payment_in: 'Money received',
  payment_out: 'Money paid',
  party_opening_balance: 'Opening balance',
  sale_return: 'Sale return',
  purchase_return: 'Purchase return',
  expense: 'Expense',
  estimate: 'Estimate',
  sale_order: 'Sale order',
  purchase_order: 'Purchase order',
  delivery_challan: 'Delivery challan',
};

export interface AppInfo {
  productName: string;
  windowTitle: string;
  version: string;
  deviceId: string;
  today: string;
  dbPath: string;
}

// ------------------------------------------------------------------ lookups

export interface Option {
  id: string;
  name: string;
}

export interface PaymentTypeOption extends Option {
  kind: string;
}

export interface UnitOption extends Option {
  shortName: string;
}

export interface PaymentTermOption extends Option {
  days: number;
  isDefault: boolean;
}

export interface UnitConversionOption {
  id: string;
  baseUnitId: string;
  secondaryUnitId: string;
  /** 1 base unit = rate secondary units */
  rate: number;
}

export interface CatalogRow {
  id: string;
  name: string;
  shortName?: string;
  items: number;
}

export interface Lookups {
  paymentTypes: PaymentTypeOption[];
  units: UnitOption[];
  conversions: UnitConversionOption[];
  categories: Option[];
  paymentTerms: PaymentTermOption[];
}

// ------------------------------------------------------------------ parties

export interface PartyOption {
  id: string;
  name: string;
  phone: string | null;
  balancePaise: number;
  paymentTermDays: number | null;
  /** Credit limit when one is set (the sale screen warns above it, never blocks) */
  creditLimitPaise: number | null;
}

export interface PartyRow extends PartyOption {
  partyType: PartyType;
  lastBillDate: string | null;
}

export interface PartyRate {
  itemId: string;
  itemName: string;
  salePricePaise: number;
}

export interface PartyDetail {
  id: string;
  version: number;
  name: string;
  phone: string | null;
  address: string | null;
  partyType: PartyType;
  paymentTermId: string | null;
  openingBalancePaise: number;
  openingBalanceDate: string | null;
  balancePaise: number;
  creditLimitPaise: number | null;
  deleted: boolean;
  rates: PartyRate[];
}

export interface PartyInput {
  id: string;
  /** Present when editing. */
  version?: number;
  name: string;
  phone: string | null;
  address: string | null;
  partyType: PartyType;
  paymentTermId: string | null;
  openingBalancePaise: number;
  openingBalanceDate: string;
  rates: { itemId: string; salePricePaise: number }[];
  /** Credit limit: a number sets it, null removes it, left out keeps it as it is. */
  creditLimitPaise?: number | null;
}

/** What was on a bill, for lists: name, quantity and price of each line. */
export interface EntryItem {
  name: string;
  quantityMilli: number;
  unitShort: string | null;
  /** null: not for this user (a salesman on a supplier's bill) */
  pricePaise: number | null;
  totalPaise: number | null;
}

/** One item the party bought from (or sold to) the shop in the range. */
export interface PartyItemTotal {
  side: 'sold' | 'bought';
  itemId: string | null;
  name: string;
  unitShort: string | null;
  quantityMilli: number;
  totalPaise: number;
  bills: number;
  lastDate: string;
}

export interface PartyTotals {
  /** Bills to the party, less what they returned */
  sales: { count: number; totalPaise: number };
  saleReturns: { count: number; totalPaise: number };
  purchases: { count: number; totalPaise: number };
  purchaseReturns: { count: number; totalPaise: number };
  /** Money received from the party: on bills and as payments (refunds from a supplier too) */
  receivedPaise: number;
  /** Money paid to the party */
  paidPaise: number;
}

export interface StatementRow {
  id: string;
  txnType: string;
  date: string;
  timeSeconds: number | null;
  refNumber: string | null;
  description: string | null;
  totalPaise: number;
  /** Money taken or paid with this entry (on the bill itself, or the payment) */
  paidPaise: number;
  /** + raises what the party owes, - lowers it. */
  effectPaise: number;
  runningPaise: number;
  paymentType: string | null;
  items: EntryItem[];
}

export interface PartyStatement {
  party: { id: string; name: string; phone: string | null; deleted: boolean };
  from: string;
  to: string;
  openingPaise: number;
  rows: StatementRow[];
  closingPaise: number;
  totals: PartyTotals;
  /** Everything the party bought (and sold to the shop), biggest first */
  items: PartyItemTotal[];
}

// -------------------------------------------------------------------- items

export interface ItemOption {
  id: string;
  name: string;
  code: string | null;
  unitId: string | null;
  unitShort: string | null;
  salePricePaise: number;
  purchasePricePaise: number;
  stockMilli: number;
  minStockMilli: number;
}

export interface ItemRow extends ItemOption {
  categoryName: string | null;
  lowStock: boolean;
  /** Nearest expiry date of the item's batches, when one was typed */
  expiryDate: string | null;
  /** Batch numbers, for the list and the search */
  batchNos: string | null;
}

/** A batch of an item: any of the three may be empty. */
export interface ItemBatch {
  id: string;
  batchNo: string | null;
  issueDate: string | null;
  expiryDate: string | null;
}

export interface ItemDetail {
  id: string;
  version: number;
  name: string;
  code: string | null;
  categoryId: string | null;
  unitId: string | null;
  salePricePaise: number;
  purchasePricePaise: number;
  openingStockMilli: number;
  openingStockDate: string | null;
  minStockMilli: number;
  stockMilli: number;
  deleted: boolean;
  batches: ItemBatch[];
}

export interface ItemInput {
  id: string;
  version?: number;
  name: string;
  code: string | null;
  categoryId: string | null;
  unitId: string | null;
  salePricePaise: number;
  purchasePricePaise: number;
  openingStockMilli: number;
  openingStockDate: string;
  minStockMilli: number;
  /** The item's batches as they should be after saving; left out: they stay as they are. */
  batches?: ItemBatch[];
}

export interface StockAdjustInput {
  itemId: string;
  direction: 'add' | 'reduce';
  quantityMilli: number;
  date: string;
  reason: string | null;
}

export interface ItemHistoryRow {
  id: string;
  kind: 'adjustment' | 'line';
  date: string;
  label: string;
  refNumber: string | null;
  partyName: string | null;
  changeMilli: number;
  runningMilli: number;
  /** The bill (lines only) */
  txnId: string | null;
  txnType: string | null;
  /** As on the line or adjustment, in its own unit */
  qtyMilli: number;
  unitShort: string | null;
  pricePaise: number | null;
  /** paid / partial / unpaid for sale and purchase lines */
  status: string | null;
}

// -------------------------------------------------------------------- bills

export interface SaleLineInput {
  /** Existing line id when editing; new lines leave it out. */
  id?: string;
  itemId: string;
  quantityMilli: number;
  unitId: string | null;
  pricePaise: number;
}

export interface SaleInput {
  /** 'sale' (default), 'purchase' (a supplier's bill), a document or a return (see shared/bill-kinds). */
  kind?: BillKind;
  /**
   * A return: the original bill (optional). A new sale or purchase made from a document
   * (estimate, order, challan): that document, which is then marked Converted.
   */
  sourceId?: string | null;
  /** Purchase only: the supplier's own bill number (sales get the next number of this device). */
  refNumber?: string | null;
  /** Purchase only: set each item's purchase price to the price on this bill. */
  updateItemPrices?: boolean;
  /** Made by the screen when the form opens; saving twice with it is a no-op. */
  id: string;
  /** Present when editing an existing bill (must match the saved version). */
  version?: number;
  partyId: string | null;
  /** Name typed on the bill: a walk-in with no party, or the customer's name on a counter-party sale. */
  walkInName: string | null;
  txnDate: string;
  txnTimeSeconds: number;
  dueDate: string;
  description: string | null;
  lines: SaleLineInput[];
  discountMode: DiscountMode;
  discountPctMilli: number;
  discountPaise: number;
  roundOff: boolean;
  receivedPaise: number;
  paymentTypeId: string | null;
  /** Cheque number (or other reference of the payment) */
  reference?: string | null;
}

export interface SaveResult {
  id: string;
  refNumber: string | null;
  /** True when the same id was already saved (double click); nothing changed. */
  duplicate: boolean;
  warnings: string[];
}

export interface BillLineDetail {
  id: string;
  itemId: string | null;
  itemName: string;
  itemDeleted: boolean;
  quantityMilli: number;
  unitId: string | null;
  unitShort: string | null;
  pricePaise: number;
  totalPaise: number;
}

export interface LinkDetail {
  id: string;
  paymentId: string;
  billId: string;
  refNumber: string | null;
  date: string;
  amountPaise: number;
}

export interface BillDetail {
  id: string;
  version: number;
  txnType: string;
  /** A return's original bill, or the document a bill was made from */
  sourceId: string | null;
  sourceRef: string | null;
  /** Cheque number (or other reference of the payment) */
  reference: string | null;
  /** Documents: 'open' or 'converted' (and into which bill) */
  docStatus: 'open' | 'converted' | null;
  convertedToId: string | null;
  convertedToRef: string | null;
  refNumber: string | null;
  partyId: string | null;
  partyName: string;
  partyDeleted: boolean;
  walkInName: string | null;
  txnDate: string;
  txnTimeSeconds: number | null;
  dueDate: string | null;
  description: string | null;
  paymentTypeId: string | null;
  lines: BillLineDetail[];
  subtotalPaise: number;
  discountPctMilli: number;
  discountPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  paidPaise: number;
  linkedPaise: number;
  duePaise: number;
  status: PayStatus;
  deleted: boolean;
  links: LinkDetail[];
}

export interface BillFilter {
  txnType: BillKind | 'payment_in' | 'payment_out';
  from?: string;
  to?: string;
  partyId?: string;
  status?: PayStatus;
  deleted?: boolean;
  limit?: number;
}

export interface BillRow {
  id: string;
  txnType: string;
  refNumber: string | null;
  txnDate: string;
  partyName: string;
  totalPaise: number;
  receivedPaise: number;
  duePaise: number;
  status: PayStatus;
  deletedAt: string | null;
  /** Documents: 'open' or 'converted' */
  docStatus: 'open' | 'converted' | null;
}

export interface BillList {
  rows: BillRow[];
  count: number;
  totalPaise: number;
  receivedPaise: number;
  duePaise: number;
}

export interface UnpaidBill {
  id: string;
  refNumber: string | null;
  txnDate: string;
  totalPaise: number;
  duePaise: number;
}

// ----------------------------------------------------------------- payments

export interface PaymentInput {
  id: string;
  version?: number;
  kind: 'in' | 'out';
  partyId: string;
  amountPaise: number;
  paymentTypeId: string | null;
  /** Cheque number (or other reference of the payment) */
  reference?: string | null;
  txnDate: string;
  txnTimeSeconds: number;
  description: string | null;
  links: { billId: string; amountPaise: number }[];
}

export interface PaymentDetail {
  id: string;
  version: number;
  reference: string | null;
  kind: 'in' | 'out';
  refNumber: string | null;
  partyId: string | null;
  partyName: string;
  amountPaise: number;
  paymentTypeId: string | null;
  txnDate: string;
  txnTimeSeconds: number | null;
  description: string | null;
  deleted: boolean;
  links: LinkDetail[];
}

// ------------------------------------------------------------------ reports

export interface Dashboard {
  today: string;
  salesCount: number;
  salesTotalPaise: number;
  receivedTodayPaise: number;
  toCollectPaise: number;
  topToCollect: PartyOption[];
  lowStock: ItemRow[];
}

export interface SalesDayRow {
  date: string;
  count: number;
  totalPaise: number;
  receivedPaise: number;
  unpaidPaise: number;
}

export interface SalesByDay {
  rows: SalesDayRow[];
  totals: Omit<SalesDayRow, 'date'>;
}

export interface PartyBalances {
  rows: PartyRow[];
  toCollectPaise: number;
  toPayPaise: number;
  netPaise: number;
}

export interface StockRow {
  id: string;
  name: string;
  unitShort: string | null;
  stockMilli: number;
  purchasePricePaise: number;
  valuePaise: number;
}

export interface StockSummary {
  rows: StockRow[];
  totalQtyMilli: number;
  totalValuePaise: number;
}

export interface DayBookRow {
  id: string;
  txnType: string;
  refNumber: string | null;
  partyName: string;
  totalPaise: number;
  paidPaise: number;
  balancePaise: number;
  timeSeconds: number | null;
}

export interface DayBook {
  date: string;
  rows: DayBookRow[];
  adjustments: { id: string; itemName: string; type: string; quantityMilli: number; description: string | null }[];
  totalsByType: Record<string, { count: number; totalPaise: number; paidPaise: number }>;
}

// ----------------------------------------------------------------- settings

export interface BusinessProfile {
  id: string | null;
  version: number;
  name: string;
  phone: string | null;
  address: string | null;
  logoDataUrl: string | null;
}

export interface BusinessProfileInput {
  name: string;
  phone: string | null;
  address: string | null;
  /** undefined = keep, null = remove, string = new logo as a data URL. */
  logoDataUrl?: string | null;
}

export interface AppSettings {
  roundOffDefault: boolean;
  defaultPaymentTypeId: string | null;
  /**
   * The saved party new sales start with (counter sales). The setting if set, else a
   * party named "Cash Sale" (any case). null when neither exists.
   */
  counterPartyId: string | null;
}

/** Old bills put back to the paid / balance the old program showed. */
export interface OldBillsRestoreResult {
  linksRemoved: number;
  billsTouched: number;
  billsChanged: number;
  ranAt: string;
}

export interface OldPaymentLinkResult {
  /** Old sale bills whose paid / partial / unpaid status changed. */
  billsChanged: number;
  /** New links written by this run (0 when nothing changed). */
  linksAdded: number;
  /** Total of all old payments now set against old bills. */
  amountLinkedPaise: number;
  /** When the step ran (UTC ISO). */
  ranAt: string;
}

// --------------------------------------------------------------------- home

export interface HomeSeriesPoint {
  /** 'YYYY-MM-DD', or 'YYYY-MM' when byMonth */
  k: string;
  v: number;
}

export interface HomeParties {
  totalPaise: number;
  count: number;
  top: { id: string; name: string; amountPaise: number }[];
  more: number;
}

export interface HomeSummary {
  today: { date: string; salesPaise: number; bills: number; receivedPaise: number };
  sales: { totalPaise: number; count: number; prevTotalPaise: number | null; changePct: number | null; series: HomeSeriesPoint[]; byMonth: boolean };
  expenses: { totalPaise: number; count: number; series: HomeSeriesPoint[]; byMonth: boolean };
  purchases: { totalPaise: number; count: number };
  receive: HomeParties;
  pay: HomeParties;
  stockValuePaise: number;
  lowStock: { count: number; top: { id: string; name: string; stockMilli: number; minStockMilli: number; unitShort: string | null }[] };
  /** Bills still owed whose due date is today / already passed (see partiesOwed) */
  due: { dueToday: { count: number; amountPaise: number }; overdue: { count: number; amountPaise: number; parties: number } };
  /** Cash payment type(s) only */
  cashInHandPaise: number;
  /** Every payment type (cash, cheque, bank accounts), all dates */
  money: { id: string; name: string; kind: string; amountPaise: number }[];
}
