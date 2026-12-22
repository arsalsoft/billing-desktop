// Every list and report as a table for downloads (Excel, PDF, CSV): the same rows the
// screen shows, all of them (no paging), plus totals.
import { TXN_LABELS, type BillFilter, type EntryItem } from '../shared/api-types';
import { itemText, qtyText } from '../shared/entry-items';
import { rangeForFileName } from '../shared/date-presets';
import { formatDate, formatMoney, isoDate } from '../shared/format';
import type { Db } from './open';
import { buildBusinessReport, stockSummaryTable } from './reports/business';
import { daySummary, type DaySummary } from './flows/day-closing';
import { reportDef, type ReportId, type ReportParams } from '../shared/report-catalog';
import { listBills } from './queries/bills';
import { expensesByCategory } from './queries/expenses';
import { itemHistory, listItems } from './queries/items';
import { listParties, partyStatement } from './queries/parties';
import { RECORD_KIND_LABELS, listRecords, type RecordFilter } from './queries/records';
import { dayBook, partyBalances, salesByDay, stockSummary, dateRange } from './queries/reports';

export type ColumnType = 'text' | 'money' | 'qty' | 'date' | 'time' | 'number' | 'percent';

/**
 * Optional keys a row may carry besides its columns (never shown as columns):
 * _style 'section' | 'total' | 'indent' for statements like Profit and loss;
 * _open 'sale:<id>' | 'purchase:<id>' | 'party:<id>' | 'item:<id>' for opening the entry on screen.
 */
export type RowStyle = 'section' | 'total' | 'indent';

export interface ExportColumn {
  key: string;
  header: string;
  type: ColumnType;
  /** Excel width in characters. */
  width?: number;
}

export type Cell = string | number | null;

export interface ExportTable {
  /** "Sales", "Records", ... used in the title and file name. */
  title: string;
  /** "2026-12-01 to 2026-12-18" for the file name. */
  rangeName: string;
  /** "01/12/2026 – 18/12/2026" (or "All dates", or a single date). */
  rangeText: string;
  /** Filters used, for the PDF header. */
  filters: string[];
  columns: ExportColumn[];
  rows: Record<string, Cell>[];
  /** Totals row (same keys); null when a total makes no sense. */
  totals: Record<string, Cell> | null;
  /** Extra lines under the table, e.g. "Net: Rs 1,200.00". */
  notes: string[];
  /** Wide tables print on landscape pages. */
  landscape: boolean;
}

export type ExportRequest =
  | { kind: 'records'; filter: RecordFilter; filterText?: string[] }
  | { kind: 'bills'; filter: BillFilter; filterText?: string[] }
  | { kind: 'parties'; search?: string; sort?: 'balance' | 'name' }
  | { kind: 'items'; search?: string; lowOnly?: boolean }
  | { kind: 'statement'; partyId: string; from: string | null; to: string | null }
  | { kind: 'itemHistory'; itemId: string; from: string | null; to: string | null }
  | { kind: 'salesByDay'; from: string | null; to: string | null; type?: 'sale' | 'purchase' }
  | { kind: 'expensesByCategory'; from: string | null; to: string | null }
  | { kind: 'partyBalances' }
  | { kind: 'stock' }
  | { kind: 'dayBook'; date: string }
  | { kind: 'report'; id: ReportId; params: ReportParams };

const rangeTextOf = (from: string | null, to: string | null) =>
  !from && !to ? 'All dates' : from === to ? formatDate(from) : `${formatDate(from) || '…'} – ${formatDate(to) || '…'}`;

const BILL_TITLES: Record<string, string> = { sale: 'Sales', purchase: 'Purchases', payment_in: 'Money received', payment_out: 'Money paid' };

/** Full date range of the data when a report needs real dates for "All dates". */
function realRange(db: Db, from: string | null, to: string | null) {
  if (from && to) return { from, to };
  const r = dateRange(db);
  return { from: from ?? r.from ?? '2000-01-01', to: to ?? r.to ?? '2000-01-01' };
}

export function buildExportTable(db: Db, req: ExportRequest): ExportTable {
  const base = (title: string, from: string | null, to: string | null): Omit<ExportTable, 'columns' | 'rows' | 'totals'> => ({
    title,
    rangeName: rangeForFileName(from, to),
    rangeText: rangeTextOf(from, to),
    filters: [],
    notes: [],
    landscape: false,
  });

  switch (req.kind) {
    case 'report':
      return buildReport(db, req.id, req.params);
    case 'records': {
      const r = listRecords(db, req.filter);
      const t = r.totals;
      return {
        ...base('Records', req.filter.from ?? null, req.filter.to ?? null),
        filters: req.filterText ?? [],
        landscape: true,
        columns: [
          { key: 'date', header: 'Date', type: 'date', width: 12 },
          { key: 'time', header: 'Time', type: 'time', width: 7 },
          { key: 'type', header: 'Type', type: 'text', width: 16 },
          { key: 'number', header: 'No.', type: 'text', width: 9 },
          { key: 'party', header: 'Party / item', type: 'text', width: 28 },
          { key: 'items', header: 'Items', type: 'text', width: 44 },
          { key: 'amount', header: 'Amount', type: 'money', width: 14 },
          { key: 'paid', header: 'Received / paid', type: 'money', width: 14 },
          { key: 'balance', header: 'Balance', type: 'money', width: 14 },
          { key: 'paymentType', header: 'Payment type', type: 'text', width: 12 },
          { key: 'note', header: 'Note', type: 'text', width: 30 },
        ],
        rows: r.rows.map((x) => ({
          date: x.date,
          time: x.timeSeconds,
          type: (x.type === 'opening_stock' ? 'Opening stock' : x.kind === 'document' ? (TXN_LABELS[x.type] ?? x.type) : RECORD_KIND_LABELS[x.kind]) + (x.deleted ? ' (deleted)' : ''),
          number: x.number,
          party: x.party,
          items: itemsText(x.items),
          amount: x.amountPaise,
          paid: x.source === 'adjustment' ? null : x.paidPaise,
          balance: x.source === 'adjustment' ? null : x.balancePaise,
          paymentType: x.paymentType,
          note: x.note,
        })),
        totals: null,
        notes: [
          `Entries: ${t.count}`,
          `Sales: ${rs(t.salesPaise)}`,
          `Purchases: ${rs(t.purchasesPaise)}`,
          `Money in: ${rs(t.moneyInPaise)}`,
          `Money out: ${rs(t.moneyOutPaise)}`,
          `Expenses: ${rs(t.expensesPaise)}`,
          `Net (in - out - expenses): ${rs(t.netPaise)}`,
        ],
      };
    }
    case 'bills': {
      const f = req.filter;
      const isPayment = f.txnType === 'payment_in' || f.txnType === 'payment_out';
      const l = listBills(db, { ...f, limit: 1_000_000 });
      const title = f.deleted ? `Deleted ${BILL_TITLES[f.txnType].toLowerCase()}` : BILL_TITLES[f.txnType];
      return {
        ...base(title, f.from ?? null, f.to ?? null),
        filters: req.filterText ?? [],
        columns: [
          { key: 'date', header: 'Date', type: 'date', width: 12 },
          { key: 'number', header: 'No.', type: 'text', width: 10 },
          { key: 'party', header: 'Party', type: 'text', width: 30 },
          { key: 'total', header: isPayment ? 'Amount' : 'Total', type: 'money', width: 14 },
          { key: 'received', header: isPayment ? 'Set against bills' : f.txnType === 'purchase' ? 'Paid' : 'Received', type: 'money', width: 16 },
          { key: 'due', header: isPayment ? 'Advance' : 'Due', type: 'money', width: 14 },
          ...(isPayment ? [] : [{ key: 'status', header: 'Status', type: 'text' as const, width: 10 }]),
        ],
        rows: l.rows.map((b) => ({
          date: b.txnDate,
          number: b.refNumber,
          party: b.partyName,
          total: b.totalPaise,
          received: isPayment ? b.totalPaise - b.duePaise : b.receivedPaise,
          due: b.duePaise,
          status: b.status === 'partial' ? 'Part paid' : b.status === 'paid' ? 'Paid' : 'Unpaid',
        })),
        totals: { date: `${l.count} entries`, total: l.totalPaise, received: isPayment ? l.totalPaise - l.duePaise : l.receivedPaise, due: l.duePaise },
      };
    }
    case 'parties': {
      const rows = listParties(db, { search: req.search, sort: req.sort });
      return {
        ...base('Parties', null, null),
        rangeName: 'list',
        rangeText: 'Today',
        filters: req.search ? [`Search: ${req.search}`] : [],
        columns: [
          { key: 'name', header: 'Name', type: 'text', width: 30 },
          { key: 'phone', header: 'Phone', type: 'text', width: 16 },
          { key: 'type', header: 'Type', type: 'text', width: 10 },
          { key: 'lastBill', header: 'Last bill', type: 'date', width: 12 },
          { key: 'balance', header: 'Balance (+ to collect, - to pay)', type: 'money', width: 18 },
        ],
        rows: rows.map((p) => ({ name: p.name, phone: p.phone, type: p.partyType, lastBill: p.lastBillDate, balance: p.balancePaise })),
        totals: { name: `${rows.length} parties`, balance: rows.reduce((a, p) => a + p.balancePaise, 0) },
      };
    }
    case 'items': {
      const rows = listItems(db, { search: req.search, lowOnly: req.lowOnly });
      return {
        ...base(req.lowOnly ? 'Low stock items' : 'Items', null, null),
        rangeName: 'list',
        rangeText: 'Today',
        filters: req.search ? [`Search: ${req.search}`] : [],
        columns: [
          { key: 'name', header: 'Name', type: 'text', width: 30 },
          { key: 'code', header: 'Code', type: 'text', width: 10 },
          { key: 'category', header: 'Category', type: 'text', width: 14 },
          { key: 'sale', header: 'Sale price', type: 'money', width: 12 },
          { key: 'purchase', header: 'Purchase price', type: 'money', width: 14 },
          { key: 'stock', header: 'Stock', type: 'qty', width: 10 },
          { key: 'unit', header: 'Unit', type: 'text', width: 8 },
        ],
        rows: rows.map((i) => ({ name: i.name, code: i.code, category: i.categoryName, sale: i.salePricePaise, purchase: i.purchasePricePaise, stock: i.stockMilli, unit: i.unitShort })),
        totals: { name: `${rows.length} items`, stock: rows.reduce((a, i) => a + i.stockMilli, 0) },
      };
    }
    case 'statement': {
      const { from, to } = realRange(db, req.from, req.to);
      const st = partyStatement(db, req.partyId, from, to);
      if (!st) throw new Error('Party not found.');
      return {
        ...base(`Statement ${st.party.name}`, req.from, req.to),
        filters: [`Party: ${st.party.name}${st.party.phone ? ` (${st.party.phone})` : ''}`],
        landscape: true,
        columns: [
          { key: 'date', header: 'Date', type: 'date', width: 12 },
          { key: 'entry', header: 'Entry', type: 'text', width: 16 },
          { key: 'number', header: 'No.', type: 'text', width: 9 },
          { key: 'items', header: 'Items', type: 'text', width: 44 },
          { key: 'note', header: 'Note', type: 'text', width: 20 },
          { key: 'amount', header: 'Amount', type: 'money', width: 14 },
          { key: 'paid', header: 'Received / paid', type: 'money', width: 14 },
          { key: 'more', header: 'Owes more', type: 'money', width: 14 },
          { key: 'less', header: 'Owes less', type: 'money', width: 14 },
          { key: 'balance', header: 'Balance', type: 'money', width: 14 },
        ],
        rows: [
          { date: from, entry: 'Brought forward', balance: st.openingPaise },
          ...st.rows.map((r) => ({
            date: r.date,
            entry: TXN_LABELS[r.txnType] ?? r.txnType,
            number: r.refNumber,
            items: itemsText(r.items),
            note: r.description,
            amount: r.totalPaise,
            paid: r.txnType === 'party_opening_balance' ? null : r.paidPaise,
            more: r.effectPaise > 0 ? r.effectPaise : null,
            less: r.effectPaise < 0 ? -r.effectPaise : null,
            balance: r.runningPaise,
          })),
        ],
        totals: {
          entry: 'Closing balance',
          more: st.rows.reduce((a, r) => a + Math.max(0, r.effectPaise), 0),
          less: st.rows.reduce((a, r) => a + Math.max(0, -r.effectPaise), 0),
          balance: st.closingPaise,
        },
        notes: st.items.map((i) => `${i.side === 'sold' ? 'Bought' : 'Supplied'}: ${i.name} ${qtyText(i)}, ${rs(i.totalPaise)}`),
      };
    }
    case 'itemHistory': {
      const all = itemHistory(db, req.itemId);
      const rows = all.filter((r) => (!req.from || r.date >= req.from) && (!req.to || r.date <= req.to));
      const name = (db.prepare(`SELECT name FROM items WHERE id = ?`).get(req.itemId) as { name: string } | undefined)?.name ?? '';
      return {
        ...base(`Stock history ${name}`, req.from, req.to),
        filters: [`Item: ${name}`],
        columns: [
          { key: 'date', header: 'Date', type: 'date', width: 12 },
          { key: 'entry', header: 'Entry', type: 'text', width: 16 },
          { key: 'number', header: 'No.', type: 'text', width: 9 },
          { key: 'party', header: 'Party / reason', type: 'text', width: 28 },
          { key: 'in', header: 'In', type: 'qty', width: 10 },
          { key: 'out', header: 'Out', type: 'qty', width: 10 },
          { key: 'after', header: 'Stock after', type: 'qty', width: 12 },
        ],
        rows: rows.map((r) => ({
          date: r.date,
          entry: r.label,
          number: r.refNumber,
          party: r.partyName,
          in: r.changeMilli > 0 ? r.changeMilli : null,
          out: r.changeMilli < 0 ? -r.changeMilli : null,
          after: r.runningMilli,
        })),
        totals: {
          entry: `${rows.length} entries`,
          in: rows.reduce((a, r) => a + Math.max(0, r.changeMilli), 0),
          out: rows.reduce((a, r) => a + Math.max(0, -r.changeMilli), 0),
        },
      };
    }
    case 'salesByDay': {
      const type = req.type ?? 'sale';
      const { from, to } = realRange(db, req.from, req.to);
      const r = salesByDay(db, from, to, type);
      return {
        ...base(type === 'sale' ? 'Sales by day' : 'Purchases by day', req.from, req.to),
        columns: [
          { key: 'date', header: 'Date', type: 'date', width: 12 },
          { key: 'count', header: 'Bills', type: 'number', width: 8 },
          { key: 'total', header: 'Total', type: 'money', width: 16 },
          { key: 'received', header: type === 'sale' ? 'Received' : 'Paid', type: 'money', width: 16 },
          { key: 'unpaid', header: 'Unpaid', type: 'money', width: 16 },
        ],
        rows: r.rows.map((d) => ({ date: d.date, count: d.count, total: d.totalPaise, received: d.receivedPaise, unpaid: d.unpaidPaise })),
        totals: { date: `${r.rows.length} days`, count: r.totals.count, total: r.totals.totalPaise, received: r.totals.receivedPaise, unpaid: r.totals.unpaidPaise },
      };
    }
    case 'expensesByCategory': {
      const r = expensesByCategory(db, req.from, req.to);
      return {
        ...base('Expenses by category', req.from, req.to),
        columns: [
          { key: 'category', header: 'Category', type: 'text', width: 26 },
          { key: 'count', header: 'Entries', type: 'number', width: 9 },
          { key: 'total', header: 'Total', type: 'money', width: 16 },
        ],
        rows: r.rows.map((x) => ({ category: x.category, count: x.count, total: x.totalPaise })),
        totals: { category: 'Total', count: r.count, total: r.totalPaise },
      };
    }
    case 'partyBalances': {
      const r = partyBalances(db);
      return {
        ...base('Party balances', null, null),
        rangeName: 'today',
        rangeText: 'Today',
        columns: [
          { key: 'name', header: 'Party', type: 'text', width: 30 },
          { key: 'phone', header: 'Phone', type: 'text', width: 16 },
          { key: 'lastBill', header: 'Last bill', type: 'date', width: 12 },
          { key: 'balance', header: 'Balance (+ to collect, - to pay)', type: 'money', width: 18 },
        ],
        rows: r.rows.map((p) => ({ name: p.name, phone: p.phone, lastBill: p.lastBillDate, balance: p.balancePaise })),
        totals: { name: `${r.rows.length} parties`, balance: r.netPaise },
        notes: [`To collect: ${rs(r.toCollectPaise)}`, `To pay: ${rs(r.toPayPaise)}`, `Net: ${rs(r.netPaise)}`],
      };
    }
    case 'stock':
      return stockSummaryTable(db);
    case 'dayBook': {
      const r = dayBook(db, req.date);
      return {
        ...base('Day book', req.date, req.date),
        columns: [
          { key: 'time', header: 'Time', type: 'time', width: 7 },
          { key: 'entry', header: 'Entry', type: 'text', width: 16 },
          { key: 'number', header: 'No.', type: 'text', width: 9 },
          { key: 'party', header: 'Party / item', type: 'text', width: 30 },
          { key: 'total', header: 'Total', type: 'money', width: 14 },
          { key: 'paid', header: 'Paid', type: 'money', width: 14 },
          { key: 'unpaid', header: 'Unpaid', type: 'money', width: 14 },
        ],
        rows: [
          ...r.rows.map((x) => ({ time: x.timeSeconds, entry: TXN_LABELS[x.txnType] ?? x.txnType, number: x.refNumber, party: x.partyName, total: x.totalPaise, paid: x.paidPaise, unpaid: x.balancePaise })),
          ...r.adjustments.map((a) => ({ entry: a.type === 'reduce' ? 'Stock removed' : a.type === 'add' ? 'Stock added' : 'Opening stock', party: `${a.itemName}: ${a.quantityMilli / 1000}${a.description ? ` (${a.description})` : ''}` })),
        ],
        totals: null,
        notes: Object.entries(r.totalsByType).map(([type, t]) => `${TXN_LABELS[type] ?? type}: ${t.count} · ${rs(t.totalPaise)}`),
      };
    }
  }
}

const rs = (paise: number) => formatMoney(paise);
const itemsText = (items: EntryItem[]) => items.map(itemText).join(', ') || null;

/** "Sales 2026-12-01 to 2026-12-18" (no extension), safe for Windows. */
export function exportFileBase(t: ExportTable): string {
  return `${t.title} ${t.rangeName}`.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** A report of the Reports screen as a table (the same for screen, Excel, PDF and print). */
export function buildReport(db: Db, id: ReportId, p: ReportParams): ExportTable {
  const named = (t: ExportTable) => ({ ...t, title: t.title.startsWith('Statement') ? t.title : reportDef(id).title });
  switch (id) {
    case 'sale':
    case 'purchase':
      return named(buildExportTable(db, { kind: 'salesByDay', from: p.from, to: p.to, type: id }));
    case 'dayBook':
      return named(buildExportTable(db, { kind: 'dayBook', date: p.date ?? p.to ?? p.from ?? '' }));
    case 'statement':
      if (!p.partyId) throw new Error('Pick a party.');
      return buildExportTable(db, { kind: 'statement', partyId: p.partyId, from: p.from, to: p.to });
    case 'expenseCategory':
      return named(buildExportTable(db, { kind: 'expensesByCategory', from: p.from, to: p.to }));
    case 'allTransactions':
      return buildExportTable(db, { kind: 'records', filter: { from: p.from, to: p.to } });
    case 'daySummary':
      return daySummaryTable(daySummary(db, p.date ?? p.today ?? isoDate()));
    default:
      return buildBusinessReport(db, id, p);
  }
}

/** One page for the end of the day: what was sold and taken, and the cash count. */
export function daySummaryTable(d: DaySummary): ExportTable {
  const row = (label: string, amount: number | null, style?: string, count?: number) => ({ label, count: count ?? null, amount, ...(style ? { _style: style } : {}) });
  const rows = [
    row('Sales', null, 'section'),
    row('Bills', d.sales.totalPaise, 'indent', d.sales.count),
    row('Paid in cash', d.sales.cashPaise, 'indent'),
    row('Paid by cheque / bank', d.sales.otherPaidPaise, 'indent'),
    row('Credit given (left unpaid)', d.sales.creditPaise, 'indent'),
    row('Money taken', null, 'section'),
    row('Received from parties', d.paymentsIn.totalPaise, 'indent', d.paymentsIn.count),
    row('of which cash', d.paymentsIn.cashPaise, 'indent'),
    row('Money paid', null, 'section'),
    row('Paid to parties', d.paymentsOut.totalPaise, 'indent', d.paymentsOut.count),
    row('Purchases', d.purchases.totalPaise, 'indent', d.purchases.count),
    row('Expenses', d.expenses.totalPaise, 'indent', d.expenses.count),
    row('Cash', null, 'section'),
    row('Opening cash in drawer', d.openingPaise, 'indent'),
    row('Cash in', d.cashInPaise, 'indent'),
    row('Cash out (cash expenses included)', d.cashOutPaise, 'indent'),
    row('Cash expected in the drawer', d.expectedPaise, 'total'),
    ...(d.closing
      ? [
          row('Cash counted', d.closing.countedPaise, 'indent'),
          row(d.closing.differencePaise < 0 ? 'Short' : d.closing.differencePaise > 0 ? 'Extra' : 'Difference', Math.abs(d.closing.differencePaise), 'total'),
        ]
      : []),
  ];
  return {
    title: 'Day summary',
    rangeName: d.date,
    rangeText: formatDate(d.date),
    filters: [],
    columns: [
      { key: 'label', header: 'Particulars', type: 'text', width: 40 },
      { key: 'count', header: 'Count', type: 'number', width: 8 },
      { key: 'amount', header: 'Amount', type: 'money', width: 18 },
    ],
    rows,
    totals: null,
    notes: d.closing
      ? [`Closed by ${d.closing.userName} at ${new Date(d.closing.closedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`, ...(d.closing.note ? [`Note: ${d.closing.note}`] : [])]
      : ['The day is not closed yet.'],
    landscape: false,
  };
}
