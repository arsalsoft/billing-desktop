import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BillKind } from '../src/shared/bill-kinds';
import { balance, makeShop, stock, TODAY, type Shop } from './fixture';

let s: Shop;
beforeEach(() => (s = makeShop()));
afterEach(() => s.db.close());

const apples = (q: number, price = 10000) => [{ itemId: s.ids.apple, quantityMilli: q, unitId: s.ids.pcs, pricePaise: price }];
const bill = (kind: BillKind, over: Record<string, unknown> = {}) => s.api.saveSale(s.sale({ kind, lines: apples(2000), ...over }));
const cashIn = () => s.api.accounts().find((a) => a.kind === 'cash')!.amountPaise;

describe('estimate, sale order, delivery challan, purchase order', () => {
  it('own number series, no effect on stock, balance or money; Open', () => {
    const before = { stock: stock(s, s.ids.apple), balance: balance(s, s.ids.customer), cash: cashIn() };
    const e1 = bill('estimate', { receivedPaise: 5000 });
    const e2 = bill('estimate');
    const o1 = bill('sale_order');
    const c1 = bill('delivery_challan');
    const p1 = bill('purchase_order', { partyId: s.ids.other });
    expect([e1.refNumber, e2.refNumber, o1.refNumber, c1.refNumber, p1.refNumber]).toEqual(['1', '2', '1', '1', '1']);
    expect({ stock: stock(s, s.ids.apple), balance: balance(s, s.ids.customer), cash: cashIn() }).toEqual(before);
    const d = s.api.bill(e1.id)!;
    expect(d).toMatchObject({ txnType: 'estimate', docStatus: 'open', paidPaise: 0, totalPaise: 20000 });
    expect(s.api.listBills({ txnType: 'estimate' }).rows.map((r) => r.docStatus)).toEqual(['open', 'open']);
    // a sale's own numbers are not used up by documents
    expect(bill('sale').refNumber).toBe('1');
    expect(() => bill('purchase_order', { partyId: null })).toThrow(/supplier/);
  });

  it('convert to sale: the sale is a normal bill; the document is Converted; deleting the sale opens it again', () => {
    const est = bill('estimate');
    const sale = bill('sale', { sourceId: est.id, receivedPaise: 0 });
    expect(s.api.bill(est.id)).toMatchObject({ docStatus: 'converted', convertedToId: sale.id, convertedToRef: sale.refNumber });
    expect(s.api.bill(sale.id)).toMatchObject({ sourceId: est.id, sourceRef: est.refNumber });
    expect(balance(s, s.ids.customer)).toBe(20000);
    expect(stock(s, s.ids.apple)).toBe(8000);
    expect(() => bill('sale', { sourceId: est.id })).toThrow(/already converted/);
    s.api.deleteSale(sale.id);
    expect(s.api.bill(est.id)).toMatchObject({ docStatus: 'open', convertedToId: null });
    s.api.restoreSale(sale.id);
    expect(s.api.bill(est.id)).toMatchObject({ docStatus: 'converted', convertedToId: sale.id });
  });

  it('a purchase order converts to a purchase only; an estimate never to a purchase', () => {
    const po = bill('purchase_order', { partyId: s.ids.other });
    expect(() => bill('sale', { sourceId: po.id })).toThrow(/cannot become/);
    const pur = bill('purchase', { partyId: s.ids.other, refNumber: 'S-9', sourceId: po.id });
    expect(s.api.bill(po.id)!.docStatus).toBe('converted');
    expect(stock(s, s.ids.apple)).toBe(12000);
    expect(() => bill('purchase', { partyId: s.ids.other, sourceId: bill('estimate').id })).toThrow(/cannot become/);
    expect(s.api.bill(pur.id)!.sourceId).toBe(po.id);
  });
});

describe('sale return (credit note) and purchase return (debit note)', () => {
  it('a sale return puts stock back and lowers the balance; the original bill is optional', () => {
    const sale = bill('sale', { lines: apples(3000) });
    expect(balance(s, s.ids.customer)).toBe(30000);
    const ret = bill('sale_return', { lines: apples(1000), sourceId: sale.id });
    expect(ret.refNumber).toBe('1');
    expect(stock(s, s.ids.apple)).toBe(10000 - 3000 + 1000);
    expect(balance(s, s.ids.customer)).toBe(20000);
    expect(s.api.bill(ret.id)).toMatchObject({ sourceId: sale.id, sourceRef: sale.refNumber });
    // without an original bill, money paid back now: balance unchanged by the paid part
    bill('sale_return', { lines: apples(1000), receivedPaise: 10000 });
    expect(balance(s, s.ids.customer)).toBe(20000);
    expect(stock(s, s.ids.apple)).toBe(9000);
    // the original must be this party's sale
    const other = bill('sale', { partyId: s.ids.other });
    expect(() => bill('sale_return', { sourceId: other.id })).toThrow(/another party/);
    expect(() => bill('sale_return', { partyId: null, walkInName: 'W', receivedPaise: 0 })).toThrow(/paid back in full/);
  });

  it('a purchase return takes stock out and lowers what the shop owes; money back counts as money in', () => {
    bill('purchase', { partyId: s.ids.other, refNumber: 'S-1', lines: apples(5000, 8000) });
    expect(balance(s, s.ids.other)).toBe(-40000);
    const cash = cashIn();
    bill('purchase_return', { partyId: s.ids.other, lines: apples(1000, 8000), receivedPaise: 8000 });
    expect(stock(s, s.ids.apple)).toBe(14000);
    expect(balance(s, s.ids.other)).toBe(-40000); // all of it paid back in cash
    expect(cashIn()).toBe(cash + 8000);
    bill('purchase_return', { partyId: s.ids.other, lines: apples(1000, 8000) });
    expect(balance(s, s.ids.other)).toBe(-32000); // on account: the shop owes less
    const recs = s.api.records({ kinds: ['purchase_return', 'sale_return'] });
    expect(recs.rows).toHaveLength(2);
  });
});

describe('bank accounts, cash added / removed, transfers', () => {
  const account = (over = {}) => {
    const id = randomUUID();
    s.api.saveBankAccount({ id, name: 'Shop bank', bankName: 'Made Up Bank', last4: '1234', openingPaise: 100000, openingDate: '2026-06-01', ...over });
    return id;
  };

  it('a bank account keeps only the last 4 digits, has an opening balance, and payments can use it', () => {
    expect(() => account({ last4: '123456789' })).toThrow(/last 4 digits/);
    const bank = account();
    const a = s.api.accounts().find((x) => x.id === bank)!;
    expect(a).toMatchObject({ name: 'Shop bank', kind: 'bank', last4: '1234', amountPaise: 100000 });
    expect(() => account({ name: 'shop bank' })).toThrow(/already/);
    s.api.savePayment(s.payment({ amountPaise: 5000, paymentTypeId: bank }));
    expect(s.api.accounts().find((x) => x.id === bank)!.amountPaise).toBe(105000);
    expect(s.api.lookups().paymentTypes.map((p) => p.id)).toContain(bank);
  });

  it('cash added (opening cash) and removed (owner took cash) need a reason; Home and Records agree', () => {
    expect(() => s.api.saveMoneyMove({ id: randomUUID(), type: 'add', date: TODAY, amountPaise: 1000, toTypeId: s.ids.cash })).toThrow(/reason/);
    s.api.saveMoneyMove({ id: randomUUID(), type: 'add', date: TODAY, amountPaise: 500000, toTypeId: s.ids.cash, reason: 'Opening cash' });
    const take = randomUUID();
    s.api.saveMoneyMove({ id: take, type: 'reduce', date: TODAY, amountPaise: 20000, fromTypeId: s.ids.cash, reason: 'Owner took cash' });
    expect(cashIn()).toBe(480000);
    const home = s.api.home(null, null, null, null);
    expect(home.cashInHandPaise).toBe(480000);
    const recs = s.api.records({});
    expect(recs.totals.netPaise).toBe(home.money.reduce((a, m) => a + m.amountPaise, 0));
    expect(s.api.records({ kinds: ['money'] }).rows.map((r) => [r.party, r.note])).toEqual([
      ['Taken from Cash', 'Owner took cash'],
      ['Added to Cash', 'Opening cash'],
    ]);
    // stock adjustments alone (a query that had no column names before)
    expect(s.api.records({ kinds: ['stock'] }).rows.length).toBeGreaterThanOrEqual(0);
    s.api.deleteMoneyMove(take);
    expect(cashIn()).toBe(500000);
  });

  it('a transfer moves money between cash and bank; the total stays the same; bank statement and cash flow show it', () => {
    const bank = account({ openingPaise: 0 });
    s.api.saveMoneyMove({ id: randomUUID(), type: 'add', date: '2026-06-10', amountPaise: 300000, toTypeId: s.ids.cash, reason: 'Opening cash' });
    const total = () => s.api.accounts().reduce((a, x) => a + x.amountPaise, 0);
    const before = total();
    s.api.saveMoneyMove({ id: randomUUID(), type: 'transfer', date: '2026-06-12', amountPaise: 100000, fromTypeId: s.ids.cash, toTypeId: bank });
    expect(total()).toBe(before);
    expect(cashIn()).toBe(200000);
    expect(() => s.api.saveMoneyMove({ id: randomUUID(), type: 'transfer', date: TODAY, amountPaise: 1, fromTypeId: bank, toTypeId: bank })).toThrow(/different/);
    const st = s.api.report('bankStatement', { from: null, to: null, accountId: bank });
    expect(st.rows.map((r) => [r.entry, r.inn, r.balance])).toEqual([
      ['Opening balance', undefined, 0],
      ['Transfer from Cash', 100000, 100000],
    ]);
    expect(st.title).toBe('Statement: Shop bank (…1234)');
    const flow = s.api.report('cashFlow', { from: null, to: null });
    expect(flow.totals).toMatchObject({ otherIn: 300000, otherOut: 100000, closing: 200000 });
    // balance sheet: cash and bank each on their line
    const bs = s.api.report('balanceSheet', { from: null, to: null });
    expect(bs.rows.find((r) => r.label === 'Shop bank')?.amount).toBe(100000);
  });
});

describe('cheques', () => {
  const cheque = () => s.ds.insert('payment_types', { kind: 'cheque', name: 'Cheque' }).id;

  it('cheque payments are Open until deposited (into a bank: money moves there) or cleared; back to Open undoes it', () => {
    const chq = cheque();
    const bankId = randomUUID();
    s.api.saveBankAccount({ id: bankId, name: 'Shop bank', openingPaise: 0 });
    const got = s.api.savePayment(s.payment({ amountPaise: 25000, paymentTypeId: chq, reference: '000123' }));
    const gave = s.api.savePayment(s.payment({ kind: 'out', partyId: s.ids.other, amountPaise: 9000, paymentTypeId: chq, reference: '777' }));
    s.api.savePayment(s.payment({ amountPaise: 100 })); // cash: not a cheque
    expect(s.api.cheques('open').map((c) => [c.chequeNo, c.direction, c.amount])).toEqual([
      ['000123', 'in', 25000],
      ['777', 'out', 9000],
    ]);
    const byId = () => new Map(s.api.accounts().map((a) => [a.id, a.amountPaise]));
    expect(byId().get(chq)).toBe(25000 - 9000);

    s.api.setChequeStatus({ txnId: got.id, status: 'deposited', date: TODAY, depositToTypeId: bankId });
    expect(byId().get(bankId)).toBe(25000);
    expect(byId().get(chq)).toBe(-9000);
    expect(s.api.cheques('deposited')[0]).toMatchObject({ status: 'deposited', statusDate: TODAY, depositedTo: 'Shop bank' });
    expect(() => s.api.setChequeStatus({ txnId: gave.id, status: 'deposited', date: TODAY, depositToTypeId: bankId })).toThrow(/received/);
    s.api.setChequeStatus({ txnId: gave.id, status: 'cleared', date: TODAY });
    expect(s.api.cheques('open')).toEqual([]);
    // the deposit transfer cannot be deleted on its own
    const move = s.db.prepare(`SELECT id FROM money_moves WHERE source_txn_id = ?`).get(got.id) as { id: string };
    expect(() => s.api.deleteMoneyMove(move.id)).toThrow(/Open/);
    s.api.setChequeStatus({ txnId: got.id, status: 'open' });
    expect(byId().get(bankId)).toBe(0);
    expect(s.api.cheques('open').map((c) => c.chequeNo)).toEqual(['000123']);
    expect(() => s.api.setChequeStatus({ txnId: got.id, status: 'cleared', date: '2026-01-01' })).toThrow(/before/);
    expect(s.api.report('cheques', { from: null, to: null }).rows).toHaveLength(2);
  });
});

describe('all through the data service (synced)', () => {
  it('money moves and the new bill kinds write outbox rows', () => {
    const before = s.outboxCount();
    s.api.saveMoneyMove({ id: randomUUID(), type: 'add', date: TODAY, amountPaise: 100, toTypeId: s.ids.cash, reason: 'Opening cash' });
    bill('estimate');
    const tables = (s.db.prepare(`SELECT table_name FROM sync_outbox ORDER BY id DESC LIMIT ?`).all(s.outboxCount() - before) as { table_name: string }[]).map((r) => r.table_name);
    expect(tables).toContain('money_moves');
    expect(tables).toContain('transactions');
  });
});

describe('printing documents and returns', async () => {
  const { renderReceiptHtml } = await import('../src/shared/receipt/render');
  const { receiptFileName } = await import('../src/shared/receipt/types');
  const text = (h: string) => h.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  const print = (id: string) => {
    const doc = s.api.receiptDoc({ kind: 'sale', id })!;
    const settings = s.api.receiptSettings();
    return { t: text(renderReceiptHtml(doc, settings, { paper: 'a4', fonts: { regular: '', bold: '' } })), file: receiptFileName(doc, settings) };
  };
  it('an estimate prints its title and no money lines; a challan, orders likewise', () => {
    const e = print(bill('estimate', { receivedPaise: 0 }).id);
    expect(e.t).toContain('Estimate');
    expect(e.t).toContain('Total Rs 200.00');
    expect(e.t).not.toMatch(/Received|Balance of this|Previous balance/);
    expect(e.file).toBe('Estimate 1.pdf');
    expect(print(bill('delivery_challan').id).file).toBe('Delivery Challan 1.pdf');
    expect(print(bill('purchase_order', { partyId: s.ids.other }).id).t).toContain('Supplier');
  });
  it('a credit note (sale return) and a debit note (purchase return): paid / received back, balance the right way', () => {
    bill('sale', { lines: apples(3000) }); // customer owes 300
    const cn = print(bill('sale_return', { lines: apples(1000), receivedPaise: 0 }).id);
    expect(cn.file).toBe('Credit Note 1.pdf');
    expect(cn.t).toContain('Paid back');
    expect(cn.t).toContain('Balance of this note Rs 100.00');
    expect(cn.t).toContain('Previous balance Rs 300.00');
    expect(cn.t).toContain('Total balance now Rs 200.00');
    bill('purchase', { partyId: s.ids.other, refNumber: 'S-1', lines: apples(5000, 8000) }); // we owe 400
    const dn = print(bill('purchase_return', { partyId: s.ids.other, lines: apples(1000, 8000) }).id);
    expect(dn.file).toBe('Debit Note 1.pdf');
    expect(dn.t).toContain('Received back');
    expect(dn.t).toContain('Previous balance Rs 400.00 (we owe)');
    expect(dn.t).toContain('Total balance now Rs 320.00 (we owe)');
  });
});

describe('a return linked to its original bill lowers that bill (review of 010)', () => {
  it('credit note: the bill due and status go down by its credit; the party balance as before; delete / restore / edit follow', () => {
    const sale = bill('sale', { lines: apples(3000) }); // 300 due
    const ret = bill('sale_return', { lines: apples(1000), sourceId: sale.id }); // 100 credit
    expect(s.api.bill(sale.id)).toMatchObject({ duePaise: 20000, status: 'partial' });
    expect(balance(s, s.ids.customer)).toBe(20000);
    // paying back part of it in cash: only the rest is credit on the bill
    s.api.saveSale(s.sale({ kind: 'sale_return', id: ret.id, version: s.api.bill(ret.id)!.version, sourceId: sale.id, receivedPaise: 4000, lines: apples(1000) }));
    expect(s.api.bill(sale.id)!.duePaise).toBe(24000);
    expect(balance(s, s.ids.customer)).toBe(24000);
    // more credit than the bill has due: the bill goes to 0, the rest stays with the party
    const big = bill('sale_return', { lines: apples(5000), sourceId: sale.id });
    expect(s.api.bill(sale.id)).toMatchObject({ duePaise: 0, status: 'paid' });
    expect(balance(s, s.ids.customer)).toBe(24000 - 50000);
    s.api.deleteSale(big.id);
    expect(s.api.bill(sale.id)!.duePaise).toBe(24000);
    s.api.restoreSale(big.id);
    expect(s.api.bill(sale.id)!.duePaise).toBe(0);
    // a payment can no longer be set against the part the returns took
    expect(s.api.unpaidBills(s.ids.customer, 'in').find((b) => b.id === sale.id)).toBeUndefined();
  });
  it('debit note against a purchase lowers what the shop still owes on that bill; an unlinked return changes no bill', () => {
    const pur = bill('purchase', { partyId: s.ids.other, refNumber: 'S-1', lines: apples(5000, 8000) });
    bill('purchase_return', { partyId: s.ids.other, lines: apples(1000, 8000), sourceId: pur.id });
    expect(s.api.bill(pur.id)).toMatchObject({ duePaise: 32000, status: 'partial' });
    bill('purchase_return', { partyId: s.ids.other, lines: apples(1000, 8000) });
    expect(s.api.bill(pur.id)!.duePaise).toBe(32000);
    expect(balance(s, s.ids.other)).toBe(-24000);
  });
});
