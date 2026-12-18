// Optional check against a COPY of the imported shop database.
// Set SHOP_IMPORTED_DB to the imported database; it is copied to a temp folder first
// and the original is never opened for writing. Skipped when not set.
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/db/api';
import { openDatabase, type Db } from '../src/db/open';
import { tempDir } from './helpers';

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
