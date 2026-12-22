import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildExportTable, exportFileBase } from '../src/db/exports';
import { addExpenseCategory, deleteExpense, saveExpense } from '../src/db/flows/expenses';
import { getExpense, expensesByCategory } from '../src/db/queries/expenses';
import { listRecords } from '../src/db/queries/records';
import { computeItemStock, computePartyBalance } from '../src/db/ledger';
import { presetRange, rangeForFileName, rangeProblem, rangeText } from '../src/shared/date-presets';
import { renderReportHtml } from '../src/shared/receipt/report-render';
import { tableToCsv, tableToXlsx } from '../src/main/downloads/files';
import { TODAY, balance, makeShop, stock, type Shop } from './fixture';

// ----------------------------------------------------------- date presets

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 10, 0, 0);

describe('date presets', () => {
  it('today, yesterday across a year end', () => {
    expect(presetRange('today', at(2027, 1, 1))).toMatchObject({ from: '2027-01-01', to: '2027-01-01' });
    expect(presetRange('yesterday', at(2027, 1, 1))).toMatchObject({ from: '2026-12-31', to: '2026-12-31' });
  });
  it('weeks start on Monday: on a Monday and on a Sunday', () => {
    // 2026-12-14 is a Monday, 2026-12-20 a Sunday
    expect(presetRange('this_week', at(2026, 12, 14))).toMatchObject({ from: '2026-12-14', to: '2026-12-20' });
    expect(presetRange('this_week', at(2026, 12, 20))).toMatchObject({ from: '2026-12-14', to: '2026-12-20' });
    expect(presetRange('last_week', at(2026, 12, 20))).toMatchObject({ from: '2026-12-07', to: '2026-12-13' });
  });
  it('weeks across month and year ends', () => {
    // Thursday 1 Jan 2026: week from Monday 29 Dec 2025
    expect(presetRange('this_week', at(2026, 1, 1))).toMatchObject({ from: '2025-12-29', to: '2026-01-04' });
    expect(presetRange('last_week', at(2026, 1, 1))).toMatchObject({ from: '2025-12-22', to: '2025-12-28' });
    // Wednesday 1 Oct 2025: week from Monday 29 Sep
    expect(presetRange('this_week', at(2025, 10, 1))).toMatchObject({ from: '2025-09-29', to: '2025-10-05' });
  });
  it('months and years, including February and leap years', () => {
    expect(presetRange('this_month', at(2028, 2, 10))).toMatchObject({ from: '2028-02-01', to: '2028-02-29' });
    expect(presetRange('last_month', at(2026, 3, 31))).toMatchObject({ from: '2026-02-01', to: '2026-02-28' });
    expect(presetRange('last_month', at(2026, 1, 15))).toMatchObject({ from: '2025-12-01', to: '2025-12-31' });
    expect(presetRange('this_year', at(2026, 6, 1))).toMatchObject({ from: '2026-01-01', to: '2026-12-31' });
    expect(presetRange('last_year', at(2026, 6, 1))).toMatchObject({ from: '2025-01-01', to: '2025-12-31' });
    expect(presetRange('all')).toMatchObject({ from: null, to: null });
  });
  it('custom range: from after to is refused; texts', () => {
    expect(rangeProblem('2026-12-18', '2026-12-01')).toMatch(/after/);
    expect(rangeProblem('2026-12-01', '2026-12-18')).toBeNull();
    expect(rangeText({ preset: 'this_month', from: '2026-12-01', to: '2026-12-31' })).toBe('This month (01/12/2026 – 31/12/2026)');
    expect(rangeText({ preset: 'all', from: null, to: null })).toBe('All dates');
    expect(rangeForFileName('2026-12-01', '2026-12-18')).toBe('2026-12-01 to 2026-12-18');
  });
});

// ---------------------------------------------------- purchases, expenses

let s: Shop;
beforeEach(() => {
  s = makeShop();
});
afterEach(() => s.db.close());

const purchase = (over: Record<string, unknown> = {}) =>
  s.sale({
    kind: 'purchase',
    partyId: s.ids.other,
    refNumber: 'SUP-77',
    lines: [{ itemId: s.ids.apple, quantityMilli: 5000, unitId: s.ids.pcs, pricePaise: 7500 }],
    receivedPaise: 0,
    ...over,
  } as never);

describe('purchase bills', () => {
  it('raises stock and what we owe the supplier; keeps the supplier bill number', () => {
    const r = s.api.saveSale(purchase());
    expect(r.refNumber).toBe('SUP-77');
    expect(stock(s, s.ids.apple)).toBe(15_000);
    expect(balance(s, s.ids.other)).toBe(-37_500); // we owe them
    expect(s.api.bill(r.id)).toMatchObject({ txnType: 'purchase', totalPaise: 37_500, status: 'unpaid' });
  });

  it('can update the item purchase price (only when asked)', () => {
    s.api.saveSale(purchase());
    expect(s.api.item(s.ids.apple)!.purchasePricePaise).toBe(8000);
    s.api.saveSale(purchase({ updateItemPrices: true }));
    expect(s.api.item(s.ids.apple)!.purchasePricePaise).toBe(7500);
  });

  it('a purchase makes stock positive again after it went negative; deleting it takes the stock back down', () => {
    s.api.saveSale(s.sale({ lines: [{ itemId: s.ids.apple, quantityMilli: 13_000, unitId: s.ids.pcs, pricePaise: 10000 }] }));
    expect(stock(s, s.ids.apple)).toBe(-3000);
    const p = s.api.saveSale(purchase({ lines: [{ itemId: s.ids.apple, quantityMilli: 10_000, unitId: s.ids.pcs, pricePaise: 7000 }] }));
    expect(stock(s, s.ids.apple)).toBe(7000);
    s.api.deleteSale(p.id);
    expect(stock(s, s.ids.apple)).toBe(-3000);
    expect(balance(s, s.ids.other)).toBe(0);
    s.api.restoreSale(p.id);
    expect(stock(s, s.ids.apple)).toBe(7000);
  });

  it('needs a supplier; edit keeps working; a sale id cannot be saved as a purchase', () => {
    expect(() => s.api.saveSale(purchase({ partyId: null }))).toThrow(/supplier/);
    const input = purchase();
    const r = s.api.saveSale(input);
    const v = s.api.bill(r.id)!.version;
    s.api.saveSale({ ...input, version: v, refNumber: 'SUP-78', lines: [{ ...input.lines[0], id: s.api.bill(r.id)!.lines[0].id, quantityMilli: 2000 }] } as never);
    expect(s.api.bill(r.id)).toMatchObject({ refNumber: 'SUP-78', totalPaise: 15_000 });
    expect(stock(s, s.ids.apple)).toBe(12_000);
    const sale = s.api.saveSale(s.sale());
    expect(() => s.api.saveSale({ ...purchase(), id: sale.id, version: s.api.bill(sale.id)!.version } as never)).toThrow(/not a purchase/);
  });

  it('payment out is set against purchase bills, oldest first', () => {
    const p1 = s.api.saveSale(purchase({ txnDate: '2026-06-01', dueDate: '2026-06-01' }));
    const p2 = s.api.saveSale(purchase({ txnDate: '2026-06-05', dueDate: '2026-06-05' }));
    expect(s.api.unpaidBills(s.ids.other, 'out').map((b) => b.id)).toEqual([p1.id, p2.id]);
    s.api.savePayment(s.payment({ kind: 'out', partyId: s.ids.other, amountPaise: 50_000, links: [{ billId: p1.id, amountPaise: 37_500 }, { billId: p2.id, amountPaise: 12_500 }] }));
    expect(s.api.bill(p1.id)!.status).toBe('paid');
    expect(s.api.bill(p2.id)).toMatchObject({ status: 'partial', duePaise: 25_000 });
    expect(balance(s, s.ids.other)).toBe(-25_000);
  });

  it('a party that is both customer and supplier: statement shows both, balance sign right', () => {
    s.api.saveSale(s.sale({ partyId: s.ids.other, txnDate: '2026-06-02', dueDate: '2026-06-02' })); // +100.00 they owe us
    s.api.saveSale(purchase({ txnDate: '2026-06-03', dueDate: '2026-06-03' })); // -375.00 we owe them
    const st = s.api.partyStatement(s.ids.other, '2026-06-01', '2026-06-30')!;
    expect(st.rows.map((r) => [r.txnType, r.effectPaise, r.runningPaise])).toEqual([
      ['sale', 10_000, 10_000],
      ['purchase', -37_500, -27_500],
    ]);
    expect(computePartyBalance(s.db, s.ids.other)).toBe(-27_500);
  });
});

describe('expenses', () => {
  it('saved with a category, shown in Records and the report; deleting removes it from both', () => {
    const rent = addExpenseCategory(s.db, s.ds, 'Rent').id;
    expect(addExpenseCategory(s.db, s.ds, 'rent').id).toBe(rent); // no duplicate
    const id = randomUUID();
    saveExpense(s.db, s.ds, { id, categoryId: rent, amountPaise: 250_000, paymentTypeId: s.ids.cash, txnDate: TODAY, txnTimeSeconds: 0, description: 'June rent' });
    expect(getExpense(s.db, id)).toMatchObject({ categoryName: 'Rent', amountPaise: 250_000 });
    expect(expensesByCategory(s.db, TODAY, TODAY)).toMatchObject({ totalPaise: 250_000, rows: [{ category: 'Rent', count: 1 }] });
    expect(listRecords(s.db, { from: TODAY, to: TODAY }).totals.expensesPaise).toBe(250_000);
    expect(balance(s, s.ids.customer)).toBe(0); // no party touched
    deleteExpense(s.db, s.ds, id);
    expect(expensesByCategory(s.db, TODAY, TODAY).totalPaise).toBe(0);
    expect(listRecords(s.db, { from: TODAY, to: TODAY }).totals.expensesPaise).toBe(0);
    expect(() => saveExpense(s.db, s.ds, { id: randomUUID(), categoryId: rent, amountPaise: 0, paymentTypeId: null, txnDate: TODAY, txnTimeSeconds: 0, description: null })).toThrow();
    const outbox = s.db.prepare(`SELECT COUNT(*) AS n FROM sync_outbox WHERE row_id = ?`).get(id) as { n: number };
    expect(outbox.n).toBe(2); // saved and deleted: both go to the backup
  });
});

// ---------------------------------------------------------------- records

describe('records', () => {
  function fill() {
    const rent = addExpenseCategory(s.db, s.ds, 'Rent').id;
    s.api.saveSale(s.sale({ receivedPaise: 4000, description: 'first sale' })); // 100.00, 40 received
    const del = s.api.saveSale(s.sale());
    s.api.deleteSale(del.id);
    s.api.saveSale(purchase({ receivedPaise: 10_000 })); // 375.00, 100 paid
    s.api.savePayment(s.payment({ amountPaise: 3000 }));
    s.api.savePayment(s.payment({ kind: 'out', partyId: s.ids.other, amountPaise: 2000 }));
    saveExpense(s.db, s.ds, { id: randomUUID(), categoryId: rent, amountPaise: 1500, paymentTypeId: s.ids.bank, txnDate: TODAY, txnTimeSeconds: 0, description: null });
    s.api.adjustStock({ itemId: s.ids.pear, direction: 'reduce', quantityMilli: 1000, date: TODAY, reason: 'spoilt' });
  }

  it('lists everything with totals: sales, purchases, money in / out, expenses, net', () => {
    fill();
    const r = listRecords(s.db, { from: TODAY, to: TODAY });
    expect(r.rows.map((x) => x.kind).sort()).toEqual(['expense', 'payment_in', 'payment_out', 'purchase', 'sale', 'stock']);
    expect(r.totals).toEqual({
      count: 6,
      salesPaise: 10_000,
      purchasesPaise: 37_500,
      moneyInPaise: 4000 + 3000,
      moneyOutPaise: 10_000 + 2000,
      expensesPaise: 1500,
      netPaise: 7000 - 12_000 - 1500,
    });
    // all dates also has the opening stock of the fixture items
    expect(listRecords(s.db).rows.filter((x) => x.kind === 'opening')).toHaveLength(2);
  });

  it('filters by type, party, item, payment type, status, deleted and search; order both ways', () => {
    fill();
    const f = { from: TODAY, to: TODAY };
    expect(listRecords(s.db, { ...f, kinds: ['sale', 'purchase'] }).rows.map((x) => x.kind).sort()).toEqual(['purchase', 'sale']);
    expect(listRecords(s.db, { ...f, partyId: s.ids.other }).rows.map((x) => x.kind).sort()).toEqual(['payment_out', 'purchase']);
    expect(listRecords(s.db, { ...f, itemId: s.ids.pear }).rows.map((x) => x.kind)).toEqual(['stock']);
    expect(listRecords(s.db, { ...f, paymentTypeId: s.ids.bank }).rows.map((x) => x.kind)).toEqual(['expense']);
    expect(listRecords(s.db, { ...f, status: 'partial' }).rows.map((x) => x.kind).sort()).toEqual(['purchase', 'sale']);
    expect(listRecords(s.db, { ...f, search: 'first' }).rows).toHaveLength(1);
    expect(listRecords(s.db, { ...f, search: 'SUP-77' }).rows.map((x) => x.kind)).toEqual(['purchase']);
    expect(listRecords(s.db, { ...f, search: 'Rent' }).rows.map((x) => x.kind)).toEqual(['expense']);
    const withDeleted = listRecords(s.db, { ...f, includeDeleted: true });
    expect(withDeleted.rows.filter((x) => x.deleted)).toHaveLength(1);
    expect(withDeleted.totals.salesPaise).toBe(10_000); // deleted rows never count
    s.api.saveSale(s.sale({ txnDate: '2026-06-01', dueDate: '2026-06-01' }));
    expect(listRecords(s.db, { kinds: ['sale'] }).rows[0].date).toBe(TODAY);
    expect(listRecords(s.db, { kinds: ['sale'], oldestFirst: true }).rows[0].date).toBe('2026-06-01');
  });

  it('an empty range still exports with headers', async () => {
    const t = buildExportTable(s.db, { kind: 'records', filter: { from: '2030-01-01', to: '2030-01-31' } });
    expect(t.rows).toHaveLength(0);
    const csv = tableToCsv(t).toString('utf8');
    expect(csv.startsWith('\ufeffDate,Time,Type,No.,Party / item,Items,Amount')).toBe(true);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await tableToXlsx(t, 'Made Up Store')) as never);
    expect(wb.worksheets[0].getRow(5).getCell(1).value).toBe('Date');
    expect(renderReportHtml(t, { name: 'Made Up Store', phone: null, address: null, logoDataUrl: null }, { regular: 'r', bold: 'b' })).toContain('Nothing in this range.');
  });
});

// ------------------------------------------------------------- downloads

describe('downloads', () => {
  it('Excel: real numbers and dates, totals row, Urdu kept; file name', async () => {
    s.api.saveParty(s.party({ name: 'نمونہ گاہک', phone: null }));
    const urdu = s.api.searchParties('نمونہ')[0].id;
    s.api.saveSale(s.sale({ partyId: urdu, lines: [{ itemId: s.ids.apple, quantityMilli: 2500, unitId: s.ids.pcs, pricePaise: 12345 }] }));
    const t = buildExportTable(s.db, { kind: 'bills', filter: { txnType: 'sale', from: TODAY, to: TODAY } });
    expect(exportFileBase(t)).toBe(`Sales ${TODAY}`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await tableToXlsx(t, 'Made Up Store')) as never);
    const ws = wb.worksheets[0];
    const row = ws.getRow(6);
    expect(row.getCell(1).value).toBeInstanceOf(Date);
    expect((row.getCell(1).value as Date).toISOString().slice(0, 10)).toBe(TODAY);
    expect(row.getCell(3).value).toBe('نمونہ گاہک');
    expect(row.getCell(4).value).toBe(308.63); // a number, not text
    // lakh / crore display (exceljs drops the \ before the commas when reading back)
    expect(ws.getColumn(4).numFmt).toMatch(/^\[>=10000000\]##.?,##.?,##.?,##0\.00;\[>=100000\]##.?,##.?,##0\.00;##,##0\.00$/);
    const totals = ws.getRow(7);
    expect(totals.getCell(4).value).toBe(308.63);
    expect(totals.font?.bold).toBe(true);
  });

  it('PDF page: the shop and the range, header repeated, totals, page numbers, no software name', () => {
    s.api.saveSale(s.sale());
    const t = buildExportTable(s.db, { kind: 'salesByDay', from: '2026-06-01', to: '2026-06-30' });
    const html = renderReportHtml(t, { name: 'Made Up Store', phone: '0300', address: 'Main Road', logoDataUrl: 'data:image/png;base64,AA==' }, { regular: 'r.woff2', bold: 'b.woff2' });
    expect(html).toContain('Made Up Store');
    expect(html).toContain('01/06/2026 – 30/06/2026');
    expect(html).toContain('thead { display: table-header-group; }');
    expect(html).toContain('counter(pages)');
    expect(html).toContain('<tfoot>');
    expect(html).not.toMatch(/arsal|soft/i);
  });

  it('10,000 rows build into Excel and CSV with progress', async () => {
    const t = buildExportTable(s.db, { kind: 'records', filter: {} });
    const big = { ...t, rows: Array.from({ length: 10_000 }, (_, i) => ({ date: '2026-06-15', type: 'Sale', number: String(i), party: 'نمونہ', amount: 10_000 + i, paid: 0, balance: 10_000 + i })) };
    const steps: number[] = [];
    const t0 = performance.now();
    const buf = await tableToXlsx(big, 'Made Up Store', (done) => steps.push(done));
    const ms = performance.now() - t0;
    expect(steps.length).toBeGreaterThanOrEqual(10);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    expect(wb.worksheets[0].rowCount).toBeGreaterThanOrEqual(10_005);
    expect(tableToCsv(big).toString('utf8').split('\r\n').length).toBe(10_002); // header + rows + end (Records has no totals row)
    console.log(`[downloads] 10,000-row Excel built in ${Math.round(ms)} ms`);
  });

  it('every list and report builds a table', () => {
    s.api.saveSale(s.sale());
    const reqs = [
      { kind: 'parties' }, { kind: 'items' }, { kind: 'partyBalances' }, { kind: 'stock' }, { kind: 'dayBook', date: TODAY },
      { kind: 'expensesByCategory', from: null, to: null }, { kind: 'salesByDay', from: null, to: null, type: 'purchase' },
      { kind: 'statement', partyId: s.ids.customer, from: null, to: null }, { kind: 'itemHistory', itemId: s.ids.apple, from: TODAY, to: TODAY },
      { kind: 'bills', filter: { txnType: 'payment_in' } },
    ] as const;
    for (const r of reqs) {
      const t = buildExportTable(s.db, r as never);
      expect(t.columns.length, r.kind).toBeGreaterThan(2);
    }
    expect(computeItemStock(s.db, s.ids.apple)).toBe(9000);
  });
});
