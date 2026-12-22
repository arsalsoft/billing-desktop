import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveExpense } from '../src/db/flows/expenses';
import { makeShop, TODAY, type Shop } from './fixture';

let s: Shop;
const apples = (q: number) => [{ itemId: s.ids.apple, quantityMilli: q, unitId: s.ids.pcs, pricePaise: 10000 }];
beforeEach(() => {
  s = makeShop();
  // today: cash sale 300 (paid 300 cash), credit sale 200 (paid 50 cash), sale 100 paid by bank,
  // payment in 120 cash, payment out 40 cash, cash expense 25, bank expense 10, yesterday's sale (not counted)
  s.api.saveSale(s.sale({ lines: apples(3000), receivedPaise: 30000 }));
  s.api.saveSale(s.sale({ lines: apples(2000), receivedPaise: 5000 }));
  s.api.saveSale(s.sale({ lines: apples(1000), receivedPaise: 10000, paymentTypeId: s.ids.bank }));
  s.api.saveSale(s.sale({ txnDate: '2026-06-14', dueDate: '2026-06-14', lines: apples(1000), receivedPaise: 10000 }));
  s.api.savePayment(s.payment({ amountPaise: 12000 }));
  s.api.savePayment(s.payment({ kind: 'out', partyId: s.ids.other, amountPaise: 4000 }));
  const cat = s.api.addExpenseCategory('Tea');
  saveExpense(s.db, s.ds, { id: randomUUID(), categoryId: cat.id, amountPaise: 2500, paymentTypeId: s.ids.cash, txnDate: TODAY, txnTimeSeconds: 0, description: null });
  saveExpense(s.db, s.ds, { id: randomUUID(), categoryId: cat.id, amountPaise: 1000, paymentTypeId: s.ids.bank, txnDate: TODAY, txnTimeSeconds: 0, description: null });
});
afterEach(() => s.db.close());

describe('close the day', () => {
  it('expected cash = cash in - cash out - cash expenses today', () => {
    const d = s.api.daySummary();
    expect(d.sales).toEqual({ count: 3, totalPaise: 60000, cashPaise: 35000, otherPaidPaise: 10000, creditPaise: 15000 });
    expect(d.paymentsIn).toEqual({ count: 1, totalPaise: 12000, cashPaise: 12000 });
    expect(d.expenses).toEqual({ count: 2, totalPaise: 3500, cashPaise: 2500 });
    expect(d.cashInPaise).toBe(35000 + 12000);
    expect(d.cashOutPaise).toBe(4000 + 2500);
    expect(d.expectedPaise).toBe(47000 - 6500);
    expect(d.closing).toBeNull();
    // cash added or taken out of the drawer counts too
    s.api.saveMoneyMove({ id: randomUUID(), type: 'reduce', date: TODAY, amountPaise: 1000, fromTypeId: s.ids.cash, reason: 'Owner took cash' });
    expect(s.api.daySummary().expectedPaise).toBe(40500 - 1000);
  });

  it('the count is saved with the difference; a difference needs a note; closing again replaces it; synced and audited', () => {
    expect(() => s.api.closeDay({ countedPaise: 40000 })).toThrow(/note/);
    const before = s.outboxCount();
    const d = s.api.closeDay({ countedPaise: 40000, note: 'Rs 5 coin missing' });
    expect(d.closing).toMatchObject({ countedPaise: 40000, differencePaise: -500, note: 'Rs 5 coin missing', userName: 'Owner' });
    expect(s.outboxCount()).toBeGreaterThan(before);
    s.ds.actor = { id: 'u1', name: 'Arif' };
    const again = s.api.closeDay({ countedPaise: 40500 });
    expect(again.closing).toMatchObject({ differencePaise: 0, userName: 'Arif', note: null });
    expect(s.db.prepare(`SELECT COUNT(*) AS n FROM day_closings WHERE deleted_at IS NULL`).get()).toEqual({ n: 1 });
    expect(s.api.auditLog({}).rows.some((r) => r.table === 'day_closings' && r.userName === 'Arif')).toBe(true);
    expect(() => s.api.closeDay({ countedPaise: -1 })).toThrow(/counted/);
  });

  it('the one-page summary report has the sales, money, cash and the count', () => {
    s.api.closeDay({ countedPaise: 40500 });
    const t = s.api.report('daySummary', { from: null, to: null, date: TODAY });
    const value = (label: string) => t.rows.find((r) => r.label === label)?.amount;
    expect(value('Bills')).toBe(60000);
    expect(value('Credit given (left unpaid)')).toBe(15000);
    expect(value('Received from parties')).toBe(12000);
    expect(value('Cash expected in the drawer')).toBe(40500);
    expect(value('Cash counted')).toBe(40500);
    expect(t.rows.find((r) => r.label === 'Difference')).toBeTruthy();
    expect(t.notes[0]).toMatch(/^Closed by Owner at /);
  });

  it('opening cash in the drawer (optional) is added to the expected cash; the last count is offered', () => {
    expect(s.api.daySummary().lastCountedPaise).toBeNull();
    expect(s.api.daySummary(undefined, 5000).expectedPaise).toBe(40500 + 5000);
    const d = s.api.closeDay({ countedPaise: 45500, openingPaise: 5000 });
    expect(d).toMatchObject({ openingPaise: 5000, expectedPaise: 45500 });
    expect(d.closing).toMatchObject({ openingPaise: 5000, differencePaise: 0 });
    // the next day offers today's count as its opening cash; the saved day keeps its opening
    expect(s.api.daySummary('2026-06-16').lastCountedPaise).toBe(45500);
    expect(s.api.daySummary().expectedPaise).toBe(45500);
    expect(() => s.api.closeDay({ countedPaise: 1, openingPaise: -1, note: 'x' })).toThrow(/opening cash/);
    const t = s.api.report('daySummary', { from: null, to: null, date: '2026-06-15' });
    expect(t.rows.find((r) => r.label === 'Opening cash in drawer')?.amount).toBe(5000);
  });
});
