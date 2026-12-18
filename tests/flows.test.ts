import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeItemStock, computePartyBalance, refreshPartyBalance } from '../src/db/ledger';
import { calcBill } from '../src/shared/bill-math';
import { TODAY, balance, makeShop, stock, type Shop } from './fixture';

let s: Shop;
beforeEach(() => {
  s = makeShop();
});
afterEach(() => s.db.close());

/** Cached balances and stock must always equal the formulas. */
function expectConsistent() {
  for (const p of s.db.prepare('SELECT id, current_balance_paise AS b FROM parties').all() as { id: string; b: number }[]) {
    expect(computePartyBalance(s.db, p.id)).toBe(p.b);
  }
  for (const i of s.db.prepare('SELECT id, stock_qty_milli AS q FROM items').all() as { id: string; q: number }[]) {
    expect(computeItemStock(s.db, i.id)).toBe(i.q);
  }
}

describe('sale', () => {
  it('saves a credit sale: number, stock down, balance up, outbox rows', () => {
    const before = s.outboxCount();
    const r = s.api.saveSale(s.sale({ lines: [{ itemId: s.ids.apple, quantityMilli: 2000, unitId: s.ids.pcs, pricePaise: 10000 }] }));
    expect(r.refNumber).toBe('1');
    expect(r.duplicate).toBe(false);
    const bill = s.api.bill(r.id)!;
    expect(bill).toMatchObject({ totalPaise: 20000, paidPaise: 0, duePaise: 20000, status: 'unpaid', partyName: 'Test Customer' });
    expect(stock(s, s.ids.apple)).toBe(8000);
    expect(balance(s, s.ids.customer)).toBe(20000);
    // bill + line + series; balance and stock are worked out here, never sent as numbers
    const tables = (s.db.prepare('SELECT DISTINCT table_name FROM sync_outbox WHERE id > ?').all(before) as { table_name: string }[]).map((r) => r.table_name);
    expect(tables.sort()).toEqual(['number_series', 'transaction_lines', 'transactions']);
    expect(s.ds.get('parties', s.ids.customer)!.version).toBe(1); // balance change did not bump the party
    expectConsistent();
  });

  it('uses the special rate list for the party (screen picks it) and stores the price given', () => {
    expect(s.api.partyRates(s.ids.customer)).toEqual({ [s.ids.pear]: 3000 });
    expect(s.api.partyRates(s.ids.other)).toEqual({});
    const r = s.api.saveSale(s.sale({ lines: [{ itemId: s.ids.pear, quantityMilli: 1000, unitId: s.ids.pcs, pricePaise: 3000 }] }));
    expect(s.api.bill(r.id)!.lines[0].pricePaise).toBe(3000);
  });

  it('discount 6.666% with round off down', () => {
    const lines = [{ itemId: s.ids.pear, quantityMilli: 10_000, unitId: s.ids.pcs, pricePaise: 3333 }]; // 333.30
    const r = s.api.saveSale(s.sale({ lines, discountMode: 'percent', discountPctMilli: 6666, roundOff: true }));
    const bill = s.api.bill(r.id)!;
    // 33330 * 6.666% = 2221.78 -> 2222; 33330 - 2222 = 31108 -> round off -8 -> 31100
    expect(bill).toMatchObject({ subtotalPaise: 33330, discountPaise: 2222, discountPctMilli: 6666, roundOffPaise: -8, totalPaise: 31100 });
  });

  it('discount by amount sets the percent; round off up and at exactly half', () => {
    const m = calcBill({ lines: [{ quantityMilli: 1000, pricePaise: 10060 }], discountMode: 'amount', discountPctMilli: 0, discountPaise: 0, roundOff: true });
    expect(m).toMatchObject({ roundOffPaise: 40, totalPaise: 10100 });
    const half = calcBill({ lines: [{ quantityMilli: 1000, pricePaise: 10050 }], discountMode: 'amount', discountPctMilli: 0, discountPaise: 0, roundOff: true });
    expect(half).toMatchObject({ roundOffPaise: 50, totalPaise: 10100 });
    const byAmount = calcBill({ lines: [{ quantityMilli: 3000, pricePaise: 10000 }], discountMode: 'amount', discountPctMilli: 0, discountPaise: 2000, roundOff: false });
    expect(byAmount).toMatchObject({ discountPctMilli: 6667, totalPaise: 28000 });
  });

  it('walk-in name with no saved party must be paid in full', () => {
    const lines = [{ itemId: s.ids.apple, quantityMilli: 1000, unitId: s.ids.pcs, pricePaise: 10000 }];
    expect(() => s.api.saveSale(s.sale({ partyId: null, walkInName: 'Passing Buyer', lines, receivedPaise: 0 }))).toThrow(/paid in full/);
    const r = s.api.saveSale(s.sale({ partyId: null, walkInName: 'Passing Buyer', lines, receivedPaise: 10000 }));
    expect(s.api.bill(r.id)).toMatchObject({ partyName: 'Passing Buyer', partyId: null, walkInName: 'Passing Buyer', status: 'paid' });
    expect(stock(s, s.ids.apple)).toBe(9000);
    expectConsistent();
  });

  it('selling into negative stock warns but saves', () => {
    const r = s.api.saveSale(s.sale({ lines: [{ itemId: s.ids.apple, quantityMilli: 15_000, unitId: s.ids.pcs, pricePaise: 10000 }] }));
    expect(r.warnings.join()).toMatch(/Apple.*-5\.00/);
    expect(stock(s, s.ids.apple)).toBe(-5000);
  });

  it('saving the same bill twice (double click, second window) creates one bill', () => {
    const input = s.sale();
    const first = s.api.saveSale(input);
    const count = s.outboxCount();
    const second = s.api.saveSale(input);
    expect(second).toMatchObject({ id: first.id, refNumber: first.refNumber, duplicate: true });
    expect(s.outboxCount()).toBe(count);
    expect(s.api.listBills({ txnType: 'sale' }).count).toBe(1);
    expect(stock(s, s.ids.apple)).toBe(9000);
  });

  it('bill numbers never repeat, also after deletes, and start after imported numbers', () => {
    s.ds.insert('transactions', { txn_type: 'sale', txn_date: '2026-01-01', ref_number: '41', legacy_id: 41 });
    const a = s.api.saveSale(s.sale());
    const b = s.api.saveSale(s.sale());
    expect([a.refNumber, b.refNumber]).toEqual(['42', '43']);
    s.api.deleteSale(b.id);
    const c = s.api.saveSale(s.sale());
    expect(c.refNumber).toBe('44');
    const series = s.db.prepare('SELECT * FROM number_series').all() as any[];
    expect(series).toHaveLength(1);
    expect(series[0]).toMatchObject({ owner_device_id: s.ds.deviceId, txn_type: 'sale', next_number: 45 });
  });

  it('uses the business invoice prefix and skips numbers another device already used', () => {
    s.db.prepare("UPDATE business_profile SET invoice_prefix = 'D-'").run();
    s.ds.insert('transactions', { txn_type: 'sale', txn_date: '2026-01-01', ref_number: 'D-7' });
    expect(s.api.saveSale(s.sale()).refNumber).toBe('D-8');
    s.ds.insert('transactions', { txn_type: 'sale', txn_date: '2026-01-01', ref_number: 'D-9' }); // e.g. synced in
    expect(s.api.saveSale(s.sale()).refNumber).toBe('D-10');
  });

  it('editing fixes stock and balance; removing a line gives stock back', () => {
    const input = s.sale({
      lines: [
        { itemId: s.ids.apple, quantityMilli: 2000, unitId: s.ids.pcs, pricePaise: 10000 },
        { itemId: s.ids.pear, quantityMilli: 1000, unitId: s.ids.pcs, pricePaise: 3000 },
      ],
    });
    const r = s.api.saveSale(input);
    expect(stock(s, s.ids.pear)).toBe(4000);
    const bill = s.api.bill(r.id)!;
    s.api.saveSale({
      ...input,
      version: bill.version,
      lines: [{ id: bill.lines[0].id, itemId: s.ids.apple, quantityMilli: 5000, unitId: s.ids.pcs, pricePaise: 10000 }],
    });
    expect(stock(s, s.ids.apple)).toBe(5000);
    expect(stock(s, s.ids.pear)).toBe(5000);
    expect(balance(s, s.ids.customer)).toBe(50000);
    // moving the bill to another party moves the balance
    const b2 = s.api.bill(r.id)!;
    s.api.saveSale({ ...input, version: b2.version, partyId: s.ids.other, lines: [{ id: b2.lines[0].id, itemId: s.ids.apple, quantityMilli: 5000, unitId: s.ids.pcs, pricePaise: 10000 }] });
    expect(balance(s, s.ids.customer)).toBe(0);
    expect(balance(s, s.ids.other)).toBe(50000);
    expectConsistent();
  });

  it('refuses an edit based on an old copy', () => {
    const input = s.sale();
    const r = s.api.saveSale(input);
    const v = s.api.bill(r.id)!.version;
    s.api.saveSale({ ...input, version: v, description: 'first edit' });
    expect(() => s.api.saveSale({ ...input, version: v, description: 'stale edit' })).toThrow(/changed somewhere else/);
  });

  it('editing a paid bill below what was received leaves an advance', () => {
    const lines = [{ itemId: s.ids.apple, quantityMilli: 10_000, unitId: s.ids.pcs, pricePaise: 10000 }];
    const input = s.sale({ lines, receivedPaise: 100000 });
    const r = s.api.saveSale(input);
    expect(balance(s, s.ids.customer)).toBe(0);
    const bill = s.api.bill(r.id)!;
    const res = s.api.saveSale({ ...input, version: bill.version, lines: [{ ...lines[0], id: bill.lines[0].id, quantityMilli: 6000 }] });
    expect(res.warnings.join()).toMatch(/advance/);
    expect(s.api.bill(r.id)).toMatchObject({ totalPaise: 60000, paidPaise: 100000, duePaise: -40000, status: 'paid' });
    expect(balance(s, s.ids.customer)).toBe(-40000); // in the party's favour
    expectConsistent();
  });

  it('editing a bill below its linked payments trims the links; the rest is advance', () => {
    const lines = [{ itemId: s.ids.apple, quantityMilli: 10_000, unitId: s.ids.pcs, pricePaise: 10000 }];
    const input = s.sale({ lines });
    const r = s.api.saveSale(input);
    s.api.savePayment(s.payment({ amountPaise: 100000, links: [{ billId: r.id, amountPaise: 100000 }] }));
    expect(s.api.bill(r.id)!.status).toBe('paid');
    const bill = s.api.bill(r.id)!;
    const res = s.api.saveSale({ ...input, version: bill.version, lines: [{ ...lines[0], id: bill.lines[0].id, quantityMilli: 6000 }] });
    expect(res.warnings.join()).toMatch(/Rs 400\.00.*advance/);
    expect(s.api.bill(r.id)).toMatchObject({ totalPaise: 60000, linkedPaise: 60000, duePaise: 0, status: 'paid' });
    expect(balance(s, s.ids.customer)).toBe(-40000);
    expectConsistent();
  });

  it('a deleted party or item still shows on old bills; old lines can keep them', () => {
    const input = s.sale();
    const r = s.api.saveSale(input);
    s.api.deleteItem(s.ids.apple);
    s.api.deleteParty(s.ids.customer);
    const bill = s.api.bill(r.id)!;
    expect(bill).toMatchObject({ partyName: 'Test Customer', partyDeleted: true });
    expect(bill.lines[0]).toMatchObject({ itemName: 'Apple', itemDeleted: true });
    // editing the old bill keeps working
    s.api.saveSale({ ...input, version: bill.version, description: 'note', lines: [{ ...input.lines[0], id: bill.lines[0].id }] });
    // a new bill cannot use them
    expect(() => s.api.saveSale(s.sale())).toThrow(/deleted/);
    expect(() => s.api.saveSale(s.sale({ partyId: s.ids.other }))).toThrow(/Apple.*deleted/);
    expect(s.api.searchItems('App')).toHaveLength(0);
    expect(s.api.searchParties('Test')).toHaveLength(0);
  });
});

describe('delete and restore', () => {
  it('soft deletes a bill, lists it as deleted and restores it with its number', () => {
    const r = s.api.saveSale(s.sale());
    s.api.deleteSale(r.id);
    expect(s.db.prepare('SELECT deleted_at FROM transactions WHERE id = ?').get(r.id)).toMatchObject({ deleted_at: expect.any(String) });
    expect(stock(s, s.ids.apple)).toBe(10_000);
    expect(balance(s, s.ids.customer)).toBe(0);
    expect(s.api.listBills({ txnType: 'sale' }).count).toBe(0);
    expect(s.api.listBills({ txnType: 'sale', deleted: true }).rows.map((b) => b.id)).toEqual([r.id]);
    expect(s.api.bill(r.id)!.lines).toHaveLength(1); // lines still visible on a deleted bill
    s.api.restoreSale(r.id);
    expect(s.api.bill(r.id)).toMatchObject({ deleted: false, refNumber: r.refNumber, totalPaise: 10000 });
    expect(stock(s, s.ids.apple)).toBe(9000);
    expect(balance(s, s.ids.customer)).toBe(10000);
    expectConsistent();
  });

  it('deleting a bill with a linked payment unlinks it and keeps the payment as advance', () => {
    const r = s.api.saveSale(s.sale());
    const p = s.api.savePayment(s.payment({ amountPaise: 10000, links: [{ billId: r.id, amountPaise: 10000 }] }));
    const { warnings } = s.api.deleteSale(r.id);
    expect(warnings.join()).toMatch(/advance/);
    expect(s.api.payment(p.id)!.links).toEqual([]);
    expect(balance(s, s.ids.customer)).toBe(-10000);
    s.api.restoreSale(r.id);
    expect(s.api.bill(r.id)!.status).toBe('unpaid'); // links do not come back
    expect(balance(s, s.ids.customer)).toBe(0);
    expectConsistent();
  });

  it('restoring a bill whose party was deleted asks to restore the party first', () => {
    const r = s.api.saveSale(s.sale());
    s.api.deleteSale(r.id);
    s.api.deleteParty(s.ids.customer);
    expect(() => s.api.restoreSale(r.id)).toThrow(/Restore the party first/);
    s.api.restoreParty(s.ids.customer);
    s.api.restoreSale(r.id);
    expect(s.api.bill(r.id)!.deleted).toBe(false);
  });
});

describe('payments', () => {
  it('partial payment, then a second payment that clears the bill', () => {
    const lines = [{ itemId: s.ids.apple, quantityMilli: 10_000, unitId: s.ids.pcs, pricePaise: 10000 }];
    const bill = s.api.saveSale(s.sale({ lines }));
    expect(s.api.unpaidBills(s.ids.customer, 'in')).toEqual([expect.objectContaining({ id: bill.id, duePaise: 100000 })]);
    const p1 = s.api.savePayment(s.payment({ amountPaise: 40000, links: [{ billId: bill.id, amountPaise: 40000 }] }));
    expect(p1.refNumber).toBe('1');
    expect(s.api.bill(bill.id)).toMatchObject({ status: 'partial', duePaise: 60000 });
    expect(balance(s, s.ids.customer)).toBe(60000);
    expect(() => s.api.savePayment(s.payment({ amountPaise: 70000, links: [{ billId: bill.id, amountPaise: 70000 }] }))).toThrow(/only Rs 600\.00 due/);
    s.api.savePayment(s.payment({ amountPaise: 60000, links: [{ billId: bill.id, amountPaise: 60000 }] }));
    expect(s.api.bill(bill.id)).toMatchObject({ status: 'paid', duePaise: 0 });
    expect(s.db.prepare('SELECT payment_status FROM transactions WHERE id = ?').get(bill.id)).toEqual({ payment_status: 'paid' });
    expect(balance(s, s.ids.customer)).toBe(0);
    expect(s.api.unpaidBills(s.ids.customer, 'in')).toEqual([]);
    expectConsistent();
  });

  it('lists unpaid bills oldest first and counts a payment\'s own links as free when editing it', () => {
    const b1 = s.api.saveSale(s.sale({ txnDate: '2026-06-10', dueDate: '2026-06-10' }));
    const b2 = s.api.saveSale(s.sale({ txnDate: '2026-06-01', dueDate: '2026-06-01' }));
    expect(s.api.unpaidBills(s.ids.customer, 'in').map((b) => b.id)).toEqual([b2.id, b1.id]);
    const p = s.api.savePayment(s.payment({ amountPaise: 10000, links: [{ billId: b2.id, amountPaise: 10000 }] }));
    expect(s.api.unpaidBills(s.ids.customer, 'in').map((b) => b.id)).toEqual([b1.id]);
    expect(s.api.unpaidBills(s.ids.customer, 'in', p.id).map((b) => b.id)).toEqual([b2.id, b1.id]);
    // edit: move the link from b2 to b1
    const pay = s.api.payment(p.id)!;
    s.api.savePayment({ ...s.payment(), id: p.id, version: pay.version, amountPaise: 10000, links: [{ billId: b1.id, amountPaise: 10000 }] });
    expect(s.api.bill(b1.id)!.status).toBe('paid');
    expect(s.api.bill(b2.id)!.status).toBe('unpaid');
  });

  it('refuses links to another party\'s bill or more than the payment', () => {
    const mine = s.api.saveSale(s.sale());
    const theirs = s.api.saveSale(s.sale({ partyId: s.ids.other }));
    expect(() => s.api.savePayment(s.payment({ links: [{ billId: theirs.id, amountPaise: 100 }] }))).toThrow(/does not belong/);
    expect(() => s.api.savePayment(s.payment({ amountPaise: 5000, links: [{ billId: mine.id, amountPaise: 6000 }] }))).toThrow(/more than the payment/);
  });

  it('payment out raises what the party owes; delete and restore', () => {
    const p = s.api.savePayment(s.payment({ kind: 'out', amountPaise: 25000 }));
    expect(balance(s, s.ids.customer)).toBe(25000);
    expect(s.api.payment(p.id)).toMatchObject({ kind: 'out', amountPaise: 25000, refNumber: '1' });
    s.api.deletePayment(p.id);
    expect(balance(s, s.ids.customer)).toBe(0);
    s.api.restorePayment(p.id);
    expect(balance(s, s.ids.customer)).toBe(25000);
    expectConsistent();
  });

  it('double save of a payment creates one payment', () => {
    const input = s.payment();
    s.api.savePayment(input);
    expect(s.api.savePayment(input).duplicate).toBe(true);
    expect(s.api.listBills({ txnType: 'payment_in' }).count).toBe(1);
  });
});

describe('parties', () => {
  it('opening balance: create, change date and amount, remove', () => {
    const input = s.party({ name: 'Old Debtor', openingBalancePaise: 50000, openingBalanceDate: '2026-05-01' });
    const id = s.api.saveParty(input).id;
    expect(s.api.party(id)).toMatchObject({ openingBalancePaise: 50000, openingBalanceDate: '2026-05-01', balancePaise: 50000 });
    let v = s.api.party(id)!.version;
    s.api.saveParty({ ...input, version: v, openingBalancePaise: -20000, openingBalanceDate: '2026-05-02' });
    expect(s.api.party(id)).toMatchObject({ openingBalancePaise: -20000, openingBalanceDate: '2026-05-02', balancePaise: -20000 });
    v = s.api.party(id)!.version;
    s.api.saveParty({ ...input, version: v, openingBalancePaise: 0 });
    expect(s.api.party(id)).toMatchObject({ openingBalancePaise: 0, openingBalanceDate: null, balancePaise: 0 });
    expectConsistent();
  });

  it('special rates: add, change, remove', () => {
    const p = s.api.party(s.ids.customer)!;
    expect(p.rates).toEqual([{ itemId: s.ids.pear, itemName: 'Pear', salePricePaise: 3000 }]);
    s.api.saveParty({ ...s.party(), id: p.id, version: p.version, paymentTermId: s.ids.net15, rates: [{ itemId: s.ids.apple, salePricePaise: 9500 }] });
    expect(s.api.partyRates(p.id)).toEqual({ [s.ids.apple]: 9500 });
  });

  it('search by name or phone, list sorted by balance, statement with running balance', () => {
    s.api.saveSale(s.sale({ partyId: s.ids.other, txnDate: '2026-06-02', dueDate: '2026-06-02' }));
    expect(s.api.searchParties('1111').map((p) => p.name)).toEqual(['Test Customer']);
    expect(s.api.searchParties('sec').map((p) => p.name)).toEqual(['Second Party']);
    expect(s.api.searchParties('Test')[0].paymentTermDays).toBe(15);

    const partyId = s.api.saveParty(s.party({ name: 'Statement Party', openingBalancePaise: 5000, openingBalanceDate: '2026-05-01' })).id;
    s.api.saveSale(s.sale({ partyId, txnDate: '2026-06-01', dueDate: '2026-06-01' })); // +10000
    s.api.savePayment(s.payment({ partyId, amountPaise: 3000, txnDate: '2026-06-03' })); // -3000
    s.api.saveSale(s.sale({ partyId, txnDate: '2026-06-20', dueDate: '2026-06-20' })); // outside range
    const list = s.api.listParties();
    expect(list[0].name).toBe('Statement Party'); // highest balance first
    expect(list.find((p) => p.name === 'Second Party')!.lastBillDate).toBe('2026-06-02');

    const st = s.api.partyStatement(partyId, '2026-06-01', '2026-06-10')!;
    expect(st.openingPaise).toBe(5000);
    expect(st.rows.map((r) => [r.txnType, r.effectPaise, r.runningPaise])).toEqual([
      ['sale', 10000, 15000],
      ['payment_in', -3000, 12000],
    ]);
    expect(st.closingPaise).toBe(12000);
    const all = s.api.partyStatement(partyId, '2000-01-01', '2099-12-31')!;
    expect(all.rows[0].txnType).toBe('party_opening_balance');
    expect(all.closingPaise).toBe(balance(s, partyId));
  });
});

describe('items', () => {
  it('opening stock, adjustments and history with running stock', () => {
    s.api.adjustStock({ itemId: s.ids.apple, direction: 'add', quantityMilli: 4000, date: '2026-06-05', reason: 'found box' });
    s.api.adjustStock({ itemId: s.ids.apple, direction: 'reduce', quantityMilli: 1500, date: '2026-06-06', reason: 'damaged' });
    s.api.saveSale(s.sale({ lines: [{ itemId: s.ids.apple, quantityMilli: 2000, unitId: s.ids.pcs, pricePaise: 10000 }] }));
    expect(stock(s, s.ids.apple)).toBe(10_500);
    const h = s.api.itemHistory(s.ids.apple);
    expect(h.map((r) => [r.label, r.changeMilli, r.runningMilli])).toEqual([
      ['Opening stock', 10000, 10000],
      ['Stock added', 4000, 14000],
      ['Stock reduced', -1500, 12500],
      ['Sale invoice', -2000, 10500],
    ]);
    expect(h[3].partyName).toBe('Test Customer');
    expect(() => s.api.adjustStock({ itemId: s.ids.apple, direction: 'add', quantityMilli: 0, date: TODAY, reason: null })).toThrow();
    expectConsistent();
  });

  it('editing opening stock moves stock; codes must be unique; low stock marker', () => {
    const it = s.api.item(s.ids.apple)!;
    s.api.saveItem({ ...it, version: it.version, openingStockMilli: 20_000, openingStockDate: '2026-06-01' });
    expect(stock(s, s.ids.apple)).toBe(20_000);
    expect(() =>
      s.api.saveItem({ id: randomUUID(), name: 'Copy', code: 'AP', categoryId: null, unitId: null, salePricePaise: 0, purchasePricePaise: 0, openingStockMilli: 0, openingStockDate: TODAY, minStockMilli: 0 }),
    ).toThrow(/code AP/);
    expect(s.api.listItems(undefined, true).map((i) => i.name)).toEqual(['Pear']); // 5 < min 8
    expect(s.api.listItems('fru').length).toBe(2); // by category
    expect(s.api.searchItems('PE')[0].name).toBe('Pear'); // exact code first
    expectConsistent();
  });
});

describe('settings', () => {
  it('business profile with logo, app settings, bank account', () => {
    const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    s.api.saveBusinessProfile({ name: 'Renamed Store', phone: '123', address: 'Main Road', logoDataUrl: png });
    expect(s.api.businessProfile()).toMatchObject({ name: 'Renamed Store', phone: '123', logoDataUrl: png });
    s.api.saveBusinessProfile({ name: 'Renamed Store', phone: '123', address: null });
    expect(s.api.businessProfile().logoDataUrl).toBe(png); // kept
    s.api.saveBusinessProfile({ name: 'Renamed Store', phone: null, address: null, logoDataUrl: null });
    expect(s.api.businessProfile().logoDataUrl).toBeNull();
    expect(() => s.api.saveBusinessProfile({ name: 'x', phone: null, address: null, logoDataUrl: 'data:text/html;base64,AA==' })).toThrow();

    expect(s.api.appSettings()).toEqual({ roundOffDefault: true, defaultPaymentTypeId: s.ids.cash, counterPartyId: null });
    s.api.saveAppSettings({ roundOffDefault: false, defaultPaymentTypeId: s.ids.bank, counterPartyId: s.ids.other });
    expect(s.api.appSettings()).toEqual({ roundOffDefault: false, defaultPaymentTypeId: s.ids.bank, counterPartyId: s.ids.other });
    // bank accounts are added in Cash and bank only (tests/documents-money.test.ts)
    expect('addBankAccount' in s.api).toBe(false);
  });
});

describe('outbox', () => {
  it('every flow write lands in the outbox, and every outbox row points at a real row', () => {
    const before = s.outboxCount();
    const sale = s.api.saveSale(s.sale());
    s.api.savePayment(s.payment({ links: [{ billId: sale.id, amountPaise: 10000 }] }));
    s.api.adjustStock({ itemId: s.ids.pear, direction: 'add', quantityMilli: 1000, date: TODAY, reason: null });
    s.api.deleteSale(sale.id);
    s.api.saveAppSettings({ roundOffDefault: false, defaultPaymentTypeId: null, counterPartyId: null });
    expect(s.outboxCount()).toBeGreaterThan(before + 10);
    const rows = s.db.prepare('SELECT table_name, row_id, payload FROM sync_outbox').all() as { table_name: string; row_id: string; payload: string }[];
    for (const r of rows) {
      const live = s.db.prepare(`SELECT version FROM ${r.table_name} WHERE id = ?`).get(r.row_id) as { version: number };
      expect(live).toBeTruthy();
      expect(JSON.parse(r.payload).version).toBeLessThanOrEqual(live.version);
    }
    // the last outbox row of every changed row holds its current version
    const latest = s.db
      .prepare(`SELECT table_name, row_id, payload FROM sync_outbox WHERE id IN (SELECT MAX(id) FROM sync_outbox GROUP BY table_name, row_id)`)
      .all() as { table_name: string; row_id: string; payload: string }[];
    for (const r of latest) {
      const live = s.db.prepare(`SELECT version FROM ${r.table_name} WHERE id = ?`).get(r.row_id) as { version: number };
      expect(JSON.parse(r.payload).version).toBe(live.version);
    }
  });
});

describe('counter party', () => {
  it('defaults to a party named "Cash Sale" (any case); the setting overrides; a deleted one falls back', () => {
    expect(s.api.appSettings().counterPartyId).toBeNull();
    const cash = s.api.saveParty(s.party({ name: 'cash SALE', phone: null })).id;
    expect(s.api.appSettings().counterPartyId).toBe(cash);
    s.api.saveAppSettings({ roundOffDefault: true, defaultPaymentTypeId: s.ids.cash, counterPartyId: s.ids.other });
    expect(s.api.appSettings().counterPartyId).toBe(s.ids.other);
    s.api.deleteParty(s.ids.other);
    expect(s.api.appSettings().counterPartyId).toBe(cash);
    expect(() => s.api.saveAppSettings({ roundOffDefault: true, defaultPaymentTypeId: null, counterPartyId: s.ids.other })).toThrow(/Counter party/);
  });

  it('a counter sale keeps the typed name on the bill, belongs to the counter party, and may leave a balance', () => {
    const cash = s.api.saveParty(s.party({ name: 'Cash Sale', phone: null })).id;
    const r = s.api.saveSale(s.sale({ partyId: cash, walkInName: 'Passing Buyer', receivedPaise: 6000 }));
    expect(s.api.bill(r.id)).toMatchObject({ partyId: cash, partyName: 'Passing Buyer', walkInName: 'Passing Buyer', duePaise: 4000, status: 'partial' });
    expect(balance(s, cash)).toBe(4000);
    expect(s.api.listBills({ txnType: 'sale' }).rows[0].partyName).toBe('Passing Buyer');
  });
});

describe('old payments set against old bills', () => {
  const legacySale = (id: number, date: string, total: number, paid: number) =>
    s.ds.insert('transactions', {
      legacy_id: id, txn_type: 'sale', party_id: s.ids.customer, txn_date: date, total_paise: total, paid_paise: paid,
      balance_paise: total - paid, payment_status: paid === 0 ? 'unpaid' : paid >= total ? 'paid' : 'partial',
    }).id;
  const legacyPayment = (id: number, date: string, amount: number) =>
    s.ds.insert('transactions', {
      legacy_id: id, txn_type: 'payment_in', party_id: s.ids.customer, txn_date: date, total_paise: amount, paid_paise: amount, payment_status: 'paid',
    }).id;

  it('links oldest payment to oldest bill, changes statuses, keeps balances, and does nothing new the second time', () => {
    const b1 = legacySale(1, '2026-01-01', 10000, 0);
    const b2 = legacySale(2, '2026-01-02', 20000, 5000);
    const b3 = legacySale(3, '2026-01-03', 30000, 0);
    legacyPayment(10, '2026-01-05', 12000);
    legacyPayment(11, '2026-01-06', 6000);
    // a payment made in this app is never touched
    const mine = s.api.savePayment(s.payment({ amountPaise: 1000 })).id;
    refreshPartyBalance(s.db, s.ds, s.ids.customer); // rows above were written without a flow
    const balanceBefore = balance(s, s.ids.customer);

    const r = s.api.linkOldPayments();
    // 12000 -> b1 10000 (paid), b2 2000; 6000 -> b2 6000 (due 15000 -> 7000, still partial)
    expect(r).toMatchObject({ linksAdded: 3, amountLinkedPaise: 18000, billsChanged: 1 });
    expect(s.api.bill(b1)!.status).toBe('paid');
    expect(s.api.bill(b2)).toMatchObject({ status: 'partial', duePaise: 7000 });
    expect(s.api.bill(b3)!.status).toBe('unpaid');
    expect(s.api.payment(mine)!.links).toEqual([]);
    expect(balance(s, s.ids.customer)).toBe(balanceBefore);
    expect(s.api.oldPaymentsLinkedAt()).toBe(r.ranAt);

    const outbox = s.outboxCount();
    const again = s.api.linkOldPayments();
    expect(again).toMatchObject({ linksAdded: 0, amountLinkedPaise: 18000, billsChanged: 0 });
    expect(s.outboxCount() - outbox).toBeLessThanOrEqual(2); // at most the "last run" time (and its audit row)
    expect(balance(s, s.ids.customer)).toBe(balanceBefore);
  });

  it('clears the opening balance first, then sales oldest first; fixes links made by the older rule', () => {
    const opening = s.ds.insert('transactions', {
      legacy_id: 50, txn_type: 'party_opening_balance', party_id: s.ids.customer, txn_date: '2026-03-01',
      total_paise: 15000, paid_paise: 0, balance_paise: 15000, payment_status: 'unpaid',
    }).id;
    const b1 = legacySale(1, '2026-01-01', 10000, 0); // dated before the opening balance entry
    const b2 = legacySale(2, '2026-01-02', 20000, 0);
    const pay = legacyPayment(10, '2026-01-05', 20000);
    refreshPartyBalance(s.db, s.ds, s.ids.customer);
    const balanceBefore = balance(s, s.ids.customer);
    // the older rule had set the payment against the sales only
    s.ds.insert('payment_links', { payment_id: pay, bill_id: b1, amount_paise: 10000 });
    s.ds.insert('payment_links', { payment_id: pay, bill_id: b2, amount_paise: 10000 });

    const r = s.api.linkOldPayments();
    // 20000 -> opening 15000 (cleared), b1 5000 (part paid); b2 back to unpaid
    expect(s.api.bill(opening)).toMatchObject({ duePaise: 0, status: 'paid' });
    expect(s.api.bill(b1)).toMatchObject({ duePaise: 5000, status: 'partial' });
    expect(s.api.bill(b2)).toMatchObject({ duePaise: 20000, status: 'unpaid' });
    expect(r).toMatchObject({ amountLinkedPaise: 20000, linksAdded: 1 });
    expect(balance(s, s.ids.customer)).toBe(balanceBefore);
    expect(s.api.linkOldPayments()).toMatchObject({ linksAdded: 0, billsChanged: 0 });
  });

  it('old bills go back to the old paid / balance once at start-up; app links and balances stay', async () => {
    const { restoreOldBillValuesOnce } = await import('../src/db/flows/old-payments');
    const b1 = legacySale(1, '2026-01-01', 10000, 0);
    const b2 = legacySale(2, '2026-01-02', 20000, 5000);
    legacyPayment(10, '2026-01-05', 12000);
    refreshPartyBalance(s.db, s.ds, s.ids.customer);
    s.api.linkOldPayments(); // the earlier automatic step
    expect(s.api.bill(b1)!.status).toBe('paid');
    // a payment made in this app, set against the old bill b2: stays
    const mine = s.api.savePayment(s.payment({ amountPaise: 1000, links: [{ billId: b2, amountPaise: 1000 }] })).id;
    const balanceBefore = balance(s, s.ids.customer);
    let copies = 0;
    const r = restoreOldBillValuesOnce(s.db, s.ds, () => void copies++);
    expect(copies).toBe(1); // safety copy first
    expect(r).toMatchObject({ linksRemoved: 2, billsTouched: 2 });
    expect(s.api.bill(b1)).toMatchObject({ paidPaise: 0, duePaise: 10000, status: 'unpaid' });
    expect(s.api.bill(b2)).toMatchObject({ paidPaise: 5000, linkedPaise: 1000, duePaise: 14000, status: 'partial' });
    expect(s.api.payment(mine)!.links).toHaveLength(1);
    expect(balance(s, s.ids.customer)).toBe(balanceBefore);
    expect(s.api.oldPaymentsLinkedAt()).toBeNull();
    // once only: linking by hand later is not undone at the next start
    expect(restoreOldBillValuesOnce(s.db, s.ds, () => void copies++)).toBeNull();
    s.api.linkOldPayments();
    expect(restoreOldBillValuesOnce(s.db, s.ds)).toBeNull();
    expect(s.api.bill(b1)!.status).toBe('paid');
    expect(copies).toBe(1);
  });

  it('a database with nothing linked is only marked (no safety copy needed)', async () => {
    const { restoreOldBillValuesOnce } = await import('../src/db/flows/old-payments');
    let copies = 0;
    expect(restoreOldBillValuesOnce(s.db, s.ds, () => void copies++)).toMatchObject({ linksRemoved: 0 });
    expect(copies).toBe(0);
    expect(s.api.oldBillsRestoredAt()).toBeTruthy();
  });
});
