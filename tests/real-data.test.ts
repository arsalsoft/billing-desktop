// Optional check against a COPY of the imported shop database.
// Set SHOP_IMPORTED_DB to the imported database; it is copied to a temp folder first
// and the original is never opened for writing. Skipped when not set.
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/db/api';
import { openDatabase, type Db } from '../src/db/open';
import { tempDir } from './helpers';
import { DataService } from '../src/db/data-service';
import { SyncEngine } from '../src/main/sync/engine';
import { GoogleApi, endpointsAt } from '../src/main/sync/google-api';
import { DriveLayout } from '../src/main/sync/layout';
import { TokenManager } from '../src/main/sync/oauth';
import { SyncStore } from '../src/main/sync/sync-store';
import { FakeGoogle } from './fake-google';

const source = process.env.SHOP_IMPORTED_DB;
const run = source && existsSync(source) ? describe : describe.skip;

// Totals from report 001 (whole date range), in paise.
const REPORT_001 = {
  sales: { count: 3575, total: 2768408806, received: 838755340, unpaid: 1929653466 },
  paymentIn: { count: 349, total: 1867124773 },
  paymentOut: { count: 125, total: 789505000 },
  partyNet: 2366364068, // opening + sales unpaid - payments in + payments out - purchases unpaid
  stockQtyMilli: 5099450,
  parties: 405,
  items: 167,
};

run('real imported data (copy)', () => {
  let db: Db;
  let cleanup: () => void;
  let api: ReturnType<typeof createApi>;

  beforeAll(() => {
    const t = tempDir();
    cleanup = t.cleanup;
    const copy = join(t.dir, 'copy.db');
    copyFileSync(source!, copy);
    db = openDatabase(copy);
    api = createApi(db);
  });
  afterAll(() => {
    db?.close();
    cleanup?.();
  });

  it('report totals match report 001 for the full date range', () => {
    const range = api.dateRange();
    const sales = api.salesByDay(range.from!, range.to!);
    expect(sales.totals).toEqual({
      count: REPORT_001.sales.count,
      totalPaise: REPORT_001.sales.total,
      receivedPaise: REPORT_001.sales.received,
      unpaidPaise: REPORT_001.sales.unpaid,
    });
    const bills = api.listBills({ txnType: 'sale', limit: 1 });
    expect([bills.count, bills.totalPaise, bills.receivedPaise, bills.duePaise]).toEqual([
      REPORT_001.sales.count, REPORT_001.sales.total, REPORT_001.sales.received, REPORT_001.sales.unpaid,
    ]);
    expect(api.listBills({ txnType: 'payment_in', limit: 1 })).toMatchObject({ count: REPORT_001.paymentIn.count, totalPaise: REPORT_001.paymentIn.total });
    expect(api.listBills({ txnType: 'payment_out', limit: 1 })).toMatchObject({ count: REPORT_001.paymentOut.count, totalPaise: REPORT_001.paymentOut.total });
    expect(api.partyBalances().netPaise).toBe(REPORT_001.partyNet);
    const stock = api.stockSummary();
    expect(stock.rows).toHaveLength(REPORT_001.items);
    expect(stock.totalQtyMilli).toBe(REPORT_001.stockQtyMilli);
    expect(api.listParties()).toHaveLength(REPORT_001.parties);
  });

  it('setting old payments against old bills changes statuses but no balance; second run does nothing', () => {
    const balancesBefore = api.listParties().map((p) => [p.id, p.balancePaise]);
    const statusBefore = api.listBills({ txnType: 'sale', limit: 1 });
    const before = { paid: api.listBills({ txnType: 'sale', status: 'paid', limit: 1 }).count, partial: api.listBills({ txnType: 'sale', status: 'partial', limit: 1 }).count, unpaid: api.listBills({ txnType: 'sale', status: 'unpaid', limit: 1 }).count };
    const r = api.linkOldPayments();
    const after = { paid: api.listBills({ txnType: 'sale', status: 'paid', limit: 1 }).count, partial: api.listBills({ txnType: 'sale', status: 'partial', limit: 1 }).count, unpaid: api.listBills({ txnType: 'sale', status: 'unpaid', limit: 1 }).count };
    console.log(`[real data] old payments: ${r.linksAdded} links, Rs ${(r.amountLinkedPaise / 100).toFixed(2)}, ${r.billsChanged} bills changed status; before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
    expect(r.billsChanged).toBeGreaterThan(0);
    expect(api.listParties().map((p) => [p.id, p.balancePaise])).toEqual(balancesBefore);
    expect(api.partyBalances().netPaise).toBe(REPORT_001.partyNet);
    // bill totals do not change; only what counts as received / due moves
    const statusAfter = api.listBills({ txnType: 'sale', limit: 1 });
    expect(statusAfter.totalPaise).toBe(statusBefore.totalPaise);
    // linked money lands on sales or on opening balances (cleared first)
    const toOpening = (db.prepare(
      `SELECT COALESCE(SUM(pl.amount_paise), 0) AS s FROM payment_links pl JOIN transactions b ON b.id = pl.bill_id
       WHERE pl.deleted_at IS NULL AND b.txn_type = 'party_opening_balance'`,
    ).get() as { s: number }).s;
    console.log(`[real data] of which set against opening balances: Rs ${(toOpening / 100).toFixed(2)}`);
    expect(statusAfter.receivedPaise - statusBefore.receivedPaise + toOpening).toBe(r.amountLinkedPaise);
    expect(api.linkOldPayments()).toMatchObject({ linksAdded: 0, billsChanged: 0, amountLinkedPaise: r.amountLinkedPaise });
  });

  it('first upload to a (fake) Drive sends every outbox row exactly once', async () => {
    const fake = await new FakeGoogle().start();
    try {
      const ds = new DataService(db);
      const endpoints = endpointsAt(fake.base);
      const tokens = new TokenManager({ fetch: (u, i) => fetch(u, i), endpoints, client: { clientId: 'c', clientSecret: 's' }, refreshToken: fake.issueRefreshToken() });
      const api = new GoogleApi({ endpoints, tokens, sleep: async () => undefined });
      const store = new SyncStore(db);
      const engine = new SyncEngine({ db, ds, api, store, layout: new DriveLayout(api, store, () => 'Real Copy') });
      const total = (db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number }).n;
      const initial = (db.prepare('SELECT COUNT(*) AS n FROM sync_outbox WHERE is_initial_load = 1').get() as { n: number }).n;
      const t0 = performance.now();
      await engine.syncOnce();
      const ms = Math.round(performance.now() - t0);
      const rows = fake.tab(store.fileId('sync_sheet')!, 'changes').slice(1);
      const ids = rows.map((r) => `${r[1]}:${r[0]}`);
      const status = engine.status({ configured: true, connected: true, email: null });
      const daySheets = fake.findFiles(/^Real Copy \d{4}-\d{2}-\d{2}$/).length;
      console.log(`[real data] first upload: ${total} outbox rows (${initial} initial load) -> ${rows.length} sheet rows, ${daySheets} day sheets, ${fake.requests.length} requests, ${ms} ms`);
      expect(new Set(ids).size).toBe(total);
      expect(rows.length).toBeGreaterThanOrEqual(total); // more only if big rows were split
      expect(status).toMatchObject({ waiting: 0, daySheetsWaiting: 0, initialSent: initial, initialTotal: initial });
      await engine.syncOnce();
      expect(fake.tab(store.fileId('sync_sheet')!, 'changes').length - 1).toBe(rows.length); // a second round adds nothing
    } finally {
      await fake.stop();
    }
  }, 120_000);

  it('Records for all dates: totals equal report 001, the 2 old purchases show, and it is fast', async () => {
    const { listRecords } = await import('../src/db/queries/records');
    listRecords(db, {}); // warm up
    const t0 = performance.now();
    const r = listRecords(db, {});
    const ms = Math.round(performance.now() - t0);
    console.log(`[real data] Records all dates: ${r.rows.length} rows in ${ms} ms (query ${r.ms} ms)`);
    expect(r.totals.salesPaise).toBe(REPORT_001.sales.total);
    expect(r.totals.purchasesPaise).toBe(3600000); // Rs 36,000.00 in report 001 (type 2)
    expect(r.totals.moneyInPaise).toBe(REPORT_001.sales.received + REPORT_001.paymentIn.total);
    expect(r.totals.moneyOutPaise).toBe(REPORT_001.paymentOut.total); // the old purchases were not paid on the bill
    expect(r.totals.expensesPaise).toBe(0);
    expect(r.totals.netPaise).toBe(REPORT_001.sales.received + REPORT_001.paymentIn.total - REPORT_001.paymentOut.total);
    expect(r.rows.filter((x) => x.kind === 'sale')).toHaveLength(REPORT_001.sales.count);
    expect(r.rows.filter((x) => x.kind === 'purchase')).toHaveLength(2);
    expect(r.rows.filter((x) => x.kind === 'opening' && x.source === 'txn')).toHaveLength(142);
    expect(ms).toBeLessThan(300);
  });

  it('dashboard "to collect" equals the party balances report', () => {
    const d = api.dashboard();
    expect(d.toCollectPaise).toBe(api.partyBalances().toCollectPaise);
    expect(d.topToCollect).toHaveLength(10);
  });

  it('sale screen lookups are fast', () => {
    const t0 = performance.now();
    api.searchParties('a');
    api.searchItems('a');
    api.lookups();
    api.appSettings();
    api.dashboard();
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('the next sale number follows the highest imported one', () => {
    const party = api.listParties()[0];
    const item = api.listItems()[0];
    const r = api.saveSale({
      id: crypto.randomUUID(), partyId: party.id, walkInName: null, txnDate: '2026-12-18', txnTimeSeconds: 36000,
      dueDate: '2026-12-18', description: null, lines: [{ itemId: item.id, quantityMilli: 1000, unitId: item.unitId, pricePaise: 100 }],
      discountMode: 'amount', discountPctMilli: 0, discountPaise: 0, roundOff: false, receivedPaise: 0, paymentTypeId: null,
    });
    // highest imported sale number is 3613
    expect(r.refNumber).toBe('3614');
  });
});

// Task 008: what the shop's old Home and Sale list showed on 2026-12-18 (checked by hand), in paise.
const OLD_SCREEN = {
  saleThisMonth: 51229000, // Rs 5,12,290
  receive: 2384599068, // Rs 2,38,45,990.68
  pay: 18235000, // Rs 1,82,350
  stockValue: 647723245, // Rs 64,77,232.45
  cashInHand: 1916375113, // Rs 1,91,63,751.13
  lowStock: 57,
  decemberPaid: 20353200, // Rs 2,03,532.00
  decemberUnpaid: 30875800, // Rs 3,08,758.00
  bill3613Balance: 2520000, // Rs 25,200
};

run('real imported data (copy): Home and bill balances as the shop knows them', () => {
  let db: Db;
  let ds: DataService;
  let cleanup: () => void;
  let api: ReturnType<typeof createApi>;
  const DEC = ['2026-12-01', '2026-12-31'] as const;

  beforeAll(() => {
    const t = tempDir();
    cleanup = t.cleanup;
    const copy = join(t.dir, 'copy-008.db');
    copyFileSync(source!, copy);
    db = openDatabase(copy);
    ds = new DataService(db);
    api = createApi(db, ds, () => '2026-12-18');
  });
  afterAll(() => {
    db?.close();
    cleanup?.();
  });

  const december = () => api.listBills({ txnType: 'sale', from: DEC[0], to: DEC[1], limit: 1 });
  const bill3613 = () => {
    const id = (db.prepare(`SELECT id FROM transactions WHERE txn_type = 'sale' AND ref_number = '3613' AND deleted_at IS NULL`).get() as { id: string }).id;
    return api.bill(id)!;
  };
  const expectOldBillValues = () => {
    expect(december()).toMatchObject({ receivedPaise: OLD_SCREEN.decemberPaid, duePaise: OLD_SCREEN.decemberUnpaid, totalPaise: OLD_SCREEN.saleThisMonth });
    expect(bill3613()).toMatchObject({ duePaise: OLD_SCREEN.bill3613Balance, status: 'unpaid' });
  };

  it('Home: the five numbers of the old Home screen, exactly, and 57 low stock items; fast', () => {
    const t0 = performance.now();
    const h = api.home(DEC[0], DEC[1], '2026-11-01', '2026-11-30');
    const ms = performance.now() - t0;
    console.log(`[real data] Home in ${ms.toFixed(0)} ms; sales change vs November ${h.sales.changePct}%`);
    expect(h.sales.totalPaise).toBe(OLD_SCREEN.saleThisMonth);
    expect(h.receive.totalPaise).toBe(OLD_SCREEN.receive);
    expect(h.pay.totalPaise).toBe(OLD_SCREEN.pay);
    expect(h.stockValuePaise).toBe(OLD_SCREEN.stockValue);
    expect(h.cashInHandPaise).toBe(OLD_SCREEN.cashInHand);
    expect(h.lowStock.count).toBe(OLD_SCREEN.lowStock);
    expect(api.listItems(undefined, true)).toHaveLength(OLD_SCREEN.lowStock);
    expect(h.expenses.totalPaise).toBe(0);
    expect(h.purchases.count).toBe(0);
    // cash in hand = Records "Net" for all dates (everything here is cash)
    expect(api.records({ limit: 1 }).totals.netPaise).toBe(OLD_SCREEN.cashInHand);
    expect(h.money.map((m) => m.name)).toEqual(['Cash', 'Cheque']);
    expect(ms).toBeLessThan(300);
  });

  it('December: Paid 2,03,532 + Unpaid 3,08,758; bill 3613 balance 25,200 (start-up restore has nothing to undo)', async () => {
    const { restoreOldBillValuesOnce } = await import('../src/db/flows/old-payments');
    expectOldBillValues();
    let copies = 0;
    restoreOldBillValuesOnce(db, ds, () => void copies++);
    expect(copies).toBe(0);
    expectOldBillValues();
  });

  it('a database linked by the old rule (the live laptop) is put back once at start-up; party balances do not move', async () => {
    const { restoreOldBillValuesOnce } = await import('../src/db/flows/old-payments');
    db.prepare(`DELETE FROM settings WHERE key = 'data.old_bills_restored_at'`).run(); // as on the laptop: never restored
    const balances = api.listParties().map((p) => [p.id, p.balancePaise]);
    const linked = api.linkOldPayments(); // what v0.1.0 did at start-up
    expect(linked.billsChanged).toBeGreaterThan(0);
    expect(bill3613().duePaise).not.toBe(OLD_SCREEN.bill3613Balance);
    let copies = 0;
    const r = restoreOldBillValuesOnce(db, ds, () => void copies++)!;
    console.log(`[real data] restore: ${r.linksRemoved} links removed, ${r.billsChanged} bills changed status`);
    expect(copies).toBe(1);
    expect(r.linksRemoved).toBe(linked.linksAdded);
    expectOldBillValues();
    expect(api.listParties().map((p) => [p.id, p.balancePaise])).toEqual(balances);
    expect(api.home(DEC[0], DEC[1], null, null).receive.totalPaise).toBe(OLD_SCREEN.receive);
    expect(restoreOldBillValuesOnce(db, ds)).toBeNull();
  });
});

run('real imported data (copy): reports', () => {
  let db: Db;
  let cleanup: () => void;
  let api: ReturnType<typeof createApi>;
  beforeAll(() => {
    const t = tempDir();
    cleanup = t.cleanup;
    const copy = join(t.dir, 'copy-009.db');
    copyFileSync(source!, copy);
    db = openDatabase(copy);
    api = createApi(db, new DataService(db), () => '2026-12-19');
  });
  afterAll(() => {
    db?.close();
    cleanup?.();
  });
  const DEC = { from: '2026-12-01', to: '2026-12-31' };
  const line = (t: { rows: Record<string, unknown>[] }, key: string) => t.rows.find((r) => r._key === key)?.amount;

  it('P&L sale for December 5,12,290; stock value 64,77,232.45; all-time money in - out 1,91,63,751.13', () => {
    const pl = api.report('profitLoss', DEC);
    expect(line(pl, 'sales')).toBe(51229000);
    expect(line(pl, 'closingStock')).toBe(647723245);
    expect(line(api.report('balanceSheet', { from: null, to: null }), 'stock')).toBe(647723245);
    expect(api.report('stock', { from: null, to: null }).totals!.value).toBe(647723245);
    const flow = api.report('cashFlow', { from: null, to: null });
    expect(Number(flow.totals!.moneyIn) - Number(flow.totals!.moneyOut)).toBe(1916375113);
    expect(flow.totals!.closing).toBe(1916375113);
    expect(line(api.report('balanceSheet', { from: null, to: null }), 'cash')).toBe(1916375113);
    console.log(`[real data] P&L December: gross ${line(pl, 'grossProfit')}, net ${line(pl, 'netProfit')} (paise)`);
  });

  it('every report runs on all dates, fast; bill and item profit agree; balance sheet parties = Home', async () => {
    const { REPORTS } = await import('../src/shared/report-catalog');
    const anyParty = api.listParties('', 'balance')[0].id;
    const anyItem = api.listItems()[0].id;
    const times: string[] = [];
    for (const r of REPORTS) {
      const t0 = performance.now();
      const t = api.report(r.id, { from: null, to: null, partyId: anyParty, itemId: anyItem, accountId: api.accounts()[0].id, date: '2026-12-10' });
      const ms = performance.now() - t0;
      times.push(`${r.id} ${t.rows.length} rows ${ms.toFixed(0)} ms`);
      expect(ms, r.id).toBeLessThan(2000);
    }
    console.log(`[real data] reports, all dates: ${times.join('; ')}`);
    expect(api.report('itemProfit', DEC).totals!.sale).toBe(api.report('billProfit', DEC).totals!.sale);
    expect(api.report('billProfit', DEC).totals!.sale).toBe(51229000);
    const bs = api.report('balanceSheet', { from: null, to: null });
    const home = api.home(null, null, null, null);
    expect([line(bs, 'receivable'), line(bs, 'payable')]).toEqual([home.receive.totalPaise, home.pay.totalPaise]);
    expect(api.report('lowStock', { from: null, to: null }).rows).toHaveLength(57);
  });
});

run('real imported data (copy): documents, cash and bank (task 010)', () => {
  let db: Db;
  let cleanup: () => void;
  let api: ReturnType<typeof createApi>;
  beforeAll(() => {
    const t = tempDir();
    cleanup = t.cleanup;
    const copy = join(t.dir, 'copy-010.db');
    copyFileSync(source!, copy);
    db = openDatabase(copy); // runs migration 005 on the copy
    api = createApi(db, new DataService(db), () => '2026-12-19');
  });
  afterAll(() => {
    db?.close();
    cleanup?.();
  });

  it('after the update the money is the same: Cash statement closes at 1,91,63,751.13; nothing new is listed', () => {
    const cash = api.accounts().find((a) => a.kind === 'cash')!;
    expect(cash.amountPaise).toBe(1916375113);
    expect(api.report('bankStatement', { from: null, to: null, accountId: cash.id }).totals!.balance).toBe(1916375113);
    expect(api.accounts().map((a) => a.name)).toEqual(['Cash', 'Cheque']);
    expect(api.cheques('all')).toEqual([]);
    for (const k of ['estimate', 'sale_order', 'delivery_challan', 'purchase_order', 'sale_return', 'purchase_return'] as const) {
      expect(api.listBills({ txnType: k, limit: 1 }).count, k).toBe(0);
    }
    expect(api.records({ kinds: ['money', 'document'] }).rows).toEqual([]);
    expect(api.records({}).totals.netPaise).toBe(1916375113);
  });
});

run('real imported data (copy): task 011', () => {
  let db: Db;
  let cleanup: () => void;
  let api: ReturnType<typeof createApi>;
  let ds: DataService;
  let copyPath: string;
  beforeAll(() => {
    const t = tempDir();
    cleanup = t.cleanup;
    copyPath = join(t.dir, 'copy-011.db');
    copyFileSync(source!, copyPath);
    db = openDatabase(copyPath);
    ds = new DataService(db);
    api = createApi(db, ds, () => '2026-12-19');
  });
  afterAll(() => {
    db?.close();
    cleanup?.();
  });

  it('ageing total = You\u2019ll receive (2,38,45,990.68); overdue fits inside it; Home stays fast', () => {
    const t0 = performance.now();
    const t = api.report('ageing', { from: null, to: null });
    const ms = performance.now() - t0;
    expect(t.totals!.total).toBe(2384599068);
    const sumBuckets = ['b30', 'b60', 'b90', 'bOld'].reduce((a, k) => a + Number(t.totals![k]), 0);
    expect(sumBuckets).toBe(2384599068);
    const h0 = performance.now();
    const h = api.home('2026-12-01', '2026-12-31', '2026-11-01', '2026-11-30');
    const homeMs = performance.now() - h0;
    expect(h.receive.totalPaise).toBe(2384599068);
    expect(h.due.overdue.amountPaise + h.due.dueToday.amountPaise).toBeLessThanOrEqual(2384599068);
    expect(api.report('dueList', { from: null, to: null, dueFilter: 'both' }).totals!.amount).toBe(h.due.overdue.amountPaise + h.due.dueToday.amountPaise);
    console.log(`[real data] ageing ${t.rows.length} parties in ${ms.toFixed(0)} ms: 0-30 ${t.totals!.b30}, 31-60 ${t.totals!.b60}, 61-90 ${t.totals!.b90}, 90+ ${t.totals!.bOld}; overdue ${h.due.overdue.count} bills Rs ${h.due.overdue.amountPaise / 100} (${h.due.overdue.parties} parties); Home ${homeMs.toFixed(0)} ms`);
    expect(homeMs).toBeLessThan(300);
  });

  it('smart lists: December best sellers add up to 5,12,290; reorder list = the 57 low stock items; all fast', () => {
    const t0 = performance.now();
    const best = api.report('bestSellers', { from: '2026-12-01', to: '2026-12-31' });
    const slow = api.report('slowMovers', { from: null, to: null });
    const reorder = api.report('reorder', { from: null, to: null });
    const ms = performance.now() - t0;
    expect(best.totals!.amount).toBe(51229000);
    expect(reorder.rows).toHaveLength(57);
    console.log(`[real data] best seller in December: ${best.rows[0].item} (${best.rows[0].share}%); ${slow.rows.length} slow movers (60 days); reorder ${reorder.rows.length}; ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1000);
  });

  it('day closing and the audit log on the real data', () => {
    const d = api.daySummary('2026-12-10');
    expect(d.sales.totalPaise).toBe(api.listBills({ txnType: 'sale', from: '2026-12-10', to: '2026-12-10', limit: 1 }).totalPaise);
    expect(d.expectedPaise).toBe(d.cashInPaise - d.cashOutPaise);
    ds.actor = { id: null, name: 'Test' };
    api.closeDay({ date: '2026-12-10', countedPaise: d.expectedPaise });
    expect(api.auditLog({}).rows.filter((r) => r.table === 'day_closings')).toHaveLength(0); // a first count is new, not a change
    api.closeDay({ date: '2026-12-10', countedPaise: d.expectedPaise + 10000, note: 'counted again' });
    expect(api.auditLog({}).rows.filter((r) => r.table === 'day_closings' && r.userName === 'Test')).toHaveLength(1);
    console.log(`[real data] day 10/12/2026: ${d.sales.count} bills Rs ${d.sales.totalPaise / 100}, cash expected Rs ${d.expectedPaise / 100}`);
  });
});

run('real imported data (copy): profit per item (task 015)', () => {
  let db: Db;
  let ds: DataService;
  let cleanup: () => void;
  let api: ReturnType<typeof createApi>;
  beforeAll(() => {
    const t = tempDir();
    cleanup = t.cleanup;
    const copy = join(t.dir, 'copy-015.db');
    copyFileSync(source!, copy);
    db = openDatabase(copy);
    ds = new DataService(db);
    api = createApi(db, ds, () => '2026-12-19');
  });
  afterAll(() => {
    db?.close();
    cleanup?.();
  });
  const MONTHS = { 'this month': { from: '2026-12-01', to: '2026-12-31' }, 'last month': { from: '2026-11-01', to: '2026-11-30' } };

  it('the start-up price history changes no profit; item totals = Bill wise profit this month and last month', async () => {
    const { ensurePriceHistory } = await import('../src/db/price-history');
    const before = Object.values(MONTHS).map((m) => api.report('billProfit', m).totals);
    const added = ensurePriceHistory(db, ds, '2026-12-19');
    expect(added).toBe((db.prepare('SELECT COUNT(*) AS n FROM items').get() as { n: number }).n);
    expect(ensurePriceHistory(db, ds, '2026-12-19')).toBe(0);
    expect(Object.values(MONTHS).map((m) => api.report('billProfit', m).totals)).toEqual(before);
    for (const [name, m] of Object.entries(MONTHS)) {
      const items = api.report('itemProfit', m);
      const bills = api.report('billProfit', m);
      expect([items.totals!.sale, items.totals!.cost, items.totals!.profit], name).toEqual([bills.totals!.sale, bills.totals!.cost, bills.totals!.profit]);
      const top = items.rows.slice(0, 5).map((r, i) => `${i + 1}. ${r.item}: qty ${Number(r.qty) / 1000}, avg ${Number(r.avg) / 100}, low ${Number(r.low) / 100}, high ${Number(r.high) / 100}, sales ${Number(r.sale) / 100}, cost ${Number(r.cost) / 100}, profit ${Number(r.profit) / 100} (${r.pct}%)`);
      console.log(`[real data] ${name}: ${items.rows.length} items, sales ${Number(bills.totals!.sale) / 100}, cost ${Number(bills.totals!.cost) / 100}, profit ${Number(bills.totals!.profit) / 100}; top 5 by profit:\n  ${top.join('\n  ')}`);
    }
  });

  it('changing an item purchase price today leaves last month\'s profit as it was', () => {
    const last = MONTHS['last month'];
    const before = api.report('itemProfit', last).totals;
    const top = api.report('itemProfit', last).rows[0];
    const id = String(top._open).split(':')[1];
    const item = api.item(id)!;
    ds.today = () => '2026-12-19';
    api.saveItem({
      id, version: item.version, name: item.name, code: item.code, categoryId: item.categoryId, unitId: item.unitId, salePricePaise: item.salePricePaise,
      purchasePricePaise: item.purchasePricePaise + 1000, openingStockMilli: item.openingStockMilli ?? 0, openingStockDate: item.openingStockDate ?? '2026-12-19', minStockMilli: item.minStockMilli,
    });
    expect(api.report('itemProfit', last).totals).toEqual(before);
  });
});

run('real imported data (copy): Profit and loss at the purchase price of that day (task 015a)', () => {
  let db: Db;
  let ds: DataService;
  let cleanup: () => void;
  let api: ReturnType<typeof createApi>;
  beforeAll(() => {
    const t = tempDir();
    cleanup = t.cleanup;
    const copy = join(t.dir, 'copy-015a.db');
    copyFileSync(source!, copy);
    db = openDatabase(copy);
    ds = new DataService(db);
    api = createApi(db, ds, () => '2026-12-19');
  });
  afterAll(() => {
    db?.close();
    cleanup?.();
  });
  const MONTHS = { November: { from: '2026-11-01', to: '2026-11-30' }, December: { from: '2026-12-01', to: '2026-12-31' } };
  const pl = (m: { from: string; to: string }) => api.report('profitLoss', m).rows.map((r) => [r.label, r.amount] as [string, number]);
  const show = (rows: [string, number][]) => rows.filter(([l]) => /stock|profit|^Sale|^Purchase/.test(String(l))).map(([l, a]) => `${l} ${a / 100}`).join('; ');

  it('unchanged by the start-up price history; a price changed today leaves November (and December up to yesterday) as it was', async () => {
    const { ensurePriceHistory } = await import('../src/db/price-history');
    const { stockAt } = await import('../src/db/reports/business');
    const before = Object.fromEntries(Object.entries(MONTHS).map(([n, m]) => [n, pl(m)]));
    for (const [n, rows] of Object.entries(before)) console.log(`[real data] Profit and loss ${n} before: ${show(rows)}`);
    ensurePriceHistory(db, ds, '2026-12-19');
    for (const [n, m] of Object.entries(MONTHS)) expect(pl(m), n).toEqual(before[n]);
    expect(api.report('profitLoss', MONTHS.December).rows.find((r) => r._key === 'closingStock')!.amount).toBe(api.stockSummary().totalValuePaise);
    const upToYesterday = pl({ from: '2026-12-01', to: '2026-12-18' });

    const top = api.report('itemProfit', MONTHS.November).rows[0];
    const id = String(top._open).split(':')[1];
    const item = api.item(id)!;
    ds.today = () => '2026-12-19';
    api.saveItem({
      id, version: item.version, name: item.name, code: item.code, categoryId: item.categoryId, unitId: item.unitId, salePricePaise: item.salePricePaise,
      purchasePricePaise: item.purchasePricePaise + 1000, openingStockMilli: item.openingStockMilli ?? 0, openingStockDate: item.openingStockDate ?? '2026-12-19', minStockMilli: item.minStockMilli,
    });
    const after = Object.fromEntries(Object.entries(MONTHS).map(([n, m]) => [n, pl(m)]));
    for (const [n, rows] of Object.entries(after)) console.log(`[real data] Profit and loss ${n} after ${top.item} +Rs 10 today: ${show(rows)}`);
    expect(after.November).toEqual(before.November);
    expect(pl({ from: '2026-12-01', to: '2026-12-18' })).toEqual(upToYesterday);
    // December ends after today: its closing stock is today's stock at today's price (= Stock summary)
    const moved = Math.round(((stockAt(db, '2026-12-31').get(id) ?? 0) * 1000) / 1000);
    const dec = new Map(after.December);
    const decBefore = new Map(before.December);
    expect(dec.get('Opening stock (-)')).toBe(decBefore.get('Opening stock (-)'));
    expect(dec.get('Closing stock (+)')! - decBefore.get('Closing stock (+)')!).toBe(moved);
    expect(dec.get('Closing stock (+)')).toBe(api.stockSummary().totalValuePaise);
  });
});
