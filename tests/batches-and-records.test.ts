// What the shop asked for after testing (0.3.0): batches with issue and expiry dates on items,
// item names in Records, expenses by name and by days, and a party's whole record. Made-up data.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SYNCED_TABLES } from '../src/db/tables';
import { forSalesman } from '../src/main/permissions';
import type { ItemBatch, ItemInput, PartyStatement } from '../src/shared/api-types';
import { presetRange } from '../src/shared/date-presets';
import { itemText } from '../src/shared/entry-items';
import type { StatementReceipt } from '../src/shared/receipt/types';
import { makeShop, TODAY, type Shop } from './fixture';

let s: Shop;
beforeEach(() => {
  s = makeShop();
});
afterEach(() => s.db.close());

const batch = (over: Partial<ItemBatch> = {}): ItemBatch => ({ id: randomUUID(), batchNo: null, issueDate: null, expiryDate: null, ...over });
const spray = (over: Partial<ItemInput> = {}): ItemInput => ({
  id: randomUUID(), name: 'Test Spray', code: null, categoryId: null, unitId: s.ids.pcs, salePricePaise: 50000, purchasePricePaise: 40000,
  openingStockMilli: 0, openingStockDate: TODAY, minStockMilli: 0, ...over,
});

describe('batches of an item', () => {
  it('batch number, issue and expiry date: saved, shown nearest expiry first, found by number', () => {
    const input = spray({
      batches: [batch({ batchNo: ' LOT-9 ', issueDate: '2026-01-01', expiryDate: '2028-01-31' }), batch({ batchNo: 'LOT-7', expiryDate: '2026-07-31' }), batch()],
    });
    s.api.saveItem(input);
    // the empty row of the form is not saved; the number is trimmed
    expect(s.api.item(input.id)!.batches.map((b) => [b.batchNo, b.issueDate, b.expiryDate])).toEqual([
      ['LOT-7', null, '2026-07-31'],
      ['LOT-9', '2026-01-01', '2028-01-31'],
    ]);
    const row = s.api.listItems('lot-9')[0];
    expect(row).toMatchObject({ name: 'Test Spray', expiryDate: '2026-07-31' });
    expect(row.batchNos).toContain('LOT-7');
    expect(s.api.searchItems('LOT-7').map((i) => i.name)).toEqual(['Test Spray']);
  });

  it('changing: edited, added and removed; left out of the save they stay as they are', () => {
    const [a, b] = [batch({ batchNo: 'A', expiryDate: '2027-01-31' }), batch({ batchNo: 'B' })];
    const input = spray({ batches: [a, b] });
    s.api.saveItem(input);
    const version = () => s.api.item(input.id)!.version;
    s.api.saveItem({ ...input, version: version(), batches: [{ ...a, expiryDate: '2027-02-28' }, batch({ batchNo: 'C' })] });
    expect(s.api.item(input.id)!.batches.map((x) => [x.batchNo, x.expiryDate])).toEqual([['A', '2027-02-28'], ['C', null]]);
    s.api.saveItem({ ...input, version: version(), name: 'Test Spray 2', batches: undefined });
    expect(s.api.item(input.id)!.batches).toHaveLength(2);
    expect(s.api.listItems('B').map((i) => i.name)).not.toContain('Test Spray 2'); // the removed batch is not searched
  });

  it('an expiry before the issue date is refused, and nothing is saved', () => {
    const input = spray({ batches: [batch({ batchNo: 'X', issueDate: '2027-01-01', expiryDate: '2026-01-01' })] });
    expect(() => s.api.saveItem(input)).toThrow(/expiry date 01\/01\/2026 is before the issue date 01\/01\/2027/);
    expect(s.api.item(input.id)).toBeNull();
    expect(() => s.api.saveItem(spray({ name: '  ' }))).toThrow('Enter the brand name.');
  });

  it('batches sync to the other devices', () => {
    expect(SYNCED_TABLES).toContain('item_batches');
    const before = s.outboxCount();
    s.api.saveItem(spray({ batches: [batch({ batchNo: 'A' })] }));
    const tables = (s.db.prepare(`SELECT table_name t FROM sync_outbox ORDER BY id LIMIT -1 OFFSET ?`).all(before) as { t: string }[]).map((r) => r.t);
    expect(tables).toContain('item_batches');
  });
});

describe('the item and party boxes', () => {
  it('list every match, not only the first 20', () => {
    for (let i = 1; i <= 45; i += 1) {
      const n = String(i).padStart(2, '0');
      s.api.saveItem(spray({ name: `Scroll item ${n}` }));
      s.api.saveParty(s.party({ name: `Scroll party ${n}` }));
    }
    expect(s.api.searchItems('scroll item')).toHaveLength(45);
    expect(s.api.searchItems('')).toHaveLength(s.api.listItems().length);
    expect(s.api.searchParties('scroll party')).toHaveLength(45);
  });
});

describe('Records', () => {
  const line = (itemId: string, qty: number, price: number) => ({ itemId, quantityMilli: qty * 1000, unitId: s.ids.pcs, pricePaise: price });

  it('every bill carries its items and quantities, and is found by an item name', () => {
    const two = s.api.saveSale(s.sale({ lines: [line(s.ids.apple, 2, 10000), line(s.ids.pear, 5, 3000)] })).id;
    s.api.saveSale(s.sale({ lines: [line(s.ids.apple, 1, 10000)] }));
    s.api.savePayment(s.payment());
    const all = s.api.records({ kinds: ['sale', 'payment_in'] }).rows;
    expect(all.find((r) => r.id === two)!.items.map(itemText)).toEqual(['Apple × 2 Pcs', 'Pear × 5 Pcs']);
    expect(all.find((r) => r.kind === 'payment_in')!.items).toEqual([]);
    expect(s.api.records({ search: 'pear', kinds: ['sale'] }).rows.map((r) => r.id)).toEqual([two]);
  });

  it('expenses on their own: by name (category) and by the last days', () => {
    const tea = s.api.addExpenseCategory('Tea').id;
    const rent = s.api.addExpenseCategory('Rent').id;
    expect(s.api.addExpenseCategory(' tea ').id).toBe(tea); // the same name is not added twice
    const spend = (categoryId: string, amountPaise: number, txnDate: string) =>
      s.api.saveExpense({ id: randomUUID(), categoryId, amountPaise, paymentTypeId: s.ids.cash, txnDate, txnTimeSeconds: 36000, description: null });
    spend(tea, 5000, '2026-06-15');
    spend(tea, 7000, '2026-06-14');
    spend(rent, 900000, '2026-05-20');
    const at = new Date(2026, 5, 15);
    const total = (preset: Parameters<typeof presetRange>[0], expenseCategoryId: string | null = null) => {
      const r = presetRange(preset, at);
      return s.api.records({ kinds: ['expense'], from: r.from, to: r.to, expenseCategoryId }).totals.expensesPaise;
    };
    expect(total('today')).toBe(5000);
    expect(total('last_2_days')).toBe(12000);
    expect(total('last_1_month')).toBe(912000);
    expect(total('last_1_month', tea)).toBe(12000);
    expect(s.api.records({ expenseCategoryId: rent }).rows.map((r) => r.party)).toEqual(['Rent']); // no stock or cash rows among them
  });

  it('days counted back from today, also over month ends', () => {
    const r = (p: Parameters<typeof presetRange>[0], y: number, m: number, d: number) => {
      const x = presetRange(p, new Date(y, m - 1, d));
      return [x.from, x.to];
    };
    expect(r('last_2_days', 2027, 1, 1)).toEqual(['2026-12-31', '2027-01-01']);
    expect(r('last_1_week', 2026, 12, 22)).toEqual(['2026-12-16', '2026-12-22']);
    expect(r('last_1_month', 2026, 12, 22)).toEqual(['2026-11-23', '2026-12-22']);
    expect(r('last_1_month', 2026, 3, 31)).toEqual(['2026-03-01', '2026-03-31']);
    expect(r('last_2_months', 2026, 1, 15)).toEqual(['2025-11-16', '2026-01-15']);
  });
});

describe("a party's whole record", () => {
  const line = (itemId: string, qty: number, price: number) => ({ itemId, quantityMilli: qty * 1000, unitId: s.ids.pcs, pricePaise: price });
  function trade(): PartyStatement {
    s.api.saveSale(s.sale({ txnDate: '2026-06-02', lines: [line(s.ids.apple, 3, 10000), line(s.ids.pear, 2, 3000)], receivedPaise: 6000 }));
    s.api.saveSale(s.sale({ txnDate: '2026-06-05', lines: [line(s.ids.apple, 2, 10000)] }));
    s.api.saveSale(s.sale({ kind: 'sale_return', txnDate: '2026-06-06', lines: [line(s.ids.apple, 1, 10000)] } as never));
    s.api.savePayment(s.payment({ txnDate: '2026-06-07', amountPaise: 20000 }));
    s.api.saveSale(s.sale({ kind: 'purchase', refNumber: 'S-1', txnDate: '2026-06-08', lines: [line(s.ids.pear, 10, 2500)] } as never));
    return s.api.partyStatement(s.ids.customer, '2000-01-01', '2099-12-31')!;
  }

  it('what was bought, when, how much in all, what was paid and what is left', () => {
    const st = trade();
    expect(st.rows.map((r) => [r.date, r.txnType, r.items.map(itemText).join(', '), r.paidPaise])).toEqual([
      ['2026-06-02', 'sale', 'Apple × 3 Pcs, Pear × 2 Pcs', 6000],
      ['2026-06-05', 'sale', 'Apple × 2 Pcs', 0],
      ['2026-06-06', 'sale_return', 'Apple × 1 Pcs', 0],
      ['2026-06-07', 'payment_in', '', 20000],
      ['2026-06-08', 'purchase', 'Pear × 10 Pcs', 0],
    ]);
    expect(st.totals.sales).toEqual({ count: 2, totalPaise: 56000 });
    expect(st.totals.saleReturns).toEqual({ count: 1, totalPaise: 10000 });
    expect(st.totals.purchases).toEqual({ count: 1, totalPaise: 25000 });
    expect(st.totals.receivedPaise).toBe(26000);
    // returned pieces are taken off what was bought
    expect(st.items.filter((i) => i.side === 'sold').map((i) => [i.name, i.quantityMilli, i.totalPaise, i.bills, i.lastDate])).toEqual([
      ['Apple', 4000, 40000, 2, '2026-06-06'],
      ['Pear', 2000, 6000, 1, '2026-06-02'],
    ]);
    // by hand: 560.00 bought - 100.00 returned - 260.00 received - 250.00 sold to the shop
    expect(st.closingPaise).toBe(56000 - 10000 - 26000 - 25000);
    expect(s.api.party(s.ids.customer)!.balancePaise).toBe(st.closingPaise);
  });

  it('a salesman sees it without the prices the shop paid', () => {
    const st = forSalesman('partyStatement', trade()) as PartyStatement;
    const purchase = st.rows.find((r) => r.txnType === 'purchase')!;
    expect(purchase.items).toMatchObject([{ name: 'Pear', pricePaise: null, totalPaise: null }]);
    expect(st.rows[0].items[0].pricePaise).toBe(10000);
    expect(st.items.every((i) => i.side === 'sold')).toBe(true);
    const doc = forSalesman('receiptDoc', s.api.receiptDoc({ kind: 'statement', partyId: s.ids.customer, from: '2000-01-01', to: '2099-12-31' })) as StatementReceipt;
    expect(doc.rows.find((r) => r.txnType === 'purchase')!.items[0].totalPaise).toBeNull();
    expect(doc.items.every((i) => i.side === 'sold')).toBe(true);
  });
});
