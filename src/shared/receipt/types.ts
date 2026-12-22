import type { EntryItem, PartyItemTotal, PartyTotals } from '../api-types';
import { BILL_KINDS, type BillKind } from '../bill-kinds';
// What a receipt shows. Built from the database in the main process (src/db/queries/receipt.ts),
// turned into HTML by render.ts (used for printing, PDF and the settings preview).
// A receipt shows only the SHOP: never the software maker.

export type Paper = 'thermal80' | 'thermal58' | 'a4' | 'a5';

export const PAPERS: { paper: Paper; label: string; thermal: boolean; widthMm: number; chars?: number }[] = [
  { paper: 'thermal80', label: 'Thermal 80 mm (48 characters)', thermal: true, widthMm: 80, chars: 48 },
  { paper: 'thermal58', label: 'Thermal 58 mm (32 characters)', thermal: true, widthMm: 58, chars: 32 },
  { paper: 'a4', label: 'A4', thermal: false, widthMm: 210 },
  { paper: 'a5', label: 'A5', thermal: false, widthMm: 148 },
];

export const isThermal = (p: Paper) => p === 'thermal80' || p === 'thermal58';

export interface ReceiptShow {
  /** The shop's logo. Off unless switched on here (up to 0.2.7 it was `logo`, on for every shop). */
  shopLogo: boolean;
  phone: boolean;
  address: boolean;
  previousBalance: boolean;
  youSave: boolean;
  note: boolean;
  terms: boolean;
  signature: boolean;
  unit: boolean;
}

export interface ReceiptSettings {
  paper: Paper;
  copies: number;
  printAfterSave: boolean;
  /** The receipt opens on the screen after a bill or payment is saved. */
  showAfterSave: boolean;
  /** Printer names from the system list; null = system default printer. */
  thermalPrinter: string | null;
  pagePrinter: string | null;
  show: ReceiptShow;
  titles: { sale: string; purchase: string; paymentIn: string; paymentOut: string; statement: string };
  /** Line under the shop name, e.g. what the shop sells. */
  headerLine: string;
  terms: string;
  footer: string;
}

export const DEFAULT_RECEIPT_SETTINGS: ReceiptSettings = {
  paper: 'thermal80',
  copies: 1,
  printAfterSave: true,
  showAfterSave: true,
  thermalPrinter: null,
  pagePrinter: null,
  show: {
    shopLogo: false,
    phone: true,
    address: true,
    previousBalance: true,
    youSave: true,
    note: true,
    terms: true,
    signature: true,
    unit: true,
  },
  titles: { sale: 'Invoice', purchase: 'Purchase', paymentIn: 'Payment Receipt', paymentOut: 'Payment Out', statement: 'Statement' },
  headerLine: '',
  terms: 'Thanks for doing business with us!',
  footer: '',
};

/** Fills gaps in stored settings with defaults (older or partial saves). */
export function withReceiptDefaults(s: Partial<ReceiptSettings> | null | undefined): ReceiptSettings {
  const d = DEFAULT_RECEIPT_SETTINGS;
  const paper = PAPERS.some((p) => p.paper === s?.paper) ? (s!.paper as Paper) : d.paper;
  const copies = Number.isInteger(s?.copies) && s!.copies! >= 1 && s!.copies! <= 9 ? s!.copies! : d.copies;
  return {
    paper,
    copies,
    printAfterSave: typeof s?.printAfterSave === 'boolean' ? s.printAfterSave : d.printAfterSave,
    showAfterSave: typeof s?.showAfterSave === 'boolean' ? s.showAfterSave : d.showAfterSave,
    thermalPrinter: typeof s?.thermalPrinter === 'string' && s.thermalPrinter ? s.thermalPrinter : null,
    pagePrinter: typeof s?.pagePrinter === 'string' && s.pagePrinter ? s.pagePrinter : null,
    show: Object.fromEntries(
      Object.entries(d.show).map(([k, v]) => [k, typeof s?.show?.[k as keyof ReceiptShow] === 'boolean' ? s.show[k as keyof ReceiptShow] : v]),
    ) as unknown as ReceiptShow,
    titles: { ...d.titles, ...(s?.titles ?? {}) },
    headerLine: typeof s?.headerLine === 'string' ? s.headerLine : d.headerLine,
    terms: typeof s?.terms === 'string' ? s.terms : d.terms,
    footer: typeof s?.footer === 'string' ? s.footer : d.footer,
  };
}

export interface ReceiptShop {
  name: string;
  phone: string | null;
  address: string | null;
  logoDataUrl: string | null;
}

export interface ReceiptLine {
  name: string;
  quantityMilli: number;
  unit: string | null;
  pricePaise: number;
  amountPaise: number;
}

export interface SaleReceipt {
  kind: 'sale';
  /** A sale or purchase bill, a document (estimate, order, challan) or a return (credit / debit note). */
  billType: BillKind;
  shop: ReceiptShop;
  number: string | null;
  date: string; // YYYY-MM-DD
  timeSeconds: number | null;
  customer: { name: string; phone: string | null };
  /** True for a saved party that is not the counter party: show previous / total balance. */
  showBalances: boolean;
  lines: ReceiptLine[];
  subtotalPaise: number;
  discountPctMilli: number;
  discountPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  receivedPaise: number;
  paymentType: string | null;
  /** Total - received on this bill, as saved. */
  billBalancePaise: number;
  /** Party balance before this bill (as of the bill's date and time). */
  previousBalancePaise: number | null;
  /** Previous balance + this bill's balance. */
  totalBalancePaise: number | null;
  note: string | null;
  cancelled: boolean;
}

export interface PaymentReceipt {
  kind: 'payment';
  direction: 'in' | 'out';
  shop: ReceiptShop;
  number: string | null;
  date: string;
  timeSeconds: number | null;
  party: { name: string; phone: string | null };
  amountPaise: number;
  paymentType: string | null;
  /** Bills this payment was set against. */
  bills: { number: string | null; date: string; amountPaise: number }[];
  previousBalancePaise: number;
  balanceAfterPaise: number;
  note: string | null;
  cancelled: boolean;
}

export interface StatementReceipt {
  kind: 'statement';
  shop: ReceiptShop;
  party: { name: string; phone: string | null };
  from: string;
  to: string;
  openingPaise: number;
  rows: {
    date: string;
    txnType: string;
    label: string;
    number: string | null;
    note: string | null;
    amountPaise: number;
    /** Taken or paid with this bill; null where it says nothing new (payments, opening balance) */
    paidPaise: number | null;
    effectPaise: number;
    runningPaise: number;
    items: EntryItem[];
  }[];
  closingPaise: number;
  totals: PartyTotals;
  /** Everything bought in the range, per item */
  items: PartyItemTotal[];
  cancelled: false;
}

export type ReceiptDoc = SaleReceipt | PaymentReceipt | StatementReceipt;

/** What to print: a sale, a payment, or a party statement for a date range. */
export type ReceiptRequest =
  | { kind: 'sale'; id: string }
  | { kind: 'payment'; id: string }
  | { kind: 'statement'; partyId: string; from: string; to: string };

/** File name for a PDF of the receipt (no folders). */
export function receiptFileName(doc: ReceiptDoc, settings: ReceiptSettings): string {
  const clean = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (doc.kind === 'sale') {
    const title = billTitleOf(doc.billType, settings);
    return `${clean(title)} ${clean(doc.number ?? '')}.pdf`.replace(/\s+\./, '.');
  }
  if (doc.kind === 'payment') {
    const title = doc.direction === 'in' ? settings.titles.paymentIn : settings.titles.paymentOut;
    return `${clean(title)} ${clean(doc.number ?? '')}.pdf`.replace(/\s+\./, '.');
  }
  return `${clean(settings.titles.statement)} ${clean(doc.party.name)} ${doc.from} to ${doc.to}.pdf`;
}

/** Printed title of a bill: the shop's own words for sales and purchases, fixed for the rest. */
export function billTitleOf(kind: BillKind, settings: ReceiptSettings): string {
  if (kind === 'sale') return settings.titles.sale;
  if (kind === 'purchase') return settings.titles.purchase;
  return BILL_KINDS[kind].printTitle;
}
