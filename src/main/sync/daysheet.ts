// Day sheets: a readable copy of each change, on the sheet for the entry's own date.
// One row per bill / payment / item / party change; edits and deletes add new rows,
// old rows are never rewritten. Only the device that made the change writes it.
import type { Db } from '../../db/open';
import { TXN_LABELS } from '../../shared/api-types';
import type { OutboxRow } from './rows';

export const DAY_TABS = ['Sales', 'Payments', 'Items', 'Parties', 'Other'] as const;
export type DayTab = (typeof DAY_TABS)[number];

export const DAY_HEADERS: Record<DayTab, string[]> = {
  Sales: ['Change', 'Saved at', 'Bill date', 'Bill no.', 'Party', 'Items', 'Total', 'Received', 'Balance', 'Note'],
  Payments: ['Change', 'Saved at', 'Date', 'No.', 'Kind', 'Party', 'Amount', 'Note'],
  Items: ['Change', 'Saved at', 'Item', 'Code', 'Sale price', 'Purchase price', 'Minimum stock'],
  Parties: ['Change', 'Saved at', 'Party', 'Phone', 'Type', 'Address', 'Opening balance'],
  Other: ['Change', 'Saved at', 'Date', 'What', 'Details', 'Amount'],
};

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "12 December": numbered so the month folders sort in order. */
export const monthFolderName = (month: number) => `${String(month).padStart(2, '0')} ${MONTHS[month - 1]}`;

export interface DayEntry {
  date: string; // YYYY-MM-DD
  tab: DayTab;
  row: (string | number)[];
}

const rupees = (paise: unknown) => Math.round(Number(paise ?? 0)) / 100;
/** Local date and time of a UTC ISO time. */
function localStamp(iso: unknown): { day: string; time: string } {
  const d = new Date(String(iso ?? ''));
  if (Number.isNaN(d.getTime())) return { day: '', time: '' };
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { day, time: `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` };
}

/** Tables shown on day sheets. Others (lines, links, lookups, settings) are part of these or not for people. */
const SHOWN = new Set(['transactions', 'items', 'parties', 'stock_adjustments']);

export function needsDaySheet(table: string): boolean {
  return SHOWN.has(table);
}

/** The readable row for one pushed change, or null when it is not shown on day sheets. */
export function dayEntryFor(db: Db, o: OutboxRow): DayEntry | null {
  if (!SHOWN.has(o.table_name)) return null;
  const p = JSON.parse(o.payload) as Record<string, any>;
  const change = o.operation === 'insert' ? 'new' : o.operation === 'delete' ? 'deleted' : 'edited';
  const saved = localStamp(p.updated_at);
  const partyName = (id: unknown) =>
    id ? ((db.prepare(`SELECT name FROM parties WHERE id = ?`).get(id) as { name: string } | undefined)?.name ?? '') : '';

  if (o.table_name === 'transactions') {
    const party = p.party_display_name ?? partyName(p.party_id) ?? '';
    if (p.txn_type === 'sale') {
      const lines = db
        .prepare(
          `SELECT COALESCE(i.name, l.description, '') AS name, l.quantity_milli AS q FROM transaction_lines l
           LEFT JOIN items i ON i.id = l.item_id WHERE l.transaction_id = ? AND l.deleted_at IS NULL ORDER BY l.line_no`,
        )
        .all(p.id) as { name: string; q: number }[];
      const items = lines.map((l) => `${l.q / 1000} x ${l.name}`).join(', ');
      return {
        date: p.txn_date,
        tab: 'Sales',
        row: [change, saved.time, p.txn_date, p.ref_number ?? '', party || 'Walk-in', items, rupees(p.total_paise), rupees(p.paid_paise), rupees(p.balance_paise), p.description ?? ''],
      };
    }
    if (p.txn_type === 'payment_in' || p.txn_type === 'payment_out') {
      return {
        date: p.txn_date,
        tab: 'Payments',
        row: [change, saved.time, p.txn_date, p.ref_number ?? '', p.txn_type === 'payment_in' ? 'Payment in' : 'Payment out', party, rupees(p.paid_paise), p.description ?? ''],
      };
    }
    return {
      date: p.txn_date,
      tab: 'Other',
      row: [change, saved.time, p.txn_date, TXN_LABELS[p.txn_type] ?? p.txn_type, `${party}${p.ref_number ? ` · No. ${p.ref_number}` : ''}`, rupees(p.total_paise)],
    };
  }
  if (o.table_name === 'stock_adjustments') {
    const item = (db.prepare(`SELECT name FROM items WHERE id = ?`).get(p.item_id) as { name: string } | undefined)?.name ?? '';
    const what = p.adjustment_type === 'opening_stock' ? 'Opening stock' : p.adjustment_type === 'reduce' ? 'Stock removed' : 'Stock added';
    return {
      date: p.adjustment_date,
      tab: 'Other',
      row: [change, saved.time, p.adjustment_date, what, `${item}: ${p.quantity_milli / 1000}${p.description ? ` (${p.description})` : ''}`, ''],
    };
  }
  if (o.table_name === 'items') {
    return {
      date: saved.day,
      tab: 'Items',
      row: [change, saved.time, p.name, p.code ?? '', rupees(p.sale_price_paise), rupees(p.purchase_price_paise), (p.min_stock_qty_milli ?? 0) / 1000],
    };
  }
  return {
    date: saved.day,
    tab: 'Parties',
    row: [change, saved.time, p.name, p.phone ?? '', p.party_type, p.address ?? '', rupees(p.opening_balance_paise)],
  };
}
