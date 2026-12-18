import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TODAY, makeShop, type Shop } from './fixture';

let s: Shop;
beforeEach(() => {
  s = makeShop();
  const apple = (q: number) => [{ itemId: s.ids.apple, quantityMilli: q, unitId: s.ids.pcs, pricePaise: 10000 }];
  // 2026-06-14: one unpaid sale 200.00
  s.api.saveSale(s.sale({ txnDate: '2026-06-14', dueDate: '2026-06-14', lines: apple(2000) }));
  // today: paid sale 100.00, partial sale 300.00 (paid 50.00), walk-in 100.00
  s.api.saveSale(s.sale({ lines: apple(1000), receivedPaise: 10000 }));
  const partial = s.api.saveSale(s.sale({ lines: apple(3000), receivedPaise: 5000 }));
  s.api.saveSale(s.sale({ partyId: null, walkInName: 'Walker', lines: apple(1000), receivedPaise: 10000 }));
  // today: payment in 100.00 linked to the partial bill; payment out 20.00 to the other party
  s.api.savePayment(s.payment({ amountPaise: 10000, links: [{ billId: partial.id, amountPaise: 10000 }] }));
  s.api.savePayment(s.payment({ kind: 'out', partyId: s.ids.other, amountPaise: 2000 }));
  s.api.adjustStock({ itemId: s.ids.pear, direction: 'reduce', quantityMilli: 1000, date: TODAY, reason: 'spoilt' });
});
afterEach(() => s.db.close());

describe('dashboard', () => {
  it('shows today\'s sales, money received, to collect, top parties and low stock', () => {
    const d = s.api.dashboard();
    expect(d).toMatchObject({
      today: TODAY,
      salesCount: 3,
      salesTotalPaise: 50000,
      receivedTodayPaise: 10000 + 5000 + 10000 + 10000, // paid on bills + payment in
      toCollectPaise: 20000 + 15000 + 2000, // customer 350.00, other 20.00
    });
    expect(d.topToCollect.map((p) => [p.name, p.balancePaise])).toEqual([
      ['Test Customer', 35000],
      ['Second Party', 2000],
    ]);
    expect(d.lowStock.map((i) => i.name)).toEqual(['Pear']);
  });
});

describe('bills list', () => {
  it('filters by type, status, party and dates, with totals', () => {
    const all = s.api.listBills({ txnType: 'sale' });
    expect(all).toMatchObject({ count: 4, totalPaise: 70000, receivedPaise: 35000, duePaise: 35000 });
    expect(all.rows[0].txnDate).toBe(TODAY); // newest first
    expect(s.api.listBills({ txnType: 'sale', status: 'unpaid' }).count).toBe(1);
    expect(s.api.listBills({ txnType: 'sale', status: 'partial' })).toMatchObject({ count: 1, duePaise: 15000 });
    expect(s.api.listBills({ txnType: 'sale', status: 'paid' }).count).toBe(2);
    expect(s.api.listBills({ txnType: 'sale', from: TODAY, to: TODAY }).count).toBe(3);
    expect(s.api.listBills({ txnType: 'sale', partyId: s.ids.customer }).count).toBe(3);
    expect(s.api.listBills({ txnType: 'sale', status: 'paid' }).rows.map((r) => r.partyName)).toContain('Walker');
    expect(s.api.listBills({ txnType: 'payment_in' })).toMatchObject({ count: 1, totalPaise: 10000 });
    expect(s.api.listBills({ txnType: 'payment_out' })).toMatchObject({ count: 1, totalPaise: 2000 });
  });
});

describe('reports', () => {
  it('sales by day', () => {
    const r = s.api.salesByDay('2026-06-01', '2026-06-30');
    expect(r.rows).toEqual([
      { date: '2026-06-14', count: 1, totalPaise: 20000, receivedPaise: 0, unpaidPaise: 20000 },
      { date: TODAY, count: 3, totalPaise: 50000, receivedPaise: 35000, unpaidPaise: 15000 },
    ]);
    expect(r.totals).toEqual({ count: 4, totalPaise: 70000, receivedPaise: 35000, unpaidPaise: 35000 });
    expect(s.api.salesByDay('2026-07-01', '2026-07-31').rows).toEqual([]);
  });

  it('party balances', () => {
    s.api.savePayment(s.payment({ partyId: s.ids.other, amountPaise: 5000 })); // other now -30.00
    const r = s.api.partyBalances();
    expect(r).toMatchObject({ toCollectPaise: 35000, toPayPaise: 3000, netPaise: 32000 });
    expect(r.rows.map((p) => p.name)).toEqual(['Test Customer', 'Second Party']);
  });

  it('stock summary at purchase price', () => {
    const r = s.api.stockSummary();
    // apple 10 - 7 = 3 x 80.00 ; pear 5 - 1 = 4 x 25.00
    expect(r.rows.map((x) => [x.name, x.stockMilli, x.valuePaise])).toEqual([
      ['Apple', 3000, 24000],
      ['Pear', 4000, 10000],
    ]);
    expect(r).toMatchObject({ totalQtyMilli: 7000, totalValuePaise: 34000 });
  });

  it('day book', () => {
    const r = s.api.dayBook(TODAY);
    expect(r.rows).toHaveLength(5);
    expect(r.totalsByType).toEqual({
      sale: { count: 3, totalPaise: 50000, paidPaise: 25000 },
      payment_in: { count: 1, totalPaise: 10000, paidPaise: 10000 },
      payment_out: { count: 1, totalPaise: 2000, paidPaise: 2000 },
    });
    expect(r.adjustments).toEqual([expect.objectContaining({ itemName: 'Pear', type: 'reduce', quantityMilli: 1000, description: 'spoilt' })]);
  });

  it('date range of all entries', () => {
    expect(s.api.dateRange()).toEqual({ from: '2026-06-14', to: TODAY });
  });
});
