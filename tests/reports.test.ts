import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveExpense } from '../src/db/flows/expenses';
import { CostBook, share } from '../src/db/reports/business';
import type { ExportTable } from '../src/db/exports';
import { tableToXlsx } from '../src/main/downloads/files';
import { renderReportHtml } from '../src/shared/receipt/report-render';
import { REPORTS, REPORT_GROUPS, searchReports, type ReportId, type ReportParams } from '../src/shared/report-catalog';
import { makeShop, type Shop } from './fixture';

// A made-up month (June 2026). Apple: sale 100.00, purchase 80.00, 10 in stock on 1 June.
// Pear: sale 33.33, purchase 25.00, 5 in stock, minimum 8. The customer's special pear rate is 30.00.
//  3 Jun  walk-in sale: 1 apple x 100, paid cash                      cost 80 (no purchase yet)
//  5 Jun  purchase from Second Party: 5 apples x 85 = 425, paid 200 cash
// 10 Jun  sale to customer: 2 apples x 100 = 200, 10% discount -> 180, unpaid     cost 2 x 85
// 11 Jun  expense Tea 30, cash
// 12 Jun  sale to customer: 2 pears x 30 = 60, paid by bank               cost 2 x 25
// 13 Jun  payment in from customer 100 cash;  14 Jun payment out to Second Party 50 cash
let s: Shop;
const JUNE: ReportParams = { from: '2026-06-02', to: '2026-06-30' };
const report = (id: ReportId, extra: Partial<ReportParams> = {}) => s.api.report(id, { ...JUNE, ...extra });
const line = (t: ExportTable, key: string) => t.rows.find((r) => r._key === key)?.amount;
const rowOf = (t: ExportTable, col: string, value: string) => t.rows.find((r) => r[col] === value)!;

beforeEach(() => {
  s = makeShop();
  const apple = (q: number, price = 10000) => [{ itemId: s.ids.apple, quantityMilli: q, unitId: s.ids.pcs, pricePaise: price }];
  s.api.saveSale(s.sale({ partyId: null, walkInName: 'Walker', txnDate: '2026-06-03', dueDate: '2026-06-03', lines: apple(1000), receivedPaise: 10000 }));
  s.api.saveSale(s.sale({ kind: 'purchase', partyId: s.ids.other, refNumber: 'S-1', txnDate: '2026-06-05', dueDate: '2026-06-05', lines: apple(5000, 8500), receivedPaise: 20000 }));
  s.api.saveSale(s.sale({ txnDate: '2026-06-10', dueDate: '2026-06-10', lines: apple(2000), discountMode: 'percent', discountPctMilli: 10000 }));
  const tea = s.api.addExpenseCategory('Tea');
  saveExpense(s.db, s.ds, { id: randomUUID(), categoryId: tea.id, amountPaise: 3000, paymentTypeId: s.ids.cash, txnDate: '2026-06-11', txnTimeSeconds: 0, description: 'Tea for guests' });
  s.api.saveSale(s.sale({ txnDate: '2026-06-12', dueDate: '2026-06-12', lines: [{ itemId: s.ids.pear, quantityMilli: 2000, unitId: s.ids.pcs, pricePaise: 3000 }], receivedPaise: 6000, paymentTypeId: s.ids.bank }));
  s.api.savePayment(s.payment({ txnDate: '2026-06-13', amountPaise: 10000 }));
  s.api.savePayment(s.payment({ kind: 'out', partyId: s.ids.other, txnDate: '2026-06-14', amountPaise: 5000 }));
});
afterEach(() => s.db.close());

describe('the report list', () => {
  it('five groups, every report in one, and a search box', () => {
    expect(new Set(REPORTS.map((r) => r.group))).toEqual(new Set(REPORT_GROUPS));
    expect(new Set(REPORTS.map((r) => r.id)).size).toBe(REPORTS.length);
    expect(searchReports('profit').map((r) => r.id)).toEqual(['billProfit', 'partyProfit', 'itemProfit', 'itemProfitDetails', 'profitLoss']);
    expect(searchReports('p&l').map((r) => r.id)).toEqual(['profitLoss']);
    expect(searchReports('  ')).toHaveLength(REPORTS.length);
  });
});

describe('Business status', () => {
  it('profit and loss: sales, purchases, opening and closing stock, expenses, gross and net profit', () => {
    const t = report('profitLoss');
    expect(line(t, 'sales')).toBe(34000);
    expect(line(t, 'purchases')).toBe(42500);
    expect(line(t, 'openingStock')).toBe(92500); // 10 x 80 + 5 x 25 at the end of 1 June
    expect(line(t, 'closingStock')).toBe(103500); // 12 apples x 80 + 3 pears x 25
    expect(line(t, 'grossProfit')).toBe(34000 - 42500 - 92500 + 103500);
    expect(line(t, 'expenses')).toBe(3000);
    expect(rowOf(t, 'label', 'Tea')).toMatchObject({ amount: 3000, _style: 'indent' });
    expect(line(t, 'netProfit')).toBe(2500 - 3000);
    // items added during the period: their opening stock counts as opening stock, not as profit
    expect(line(report('profitLoss', { from: '2026-06-01' }), 'openingStock')).toBe(92500);
    expect(line(report('profitLoss', { from: '2026-06-01' }), 'grossProfit')).toBe(2500);
    expect(line(report('profitLoss', { from: null, to: null }), 'openingStock')).toBe(92500);
  });

  it('cash flow per day: opening, in and out by kind, closing; cash only (the bank sale is not in it)', () => {
    const t = report('cashFlow');
    expect(t.rows.map((r) => [r.date, r.closing])).toEqual([
      ['2026-06-03', 10000],
      ['2026-06-05', -10000],
      ['2026-06-11', -13000],
      ['2026-06-13', -3000],
      ['2026-06-14', -8000],
    ]);
    expect(t.rows[0]).toMatchObject({ opening: 0, sales: 10000, moneyIn: 10000 });
    expect(t.rows[1]).toMatchObject({ purchases: 20000, moneyOut: 20000 });
    expect(t.totals).toMatchObject({ opening: 0, moneyIn: 20000, moneyOut: 28000, closing: -8000, expenses: 3000 });
    // a later start carries the cash before it
    expect(report('cashFlow', { from: '2026-06-12' }).totals).toMatchObject({ opening: -13000, closing: -8000 });
  });

  it('balance sheet: cash, bank, stock, to receive; to pay; capital is the difference', () => {
    const t = report('balanceSheet', { date: '2026-06-30' });
    expect(line(t, 'cash')).toBe(-8000);
    expect(rowOf(t, 'label', 'Bank').amount).toBe(6000);
    expect(line(t, 'stock')).toBe(103500);
    expect(line(t, 'receivable')).toBe(8000); // customer: 180 unpaid - 100 paid
    expect(line(t, 'payable')).toBe(17500); // supplier: 225 unpaid - 50 paid out
    expect(line(t, 'capital')).toBe(-8000 + 6000 + 103500 + 8000 - 17500);
    // as of 4 June: before the purchase and the customer's bills
    const early = report('balanceSheet', { date: '2026-06-04' });
    expect([line(early, 'cash'), line(early, 'receivable'), line(early, 'payable')]).toEqual([10000, 0, 0]);
  });
});

describe('Transactions', () => {
  it('bill wise profit: cost at the purchase price of the bill date, profit and %', () => {
    const t = report('billProfit');
    expect(t.rows.map((r) => [r.date, r.sale, r.cost, r.profit])).toEqual([
      ['2026-06-03', 10000, 8000, 2000], // before the purchase: the item's own price
      ['2026-06-10', 18000, 17000, 1000], // after it: 85.00
      ['2026-06-12', 6000, 5000, 1000],
    ]);
    expect(t.totals).toMatchObject({ sale: 34000, cost: 30000, profit: 4000, pct: 11.76 });
    expect(t.rows[1]._open).toMatch(/^sale:/);
  });

  it('discount report: bills with a discount and the total', () => {
    const t = report('discount');
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0]).toMatchObject({ subtotal: 20000, pct: 10, discount: 2000, total: 18000 });
    expect(t.notes[0]).toBe('Total discount Rs 20.00');
  });

  it('sale and purchase by day, day book', () => {
    expect(report('sale').totals).toMatchObject({ count: 3, total: 34000 });
    expect(report('sale').title).toBe('Sale');
    expect(report('purchase').rows).toHaveLength(1);
    expect(report('dayBook', { date: '2026-06-12' }).rows).toHaveLength(1);
  });
});

describe('Party', () => {
  it('all parties with a collect / pay filter', () => {
    expect(report('allParties').rows.map((r) => [r.name, r.collect, r.pay])).toEqual([
      ['Second Party', null, 17500],
      ['Test Customer', 8000, null],
    ]);
    expect(report('allParties', { balanceFilter: 'collect' }).rows.map((r) => r.name)).toEqual(['Test Customer']);
    expect(report('allParties', { balanceFilter: 'pay' }).totals).toMatchObject({ pay: 17500, collect: 0 });
  });

  it('party wise profit and loss; walk-ins together', () => {
    const t = report('partyProfit');
    expect(rowOf(t, 'party', 'Test Customer')).toMatchObject({ bills: 2, sale: 24000, cost: 22000, profit: 2000 });
    expect(rowOf(t, 'party', 'Walk-in customers')).toMatchObject({ bills: 1, sale: 10000, cost: 8000, profit: 2000 });
    expect(t.totals).toMatchObject({ sale: 34000, profit: 4000 });
  });

  it('party report by item (needs a party) and sale / purchase by party', () => {
    expect(() => report('partyItems')).toThrow(/Pick a party/);
    const t = report('partyItems', { partyId: s.ids.customer });
    expect(t.rows.map((r) => [r.item, r.soldQty, r.sale])).toEqual([
      ['Apple', 2000, 18000],
      ['Pear', 2000, 6000],
    ]);
    const by = report('byParty');
    expect(rowOf(by, 'party', 'Second Party')).toMatchObject({ purchases: 1, purchase: 42500, sales: 0 });
    expect(rowOf(by, 'party', 'Test Customer')).toMatchObject({ sales: 2, sale: 24000 });
    expect(by.totals).toMatchObject({ sale: 34000, purchase: 42500 });
  });

  it('party statement (needs a party)', () => {
    expect(() => report('statement')).toThrow(/Pick a party/);
    expect(report('statement', { partyId: s.ids.customer }).totals).toMatchObject({ balance: 8000 });
  });
});

describe('Item / Stock', () => {
  it('stock summary with value at purchase and at sale price', () => {
    const t = report('stock');
    expect(rowOf(t, 'name', 'Apple')).toMatchObject({ qty: 12000, value: 96000, saleValue: 120000 });
    expect(t.totals).toMatchObject({ value: 103500, saleValue: 120000 + 9999 });
    expect(t.totals!.value).toBe(s.api.stockSummary().totalValuePaise);
  });

  it('item wise profit: the bill discount shared over lines, so sales equal the bill totals', () => {
    const t = report('itemProfit');
    expect(rowOf(t, 'item', 'Apple')).toMatchObject({ qty: 3000, sale: 28000, cost: 25000, profit: 3000 });
    expect(rowOf(t, 'item', 'Pear')).toMatchObject({ qty: 2000, sale: 6000, cost: 5000, profit: 1000 });
    expect(t.totals!.sale).toBe(report('billProfit').totals!.sale);
  });

  it('low stock (at or below the minimum), item details per day, by category, item discount', () => {
    expect(report('lowStock').rows.map((r) => [r.name, r.stock, r.short])).toEqual([['Pear', 3000, 5000]]);
    expect(() => report('itemDetails')).toThrow(/Pick an item/);
    const d = report('itemDetails', { itemId: s.ids.apple });
    expect(d.rows.map((r) => [r.date, r.opening, r.inQty, r.outQty, r.closing])).toEqual([
      ['2026-06-03', 10000, 0, 1000, 9000],
      ['2026-06-05', 9000, 5000, 0, 14000],
      ['2026-06-10', 14000, 0, 2000, 12000],
    ]);
    expect(d.totals).toMatchObject({ inQty: 5000, outQty: 3000, closing: 12000 });
    expect(report('byCategory').rows).toEqual([{ category: 'Fruit', soldQty: 5000, sale: 34000, boughtQty: 5000, purchase: 42500 }]);
    const disc = report('itemDiscount');
    expect(disc.rows.map((r) => [r.item, r.gross, r.discount, r.pct])).toEqual([['Apple', 30000, 2000, 6.67]]);
  });
});

describe('Expenses', () => {
  it('by category and every expense', () => {
    expect(report('expenseCategory').rows).toEqual([{ category: 'Tea', count: 1, amount: 3000 }].map((r) => expect.objectContaining({ category: r.category })));
    const t = report('expenseList');
    expect(t.rows).toEqual([expect.objectContaining({ category: 'Tea', note: 'Tea for guests', amount: 3000, paymentType: 'Cash' })]);
    expect(t.totals).toMatchObject({ amount: 3000 });
  });
});

describe('every report downloads and prints', () => {
  it('Excel and the A4 page for each one, shop branding only', async () => {
    const shop = { name: 'Made Up Store', phone: null, address: null, logoDataUrl: null } as never;
    for (const r of REPORTS) {
      const t = report(r.id, { partyId: s.ids.customer, itemId: s.ids.apple, accountId: s.ids.cash, date: '2026-06-12' });
      expect(t.columns.length, r.id).toBeGreaterThan(0);
      const xlsx = await tableToXlsx(t, 'Made Up Store');
      expect(xlsx.subarray(0, 2).toString(), r.id).toBe('PK');
      const html = renderReportHtml(t, shop, { regular: '', bold: '' });
      expect(html, r.id).toContain('Made Up Store');
      expect(html, r.id).not.toMatch(/ArsalSoft/i);
    }
  });
});

describe('helpers', () => {
  it('shares add up exactly', () => {
    expect(share(18000, [10000, 10000])).toEqual([9000, 9000]);
    expect(share(1000, [1, 1, 1])).toEqual([333, 333, 334]);
    expect(share(500, [0, 0])).toEqual([0, 500]);
  });
  it('purchase price on a date', () => {
    const c = new CostBook(s.db);
    expect(c.priceOn(s.ids.apple, '2026-06-04')).toBe(8000);
    expect(c.priceOn(s.ids.apple, '2026-06-05')).toBe(8500);
    expect(c.priceOn(s.ids.pear, '2026-06-30')).toBe(2500);
  });
});
