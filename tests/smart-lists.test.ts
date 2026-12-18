import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeShop, type Shop } from './fixture';

// TODAY is 2026-06-15. Apple sells often; pear sold once long ago.
let s: Shop;
const line = (item: string, q: number, price: number) => [{ itemId: item, quantityMilli: q, unitId: s.ids.pcs, pricePaise: price }];
beforeEach(() => {
  s = makeShop();
  s.api.saveSale(s.sale({ txnDate: '2026-03-01', dueDate: '2026-03-01', lines: line(s.ids.pear, 1000, 3333) })); // pear: 106 days ago
  s.api.saveSale(s.sale({ txnDate: '2026-06-10', dueDate: '2026-06-10', lines: line(s.ids.apple, 2000, 10000) }));
  s.api.saveSale(s.sale({ lines: [...line(s.ids.apple, 1000, 10000), ...line(s.ids.pear, 3000, 3000)] }));
  s.api.saveSale(s.sale({ kind: 'purchase', partyId: s.ids.other, refNumber: 'S-1', txnDate: '2026-05-01', dueDate: '2026-05-01', lines: line(s.ids.pear, 1000, 2700) }));
});
afterEach(() => s.db.close());

describe('smart lists', () => {
  it('best sellers for the period, by amount or by quantity', () => {
    const june = { from: '2026-06-01', to: '2026-06-30' };
    const byAmount = s.api.report('bestSellers', june);
    expect(byAmount.rows.map((r) => [r.rank, r.item, r.qty, r.amount, r.bills])).toEqual([
      [1, 'Apple', 3000, 30000, 2],
      [2, 'Pear', 3000, 9000, 1],
    ]);
    expect(byAmount.totals).toMatchObject({ amount: 39000, bills: 2 });
    expect(byAmount.rows[0].share).toBe(76.92);
    const byQty = s.api.report('bestSellers', { ...june, bestSort: 'quantity' });
    expect(byQty.rows.map((r) => r.item)).toEqual(['Apple', 'Pear']); // same quantity: amount decides
    expect(s.api.report('bestSellers', { from: '2026-03-01', to: '2026-03-31', bestSort: 'quantity' }).rows.map((r) => r.item)).toEqual(['Pear']);
  });

  it('slow movers: items in stock with no sale in N days (default 60), never sold first', () => {
    // pear sold today too, so nothing is slow in 60 days; a new item never sold is
    const t = s.api.report('slowMovers', { from: null, to: null });
    expect(t.rows).toEqual([]);
    s.api.saveItem({ id: crypto.randomUUID(), name: 'Plum', code: null, categoryId: null, unitId: s.ids.pcs, salePricePaise: 500, purchasePricePaise: 400, openingStockMilli: 5000, openingStockDate: '2026-01-01', minStockMilli: 0 });
    const t2 = s.api.report('slowMovers', { from: null, to: null });
    expect(t2.rows.map((r) => [r.item, r.lastSold, r.daysSince, r.value])).toEqual([['Plum', 'Never', null, 2000]]);
    // with 3 days, apple (sold today) is not slow; the rule counts days since the last sale
    expect(s.api.report('slowMovers', { from: null, to: null, days: 3 }).rows.map((r) => r.item)).toEqual(['Plum']);
    expect(s.api.report('slowMovers', { from: null, to: null, days: 3 }).rangeText).toBe('No sale in 3 days (as of 15/06/2026)');
  });

  it('reorder list: stock at or below the minimum with the last purchase price and supplier', () => {
    const t = s.api.report('reorder', { from: null, to: null });
    // pear: 5 + 1 bought - 1 - 3 sold = 2, minimum 8
    expect(t.rows).toEqual([
      expect.objectContaining({ item: 'Pear', stock: 2000, min: 8000, short: 6000, lastPrice: 2700, lastDate: '2026-05-01', supplier: 'Second Party' }),
    ]);
  });
});
