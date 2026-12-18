import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveExpense } from '../src/db/flows/expenses';
import { changePct } from '../src/db/queries/home';
import { presetRange, previousRange } from '../src/shared/date-presets';
import { TODAY, makeShop, type Shop } from './fixture';

let s: Shop;
const JUNE = { from: '2026-06-01', to: '2026-06-30', prevFrom: '2026-05-01', prevTo: '2026-05-31' };
const home = (r = JUNE) => s.api.home(r.from, r.to, r.prevFrom, r.prevTo);
const apple = (q: number, price = 10000) => [{ itemId: s.ids.apple, quantityMilli: q, unitId: s.ids.pcs, pricePaise: price }];

beforeEach(() => {
  s = makeShop();
  // May: one sale 400.00 (paid in cash)
  s.api.saveSale(s.sale({ txnDate: '2026-05-20', dueDate: '2026-05-20', lines: apple(4000), receivedPaise: 40000 }));
  // June: 200.00 unpaid on the 14th; today 100.00 paid cash + 300.00 paid 50.00 by bank
  s.api.saveSale(s.sale({ txnDate: '2026-06-14', dueDate: '2026-06-14', lines: apple(2000) }));
  s.api.saveSale(s.sale({ lines: apple(1000), receivedPaise: 10000 }));
  s.api.saveSale(s.sale({ lines: apple(3000), receivedPaise: 5000, paymentTypeId: s.ids.bank }));
  // payments: in 100.00 cash today; out 20.00 cash to the other party
  s.api.savePayment(s.payment({ amountPaise: 10000 }));
  s.api.savePayment(s.payment({ kind: 'out', partyId: s.ids.other, amountPaise: 2000 }));
  // a purchase from the other party: 160.00, paid 60.00 cash (we owe 100.00, minus the 20.00 paid out)
  s.api.saveSale(s.sale({ kind: 'purchase', partyId: s.ids.other, refNumber: 'S-1', lines: apple(2000, 8000), receivedPaise: 6000 }));
  // an expense 30.00 cash
  const cat = s.api.addExpenseCategory('Tea');
  saveExpense(s.db, s.ds, { id: randomUUID(), categoryId: cat.id, amountPaise: 3000, paymentTypeId: s.ids.cash, txnDate: TODAY, txnTimeSeconds: 0, description: null });
});
afterEach(() => s.db.close());

describe('Home', () => {
  it('sales for the period: total, bills, change vs the period before, a point per day', () => {
    const h = home();
    expect(h.sales).toMatchObject({ totalPaise: 60000, count: 3, prevTotalPaise: 40000, changePct: 50, byMonth: false });
    expect(h.sales.series).toEqual([
      { k: '2026-06-14', v: 20000 },
      { k: TODAY, v: 40000 },
    ]);
    // the month before: down from 400 to nothing in April
    expect(home({ from: '2026-05-01', to: '2026-05-31', prevFrom: '2026-04-01', prevTo: '2026-04-30' }).sales.changePct).toBeNull();
    expect(changePct(4000, 10000)).toBe(-60);
    expect(changePct(5, 0)).toBeNull();
  });

  it('today strip, expenses, purchases ("none" is 0)', () => {
    const h = home();
    expect(h.today).toEqual({ date: TODAY, salesPaise: 40000, bills: 2, receivedPaise: 10000 + 5000 + 10000 });
    expect(h.expenses).toMatchObject({ totalPaise: 3000, count: 1 });
    expect(h.purchases).toEqual({ totalPaise: 16000, count: 1 });
    expect(home({ ...JUNE, from: '2026-05-01', to: '2026-05-31' }).purchases).toEqual({ totalPaise: 0, count: 0 });
  });

  it("you'll receive / you'll pay: totals and the top 3 with how many more", () => {
    for (const [name, owes] of [['A', 5000], ['B', 7000], ['C', 1000], ['D', 3000]] as const) {
      s.api.saveParty(s.party({ name, phone: null, openingBalancePaise: owes }));
    }
    s.api.saveParty(s.party({ name: 'Supplier Z', phone: null, openingBalancePaise: -9000 }));
    const h = home();
    // customer owes 200 + 250 - 100 = 350.00; other: purchase leaves 100 owed by us, paid out 20 -> we owe 80.00
    expect(h.receive.totalPaise).toBe(35000 + 5000 + 7000 + 1000 + 3000);
    expect(h.receive.top.map((p) => [p.name, p.amountPaise])).toEqual([['Test Customer', 35000], ['B', 7000], ['A', 5000]]);
    expect(h.receive).toMatchObject({ count: 5, more: 2 });
    expect(h.pay).toMatchObject({ totalPaise: 8000 + 9000, count: 2, more: 0 });
    expect(h.pay.top.map((p) => p.name)).toEqual(['Supplier Z', 'Second Party']);
  });

  it('stock value = Stock summary total; low stock is stock at or below the minimum', () => {
    const h = home();
    expect(h.stockValuePaise).toBe(s.api.stockSummary().totalValuePaise);
    // apple: 10 + 2 bought - 10 sold = 2 (minimum 0: not low); pear 5 <= minimum 8: low
    expect(h.lowStock.count).toBe(1);
    expect(h.lowStock.top.map((i) => i.name)).toEqual(['Pear']);
    // stock 0 with minimum 0 counts as low (the rule the shop knows)
    s.api.saveSale(s.sale({ lines: apple(2000), receivedPaise: 20000 }));
    expect(home().lowStock.count).toBe(2);
    expect(s.api.listItems(undefined, true).map((i) => i.name)).toEqual(['Apple', 'Pear']);
  });

  it('cash in hand: in - out - expenses, cash only, all dates; bank on its own line; sum = Records net', () => {
    const h = home();
    // cash in: 400 + 100 (sales) + 100 (payment in); out: 20 (payment out) + 60 (purchase) + 30 (expense)
    expect(h.cashInHandPaise).toBe(40000 + 10000 + 10000 - 2000 - 6000 - 3000);
    expect(h.money.map((m) => [m.name, m.amountPaise])).toEqual([['Cash', 49000], ['Bank', 5000]]);
    const records = s.api.records({ limit: 10 });
    expect(h.money.reduce((a, m) => a + m.amountPaise, 0)).toBe(records.totals.netPaise);
  });

  it('All dates: no "before" period, the chart goes by month', () => {
    const h = s.api.home(null, null, null, null);
    expect(h.sales).toMatchObject({ totalPaise: 100000, prevTotalPaise: null, changePct: null });
    // May to June is short: still by day; a long custom range goes by month
    expect(s.api.home('2026-01-01', '2026-06-30', null, null).sales).toMatchObject({ byMonth: true, series: [{ k: '2026-05', v: 40000 }, { k: '2026-06', v: 60000 }] });
  });
});

describe('the period before', () => {
  const at = new Date(2026, 11, 18);
  it('month, week, day, year and custom ranges', () => {
    expect(previousRange(presetRange('this_month', at))).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(previousRange(presetRange('last_month', at))).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(previousRange(presetRange('this_week', at))).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(previousRange(presetRange('today', at))).toEqual({ from: '2026-12-17', to: '2026-12-17' });
    expect(previousRange(presetRange('this_year', at))).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(previousRange({ preset: 'custom', from: '2026-03-01', to: '2026-03-31' })).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(previousRange({ preset: 'custom', from: '2026-03-10', to: '2026-03-19' })).toEqual({ from: '2026-02-28', to: '2026-03-09' });
    expect(previousRange(presetRange('all', at))).toBeNull();
  });
});
