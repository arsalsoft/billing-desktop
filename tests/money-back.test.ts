import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_REMINDER, reminderMessage } from '../src/shared/reminder';
import { balance, makeShop, TODAY, type Shop } from './fixture';

// TODAY is 2026-06-15. The customer gets four unpaid bills of 100.00 at different ages, then pays 150.00.
let s: Shop;
const apples = (q: number) => [{ itemId: s.ids.apple, quantityMilli: q, unitId: s.ids.pcs, pricePaise: 10000 }];
const sale = (date: string, due = date, over = {}) => s.api.saveSale(s.sale({ txnDate: date, dueDate: due, lines: apples(1000), ...over }));
beforeEach(() => {
  s = makeShop();
  sale('2026-02-01'); // 134 days old
  sale('2026-04-01'); // 75 days
  sale('2026-05-01'); // 45 days
  sale('2026-06-10', '2026-06-25'); // 5 days, due later
  s.api.savePayment(s.payment({ amountPaise: 15000 }));
});
afterEach(() => s.db.close());

describe('ageing: who owes how long', () => {
  it('the balance sits on the newest unpaid bills; buckets by bill age; total = You will receive', () => {
    expect(balance(s, s.ids.customer)).toBe(25000);
    const t = s.api.report('ageing', { from: null, to: null });
    expect(t.rows).toHaveLength(1);
    // 250 owed: the newest bills first -> 100 (5 days), 100 (45 days), 50 of the 75-day bill
    expect(t.rows[0]).toMatchObject({ party: 'Test Customer', b30: 10000, b60: 10000, b90: 5000, bOld: 0, total: 25000, oldest: '2026-04-01' });
    expect(t.totals!.total).toBe(s.api.home(null, null, null, null).receive.totalPaise);
    // paying everything clears it
    s.api.savePayment(s.payment({ amountPaise: 25000 }));
    expect(s.api.report('ageing', { from: null, to: null }).rows).toEqual([]);
  });

  it('a balance larger than all its bills (money paid out to the party) keeps the rest as owed today', () => {
    s.api.savePayment(s.payment({ kind: 'out', amountPaise: 30000 })); // balance 550, bills 4 x 100
    const t = s.api.report('ageing', { from: null, to: null });
    expect(t.rows[0]).toMatchObject({ b30: 10000 + 15000, b60: 10000, b90: 10000, bOld: 10000, total: 55000 });
  });
});

describe('due today and overdue', () => {
  it('Home counts and amounts; the list of bills, most days late first', () => {
    sale(TODAY); // due today, unpaid
    const h = s.api.home(null, null, null, null);
    expect(h.due.dueToday).toEqual({ count: 1, amountPaise: 10000 });
    // owed 350: today 100 (due today), 06-10 100 (due 06-25: not late), 05-01 100 late, 04-01 50 late
    expect(h.due.overdue).toEqual({ count: 2, amountPaise: 15000, parties: 1 });
    const list = s.api.report('dueList', { from: null, to: null, dueFilter: 'overdue' });
    expect(list.rows.map((r) => [r.date, r.days, r.amount])).toEqual([
      ['2026-04-01', 75, 5000],
      ['2026-05-01', 45, 10000],
    ]);
    expect(s.api.report('dueList', { from: null, to: null, dueFilter: 'today' }).rows).toHaveLength(1);
    expect(s.api.report('dueList', { from: null, to: null, dueFilter: 'both' }).totals!.amount).toBe(25000);
  });
});

describe('credit limit', () => {
  const setLimit = (limit: number | null) => {
    const p = s.api.party(s.ids.customer)!;
    s.api.saveParty({ ...s.party(), id: p.id, version: p.version, name: p.name, phone: p.phone, paymentTermId: p.paymentTermId, rates: [], creditLimitPaise: limit });
  };
  it('is kept on the party; a sale over it is saved with a warning; removing it stops the warning', () => {
    setLimit(30000);
    expect(s.api.party(s.ids.customer)!.creditLimitPaise).toBe(30000);
    expect(s.api.partyOption(s.ids.customer)!.creditLimitPaise).toBe(30000);
    const over = sale(TODAY); // 250 owed + 100 = 350
    expect(over.warnings).toEqual(['Test Customer now owes Rs 350.00, Rs 50.00 over the credit limit of Rs 300.00.']);
    expect(s.api.bill(over.id)).toBeTruthy(); // saved
    setLimit(null);
    expect(s.api.partyOption(s.ids.customer)!.creditLimitPaise).toBeNull();
    expect(sale(TODAY).warnings).toEqual([]);
    // saving the party without the field keeps the limit as it is
    setLimit(50000);
    const p = s.api.party(s.ids.customer)!;
    s.api.saveParty({ ...s.party(), id: p.id, version: p.version, name: 'Renamed', paymentTermId: p.paymentTermId, rates: [] });
    expect(s.api.party(s.ids.customer)!.creditLimitPaise).toBe(50000);
    expect(() => setLimit(-1)).toThrow(/negative/);
  });
});

describe('WhatsApp reminder message', () => {
  it('in the shop\'s words with the amount and the overdue part', () => {
    s.api.saveBusinessProfile({ name: 'Made Up Store', phone: '0300-1234567', address: null, logoDataUrl: undefined });
    const [m] = s.api.reminderMessages([s.ids.customer]);
    expect(m.message).toBe(
      'Assalam-o-Alaikum Test Customer,\nYour balance with Made Up Store is Rs 250.00. Of this, Rs 150.00 is overdue.\nPlease pay at your earliest. The statement is attached.\nThank you, Made Up Store 0300-1234567',
    );
    s.api.saveReminderTemplate('{party}: Rs {amount} baqi hai. {shop}{overdue}');
    expect(s.api.reminderMessages([s.ids.customer, s.ids.other])).toEqual([
      expect.objectContaining({ name: 'Test Customer', message: 'Test Customer: Rs 250.00 baqi hai. Made Up Store Of this, Rs 150.00 is overdue.' }),
    ]); // the other party owes nothing: no reminder
    expect(reminderMessage('', { party: 'A', amountPaise: 12345678, overduePaise: 0, shop: 'S', phone: null })).toContain('Rs 1,23,456.78.');
    expect(DEFAULT_REMINDER).toContain('{amount}');
  });
});
