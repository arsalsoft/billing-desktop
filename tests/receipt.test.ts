import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderReceiptHtml } from '../src/shared/receipt/render';
import type { PaymentReceipt, ReceiptSettings, SaleReceipt, StatementReceipt } from '../src/shared/receipt/types';
import { DEFAULT_RECEIPT_SETTINGS, receiptFileName, withReceiptDefaults } from '../src/shared/receipt/types';
import { TODAY, balance, makeShop, type Shop } from './fixture';

const FONTS = { regular: 'font-regular.woff2', bold: 'font-bold.woff2' };
const LOGO = 'data:image/png;base64,iVBORw0KGgo=';

// ------------------------------------------------------------ made-up docs

const shop = { name: 'Sample Traders', phone: '0300-0000000', address: 'Shop 1, Main Bazaar', logoDataUrl: LOGO };

const saleDoc = (over: Partial<SaleReceipt> = {}): SaleReceipt => ({
  kind: 'sale',
  billType: 'sale',
  shop,
  number: '3614',
  date: '2026-12-18',
  timeSeconds: 45000,
  customer: { name: 'Test Customer', phone: '0311-1111111' },
  showBalances: true,
  lines: [
    { name: 'Sample Rice 5 kg', quantityMilli: 2000, unit: 'Bag', pricePaise: 150000, amountPaise: 300000 },
    { name: 'چاول باسمتی', quantityMilli: 1500, unit: 'Kg', pricePaise: 33333, amountPaise: 50000 },
  ],
  subtotalPaise: 350000,
  discountPctMilli: 6666,
  discountPaise: 23331,
  roundOffPaise: 31,
  totalPaise: 327000,
  receivedPaise: 100000,
  paymentType: 'Cash',
  billBalancePaise: 227000,
  previousBalancePaise: 1500000,
  totalBalancePaise: 1727000,
  note: 'Deliver on Monday',
  cancelled: false,
  ...over,
});

const paymentDoc = (over: Partial<PaymentReceipt> = {}): PaymentReceipt => ({
  kind: 'payment',
  direction: 'in',
  shop,
  number: '358',
  date: '2026-12-18',
  timeSeconds: 46000,
  party: { name: 'نمونہ گاہک', phone: null },
  amountPaise: 50000,
  paymentType: 'Cash',
  bills: [{ number: '281', date: '2026-05-23', amountPaise: 50000 }],
  previousBalancePaise: 120000,
  balanceAfterPaise: 70000,
  note: null,
  cancelled: false,
  ...over,
});

const statementDoc = (): StatementReceipt => ({
  kind: 'statement',
  shop,
  party: { name: 'Test Customer', phone: null },
  from: '2026-12-01',
  to: '2026-12-31',
  openingPaise: 100000,
  rows: [
    {
      date: '2026-12-02', txnType: 'sale', label: 'Sale invoice', number: '10', note: null, amountPaise: 50000, paidPaise: 0, effectPaise: 50000, runningPaise: 150000,
      items: [
        { name: 'Test Soap', quantityMilli: 10000, unitShort: 'Pcs', pricePaise: 4000, totalPaise: 40000 },
        { name: 'Test Rice', quantityMilli: 2500, unitShort: 'Kg', pricePaise: 6000, totalPaise: 15000 },
      ],
    },
    { date: '2026-12-03', txnType: 'payment_in', label: 'Payment receipt', number: '5', note: 'part', amountPaise: 20000, paidPaise: null, effectPaise: -20000, runningPaise: 130000, items: [] },
  ],
  closingPaise: 130000,
  totals: {
    sales: { count: 1, totalPaise: 50000 }, saleReturns: { count: 0, totalPaise: 0 }, purchases: { count: 0, totalPaise: 0 }, purchaseReturns: { count: 0, totalPaise: 0 },
    receivedPaise: 20000, paidPaise: 0,
  },
  items: [
    { side: 'sold', itemId: 'i1', name: 'Test Soap', unitShort: 'Pcs', quantityMilli: 10000, totalPaise: 40000, bills: 1, lastDate: '2026-12-02' },
    { side: 'sold', itemId: 'i2', name: 'Test Rice', unitShort: 'Kg', quantityMilli: 2500, totalPaise: 15000, bills: 1, lastDate: '2026-12-02' },
  ],
  cancelled: false,
});

const S = DEFAULT_RECEIPT_SETTINGS;
const html = (doc: Parameters<typeof renderReceiptHtml>[0], s: ReceiptSettings = S, paper: Parameters<typeof renderReceiptHtml>[2]['paper'] = 'thermal80') =>
  renderReceiptHtml(doc, s, { paper, fonts: FONTS });
const text = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const hide = (k: keyof ReceiptSettings['show']): ReceiptSettings => ({ ...S, show: { ...S.show, [k]: false } });

// ------------------------------------------------------------- renderer

describe('receipt HTML', () => {
  it('shows the default sale blocks with Rs grouping', () => {
    const t = text(html(saleDoc()));
    for (const part of [
      'Sample Traders', '0300-0000000', 'Shop 1, Main Bazaar', 'Invoice', 'No. 3614', '18/12/2026 12:30', 'Customer: Test Customer (0311-1111111)',
      '2.00 Bag x 1,500.00', '3,000.00', 'Subtotal 3,500.00', 'Discount (6.666%) -233.31', 'Round off +0.31', 'Total Rs 3,270.00',
      'Received (Cash) 1,000.00', 'Balance of this bill Rs 2,270.00', 'Previous balance Rs 15,000.00', 'Total balance now Rs 17,270.00',
      'You save Rs 233.31', 'Description: Deliver on Monday', 'Thanks for doing business with us!',
    ]) {
      expect(t, part).toContain(part);
    }
    // the shop's logo is off unless the shop switches it on
    expect(html(saleDoc())).not.toContain('<img');
    expect(html(saleDoc(), { ...S, show: { ...S.show, shopLogo: true } })).toContain(`<img src="${LOGO}"`);
  });

  it('never shows the software maker', () => {
    for (const paper of ['thermal80', 'thermal58', 'a4', 'a5'] as const) {
      for (const doc of [saleDoc(), paymentDoc(), statementDoc()]) {
        expect(html(doc, S, paper)).not.toMatch(/arsal|soft|billnest/i);
      }
    }
  });

  it('hides each block when switched off', () => {
    expect(text(html(saleDoc(), hide('phone')))).not.toContain('0300-0000000');
    expect(text(html(saleDoc(), hide('address')))).not.toContain('Main Bazaar');
    expect(text(html(saleDoc(), hide('previousBalance')))).not.toContain('Previous balance');
    expect(text(html(saleDoc(), hide('youSave')))).not.toContain('You save');
    expect(text(html(saleDoc(), hide('note')))).not.toContain('Deliver on Monday');
    expect(text(html(saleDoc(), hide('terms')))).not.toContain('Thanks for doing');
    expect(text(html(saleDoc(), hide('unit')))).not.toContain(' Bag ');
    expect(text(html(saleDoc(), hide('unit'), 'a4'))).not.toMatch(/Qty Unit/);
  });

  it("a party's record lists what was on every bill, the discount on it, and what was bought in all", () => {
    for (const paper of ['thermal80', 'a4'] as const) {
      const t = text(html(statementDoc(), S, paper));
      for (const part of ['Test Soap', '10 Pcs', 'Test Rice', '2.50 Kg', 'Discount -50.00', 'Items bought', 'Bills (1) Rs 500.00', 'Received Rs 200.00', 'Closing balance Rs 1,300.00']) {
        expect(t, `${paper}: ${part}`).toContain(part);
      }
    }
  });

  it('signature only on A4; titles, header line and footer can be changed', () => {
    expect(text(html(saleDoc(), S, 'a4'))).toContain('Authorized Signatory');
    for (const p of ['a5', 'thermal80', 'thermal58'] as const) expect(text(html(saleDoc(), S, p))).not.toContain('Authorized Signatory');
    expect(text(html(saleDoc(), hide('signature'), 'a4'))).not.toContain('Authorized Signatory');
    const custom = { ...S, titles: { ...S.titles, sale: 'Cash Memo' }, headerLine: 'Seeds and sprays', footer: 'Open 9 to 9' };
    const t = text(html(saleDoc(), custom));
    expect(t).toContain('Cash Memo');
    expect(t).toContain('Seeds and sprays');
    expect(t).toContain('Open 9 to 9');
  });

  it('walk-in and counter bills have no balance block; no discount means no "you save"', () => {
    const t = text(html(saleDoc({ showBalances: false, previousBalancePaise: null, totalBalancePaise: null, discountPaise: 0, discountPctMilli: 0 })));
    expect(t).not.toContain('Previous balance');
    expect(t).not.toContain('You save');
    expect(t).not.toContain('Discount');
  });

  it('a deleted bill prints CANCELLED', () => {
    expect(text(html(saleDoc({ cancelled: true })))).toContain('CANCELLED');
    expect(html(saleDoc({ cancelled: true }), S, 'a4')).toContain('class="wm">CANCELLED');
    expect(text(html(paymentDoc({ cancelled: true })))).toContain('CANCELLED');
  });

  it('Urdu names keep their own direction; HTML in names is escaped', () => {
    const h = html(saleDoc());
    expect(h).toContain('<span class="tx" dir="auto">چاول باسمتی</span>');
    expect(h).toContain("font-family: 'ReceiptUrdu'");
    expect(h).toContain('unicode-range: U+0600-06FF');
    const bad = html(saleDoc({ customer: { name: '<script>x</script>', phone: null } }));
    expect(bad).not.toContain('<script>x');
    expect(bad).toContain('&lt;script&gt;x&lt;/script&gt;');
  });

  it('page receipts carry title, number and page numbers; titles cannot break out of the CSS', () => {
    expect(html(saleDoc(), S, 'a4')).toContain('@bottom-right { content: "Invoice 3614 · " "Page " counter(page) " of " counter(pages)');
    expect(html(saleDoc(), S, 'thermal80')).not.toContain('@bottom-right');
    const evil = { ...S, titles: { ...S.titles, sale: '</style><script>x()</script>' } };
    const h = html(saleDoc(), evil, 'a4');
    expect(h.match(/<\/style>/g)).toHaveLength(1);
    expect(h).not.toContain('<script>');
  });

  it('thermal pages have the exact width; A4 repeats the lines header', () => {
    expect(html(saleDoc(), S, 'thermal80')).toContain('width: 80mm');
    expect(html(saleDoc(), S, 'thermal58')).toContain('width: 58mm');
    const a4 = html(saleDoc(), S, 'a4');
    expect(a4).toContain('size: A4');
    expect(a4).toContain('.lines thead { display: table-header-group; }');
    expect(html(saleDoc(), S, 'a5')).toContain('size: A5');
  });

  it('payment receipt and slip; statement', () => {
    const pin = text(html(paymentDoc()));
    expect(pin).toContain('Payment Receipt');
    expect(pin).toContain('Received from:');
    expect(pin).toContain('Amount Rs 500.00');
    expect(pin).toContain('Against bills: 281 (500.00)');
    expect(pin).toContain('Previous balance Rs 1,200.00');
    expect(pin).toContain('Balance now Rs 700.00');
    const pout = text(html(paymentDoc({ direction: 'out', previousBalancePaise: -5000, balanceAfterPaise: 45000 })));
    expect(pout).toContain('Payment Out');
    expect(pout).toContain('Paid to:');
    expect(pout).toContain('Previous balance Rs 50.00 (advance)');
    const st = text(html(statementDoc(), S, 'a4'));
    expect(st).toContain('Statement');
    expect(st).toContain('01/12/2026 to 31/12/2026');
    expect(st).toContain('Closing balance Rs 1,300.00');
  });

  it('purchase bills: own title, "Supplier", "Paid", balances as what we owe, no "you save", no maker name', () => {
    const doc = saleDoc({ billType: 'purchase', previousBalancePaise: -500_000, billBalancePaise: 227_000, totalBalancePaise: -727_000 });
    for (const paper of ['thermal80', 'a4'] as const) {
      const t = text(html(doc, S, paper));
      expect(t).toContain('Purchase');
      expect(t).not.toContain('Invoice');
      expect(t).toMatch(/Supplier:/);
      expect(t).toContain('Paid (Cash) 1,000.00');
      expect(t).toContain('Previous balance Rs 5,000.00 (we owe)');
      expect(t).toContain('Total balance now Rs 7,270.00 (we owe)');
      expect(t).not.toContain('You save');
      expect(html(doc, S, paper)).not.toMatch(/arsal|soft|billnest/i);
    }
    expect(text(html(doc, { ...S, titles: { ...S.titles, purchase: 'Supplier Bill' } }))).toContain('Supplier Bill');
    expect(receiptFileName(doc, S)).toBe('Purchase 3614.pdf');
  });

  it('file names', () => {
    expect(receiptFileName(saleDoc(), S)).toBe('Invoice 3614.pdf');
    expect(receiptFileName(paymentDoc(), S)).toBe('Payment Receipt 358.pdf');
    expect(receiptFileName(statementDoc(), S)).toBe('Statement Test Customer 2026-12-01 to 2026-12-31.pdf');
  });
});

describe('receipt HTML snapshots', () => {
  it('sale, thermal 80 mm', () => expect(html(saleDoc(), S, 'thermal80')).toMatchSnapshot());
  it('sale, thermal 58 mm', () => expect(html(saleDoc(), S, 'thermal58')).toMatchSnapshot());
  it('sale, A4', () => expect(html(saleDoc(), S, 'a4')).toMatchSnapshot());
  it('payment, thermal 80 mm', () => expect(html(paymentDoc(), S, 'thermal80')).toMatchSnapshot());
  it('statement, A4', () => expect(html(statementDoc(), S, 'a4')).toMatchSnapshot());
});

// ------------------------------------------------------- settings storage

describe('receipt settings', () => {
  it('fills defaults and rejects bad values', () => {
    expect(withReceiptDefaults(null)).toEqual(S);
    const w = withReceiptDefaults({ paper: 'weird' as never, copies: 50, show: { phone: false } as never });
    expect(w.paper).toBe('thermal80');
    expect(w.copies).toBe(1);
    expect(w.show).toEqual({ ...S.show, phone: false });
  });
});

// ------------------------------------------------------------ data builder

let s: Shop;
beforeEach(() => {
  s = makeShop();
});
afterEach(() => s.db.close());

describe('receipt data from the database', () => {
  it('sale for a saved party: numbers as saved, previous balance as of the bill', () => {
    s.api.saveSale(s.sale({ txnDate: '2026-06-01', dueDate: '2026-06-01' })); // earlier bill: 100.00
    const lines = [{ itemId: s.ids.pear, quantityMilli: 10_000, unitId: s.ids.pcs, pricePaise: 3333 }];
    const r = s.api.saveSale(s.sale({ lines, discountMode: 'percent', discountPctMilli: 6666, roundOff: true, receivedPaise: 10000, description: 'note here' }));
    s.api.saveSale(s.sale({ txnDate: '2026-06-20', dueDate: '2026-06-20' })); // later bill: not in "previous"
    const doc = s.api.receiptDoc({ kind: 'sale', id: r.id }) as SaleReceipt;
    expect(doc).toMatchObject({
      kind: 'sale', number: r.refNumber, date: TODAY, customer: { name: 'Test Customer', phone: '0000-1111111' }, showBalances: true,
      subtotalPaise: 33330, discountPaise: 2222, discountPctMilli: 6666, roundOffPaise: -8, totalPaise: 31100,
      receivedPaise: 10000, paymentType: 'Cash', billBalancePaise: 21100, previousBalancePaise: 10000, totalBalancePaise: 31100,
      note: 'note here', cancelled: false, shop: { name: 'Made Up Store' },
    });
    expect(doc.lines).toEqual([{ name: 'Pear', quantityMilli: 10000, unit: 'Pcs', pricePaise: 3333, amountPaise: 33330 }]);
  });

  it('a reprint keeps "Previous balance" as of that bill, whatever came later', () => {
    const first = s.api.saveSale(s.sale({ txnDate: '2026-06-01', dueDate: '2026-06-01' })); // 100.00
    const bill = s.api.saveSale(s.sale({ txnDate: '2026-06-05', dueDate: '2026-06-05', receivedPaise: 2000 })); // 80.00 left
    const atSave = s.api.receiptDoc({ kind: 'sale', id: bill.id }) as SaleReceipt;
    expect(atSave).toMatchObject({ previousBalancePaise: 10000, billBalancePaise: 8000, totalBalancePaise: 18000 });
    // later: a payment, another bill, and an edit of an earlier bill's date-neutral note
    s.api.savePayment(s.payment({ amountPaise: 15000, txnDate: '2026-06-10' }));
    s.api.saveSale(s.sale({ txnDate: '2026-06-12', dueDate: '2026-06-12' }));
    const v = s.api.bill(first.id)!.version;
    s.api.saveSale({ ...s.sale({ txnDate: '2026-06-01', dueDate: '2026-06-01' }), id: first.id, version: v, description: 'later note' });
    expect(s.api.receiptDoc({ kind: 'sale', id: bill.id })).toMatchObject({ previousBalancePaise: 10000, totalBalancePaise: 18000 });
    expect(balance(s, s.ids.customer)).toBe(10000 + 8000 - 15000 + 10000); // today's balance differs
  });

  it('a purchase bill builds a receipt with the supplier and what we owe', () => {
    const p = s.api.saveSale(s.sale({ kind: 'purchase', partyId: s.ids.other, refNumber: 'SUP-9', receivedPaise: 2000 } as never));
    expect(s.api.receiptDoc({ kind: 'sale', id: p.id })).toMatchObject({
      kind: 'sale', billType: 'purchase', number: 'SUP-9', customer: { name: 'Second Party' }, showBalances: true,
      totalPaise: 10000, receivedPaise: 2000, billBalancePaise: 8000, previousBalancePaise: 0,
    });
  });

  it('counter sale and walk-in: typed name, no balances', () => {
    const cash = s.api.saveParty(s.party({ name: 'Cash Sale', phone: '0000' })).id;
    const counter = s.api.saveSale(s.sale({ partyId: cash, walkInName: 'Passing Buyer', receivedPaise: 10000 }));
    expect(s.api.receiptDoc({ kind: 'sale', id: counter.id })).toMatchObject({
      customer: { name: 'Passing Buyer', phone: null }, showBalances: false, previousBalancePaise: null, totalBalancePaise: null,
    });
    const plain = s.api.saveSale(s.sale({ partyId: cash, receivedPaise: 10000 }));
    expect(s.api.receiptDoc({ kind: 'sale', id: plain.id })).toMatchObject({ customer: { name: 'Cash Sale' }, showBalances: false });
    const walk = s.api.saveSale(s.sale({ partyId: null, walkInName: null, receivedPaise: 10000 }));
    expect(s.api.receiptDoc({ kind: 'sale', id: walk.id })).toMatchObject({ customer: { name: 'Walk-in', phone: null }, showBalances: false });
  });

  it('deleted bill is cancelled but keeps its lines; reprint uses the shop as it is now', () => {
    const r = s.api.saveSale(s.sale());
    s.api.deleteSale(r.id);
    s.api.saveBusinessProfile({ name: 'Renamed Store', phone: '42', address: null });
    const doc = s.api.receiptDoc({ kind: 'sale', id: r.id }) as SaleReceipt;
    expect(doc).toMatchObject({ cancelled: true, shop: { name: 'Renamed Store', phone: '42' }, totalPaise: 10000 });
    expect(doc.lines).toHaveLength(1);
  });

  it('50-line bill keeps every line in order', () => {
    const lines = Array.from({ length: 50 }, (_, i) => ({ itemId: i % 2 ? s.ids.apple : s.ids.pear, quantityMilli: 1000, unitId: s.ids.pcs, pricePaise: 100 + i }));
    const r = s.api.saveSale(s.sale({ lines }));
    const doc = s.api.receiptDoc({ kind: 'sale', id: r.id }) as SaleReceipt;
    expect(doc.lines).toHaveLength(50);
    expect(doc.lines.map((l) => l.pricePaise)).toEqual(lines.map((l) => l.pricePaise));
  });

  it('payment in with bills, balance before and after; payment out', () => {
    const bill = s.api.saveSale(s.sale({ txnDate: '2026-06-10', dueDate: '2026-06-10' }));
    const p = s.api.savePayment(s.payment({ amountPaise: 4000, links: [{ billId: bill.id, amountPaise: 4000 }] }));
    expect(s.api.receiptDoc({ kind: 'payment', id: p.id })).toMatchObject({
      kind: 'payment', direction: 'in', number: '1', amountPaise: 4000, paymentType: 'Cash',
      bills: [{ number: bill.refNumber, amountPaise: 4000 }], previousBalancePaise: 10000, balanceAfterPaise: 6000,
    });
    const out = s.api.savePayment(s.payment({ kind: 'out', amountPaise: 500 }));
    expect(s.api.receiptDoc({ kind: 'payment', id: out.id })).toMatchObject({ direction: 'out', balanceAfterPaise: 6500 });
    expect(s.api.receiptDoc({ kind: 'payment', id: bill.id })).toBeNull(); // a sale is not a payment
  });

  it('statement for a date range', () => {
    s.api.saveSale(s.sale({ txnDate: '2026-06-01', dueDate: '2026-06-01' }));
    s.api.saveSale(s.sale({ txnDate: '2026-06-10', dueDate: '2026-06-10' }));
    const doc = s.api.receiptDoc({ kind: 'statement', partyId: s.ids.customer, from: '2026-06-05', to: '2026-06-30' }) as StatementReceipt;
    expect(doc).toMatchObject({ openingPaise: 10000, closingPaise: 20000 });
    expect(doc.rows.map((r) => [r.label, r.effectPaise, r.runningPaise])).toEqual([['Sale invoice', 10000, 20000]]);
  });

  it('receipt settings are stored, cleaned and read back', () => {
    expect(s.api.receiptSettings()).toEqual(S);
    const saved = s.api.saveReceiptSettings({ ...S, paper: 'a4', copies: 2, printAfterSave: false, titles: { ...S.titles, sale: '' }, terms: 'x'.repeat(900) });
    expect(saved).toMatchObject({ paper: 'a4', copies: 2, printAfterSave: false, titles: { sale: 'Invoice' } });
    expect(saved.terms).toHaveLength(500);
    expect(s.api.receiptSettings()).toEqual(saved);
  });
});
