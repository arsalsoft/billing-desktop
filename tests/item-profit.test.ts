// Profit per product, the way the shop asked (task 015): the shop's own example worked by hand,
// purchase price changes that do not touch earlier profit, returns, and the price history table
// in sync (also with an app version that does not know it). Made-up data; fake Google only.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApi } from '../src/db/api';
import { DataService } from '../src/db/data-service';
import { openDatabase, type Db } from '../src/db/open';
import { MIGRATIONS } from '../src/db/core';
import { ensurePriceHistory, priceHistory } from '../src/db/price-history';
import { SYNCED_TABLES } from '../src/db/tables';
import { applyRemoteChanges } from '../src/main/sync/apply';
import { SyncEngine } from '../src/main/sync/engine';
import { GoogleApi, endpointsAt } from '../src/main/sync/google-api';
import { DriveLayout } from '../src/main/sync/layout';
import type { RemoteChange } from '../src/main/sync/rows';
import { SyncStore } from '../src/main/sync/sync-store';
import { TokenManager } from '../src/main/sync/tokens';
import type { ExportTable } from '../src/db/exports';
import type { ReportId, ReportParams } from '../src/shared/report-catalog';
import { FakeGoogle } from './fake-google';
import { makeShop, TODAY, type Shop } from './fixture';

const MAY = { from: '2026-05-01', to: '2026-05-31' };
const JUNE = { from: '2026-06-01', to: '2026-06-30' };
const report = (s: Shop, id: ReportId, p: ReportParams): ExportTable => s.api.report(id, p) as ExportTable;
const rowOf = (t: ExportTable, item: string) => t.rows.find((r) => r.item === item)!;

/** The shop's example: bought at Rs 60, about 100 sold in a month at 65, 70, 75, 80 and 100. */
function soapShop() {
  const s = makeShop();
  s.ds.today = () => '2026-05-01'; // the item is made on 1 May
  const soap = randomUUID();
  s.api.saveItem({
    id: soap, name: 'Soap', code: 'SP', categoryId: null, unitId: s.ids.pcs, salePricePaise: 7000,
    purchasePricePaise: 6000, openingStockMilli: 300_000, openingStockDate: '2026-05-01', minStockMilli: 0,
  });
  // the month's sales: 20 at 65, 30 at 70, 25 at 75, 20 at 80, 5 at 100 = 100 pieces
  const mix: [string, number, number][] = [
    ['2026-05-03', 20, 6500],
    ['2026-05-09', 30, 7000],
    ['2026-05-16', 25, 7500],
    ['2026-05-22', 20, 8000],
    ['2026-05-29', 5, 10000],
  ];
  for (const [date, qty, price] of mix) {
    s.api.saveSale(s.sale({ txnDate: date, dueDate: date, lines: [{ itemId: soap, quantityMilli: qty * 1000, unitId: s.ids.pcs, pricePaise: price }] }));
  }
  return { s, soap };
}

describe('item wise profit: the shop\'s example', () => {
  it('sold qty, average, lowest, highest, cost, sales and profit worked out by hand', () => {
    const { s } = soapShop();
    const t = report(s, 'itemProfit', MAY);
    const r = rowOf(t, 'Soap');
    // by hand: 20 x 65 = 1,300; 30 x 70 = 2,100; 25 x 75 = 1,875; 20 x 80 = 1,600; 5 x 100 = 500
    const sales = 1_300_00 + 2_100_00 + 1_875_00 + 1_600_00 + 500_00; // Rs 7,375.00
    expect(r.qty).toBe(100_000); // 100 pieces
    expect(r.sale).toBe(sales);
    expect(r.cost).toBe(6_000_00); // 100 x 60
    expect(r.profit).toBe(1_375_00); // 7,375 - 6,000
    expect(r.avg).toBe(73_75); // 7,375 / 100
    expect(r.low).toBe(65_00);
    expect(r.high).toBe(100_00);
    expect(r.unitCost).toBe(60_00);
    expect(r.unitProfit).toBe(13_75); // 1,375 / 100
    expect(r.pct).toBe(18.64); // 1,375 / 7,375
    expect(t.columns.map((c) => c.header)).toEqual([
      'Item', 'Unit', 'Sold qty', 'Average sale price', 'Lowest', 'Highest', 'Cost per unit', 'Sales', 'Cost', 'Profit', 'Profit per unit', 'Profit %',
    ]);
  });

  it('lowest and highest are per unit after the bill discount share', () => {
    const { s, soap } = soapShop();
    // one bill: 10 at 80 with Rs 50 off the bill -> Rs 75 each
    s.api.saveSale(s.sale({ txnDate: '2026-05-30', dueDate: '2026-05-30', discountMode: 'amount', discountPaise: 50_00, lines: [{ itemId: soap, quantityMilli: 10_000, unitId: s.ids.pcs, pricePaise: 8000 }] }));
    const r = rowOf(report(s, 'itemProfit', MAY), 'Soap');
    expect(r.low).toBe(65_00);
    expect(r.high).toBe(100_00);
    const d = report(s, 'itemProfitDetails', { ...MAY, itemId: soap });
    expect(d.rows.at(-1)).toMatchObject({ qty: 10_000, price: 75_00, unitCost: 60_00, sale: 750_00, cost: 600_00, profit: 150_00 });
  });

  it('totals equal Bill wise profit when there are no returns, and the notes show how', () => {
    const { s } = soapShop();
    s.api.saveSale(s.sale({ txnDate: '2026-05-10', dueDate: '2026-05-10' })); // an apple too
    const items = report(s, 'itemProfit', MAY);
    const bills = report(s, 'billProfit', MAY);
    expect(items.totals!.sale).toBe(bills.totals!.sale);
    expect(items.totals!.cost).toBe(bills.totals!.cost);
    expect(items.totals!.profit).toBe(bills.totals!.profit);
    expect(items.notes.join(' ')).toMatch(/returns 0\.00/);
  });

  it('search finds one item; sort by profit (default), qty or profit %', () => {
    const { s } = soapShop();
    s.api.saveSale(s.sale({ txnDate: '2026-05-10', dueDate: '2026-05-10', lines: [{ itemId: s.ids.apple, quantityMilli: 200_000, unitId: s.ids.pcs, pricePaise: 8100 }] }));
    s.api.saveSale(s.sale({ txnDate: '2026-05-11', dueDate: '2026-05-11', lines: [{ itemId: s.ids.pear, quantityMilli: 1_000, unitId: s.ids.pcs, pricePaise: 5000 }] }));
    const names = (p: Partial<ReportParams>) => report(s, 'itemProfit', { ...MAY, ...p }).rows.map((r) => r.item);
    expect(names({})).toEqual(['Soap', 'Apple', 'Pear']); // profit 1,375 / 200 / 25
    expect(names({ profitSort: 'qty' })).toEqual(['Apple', 'Soap', 'Pear']);
    expect(names({ profitSort: 'pct' })).toEqual(['Pear', 'Soap', 'Apple']); // 50% / 18.64% / 1.23%
    expect(names({ search: 'soa' })).toEqual(['Soap']);
    expect(report(s, 'itemProfit', { ...MAY, search: 'soa' }).filters).toEqual(['Items with "soa" in the name']);
  });
});

describe('purchase price changed later', () => {
  it('changed to 62 on 1 June: May profit stays; June sales cost 62', () => {
    const { s, soap } = soapShop();
    const may = rowOf(report(s, 'itemProfit', MAY), 'Soap');
    s.ds.today = () => '2026-06-01';
    const item = s.api.item(soap)!;
    s.api.saveItem({ id: soap, version: item.version, name: 'Soap', code: 'SP', categoryId: null, unitId: s.ids.pcs, salePricePaise: 7000, purchasePricePaise: 6200, openingStockMilli: 300_000, openingStockDate: '2026-05-01', minStockMilli: 0 });
    expect(priceHistory(s.db, soap)).toEqual([
      { effectiveFrom: '2026-06-01', purchasePricePaise: 6200 },
      { effectiveFrom: '2026-05-01', purchasePricePaise: 6000 },
    ]);
    expect(rowOf(report(s, 'itemProfit', MAY), 'Soap')).toEqual(may);
    expect(report(s, 'billProfit', MAY).totals!.cost).toBe(6_000_00);

    s.api.saveSale(s.sale({ txnDate: '2026-06-05', dueDate: '2026-06-05', lines: [{ itemId: soap, quantityMilli: 10_000, unitId: s.ids.pcs, pricePaise: 7000 }] }));
    const june = rowOf(report(s, 'itemProfit', JUNE), 'Soap');
    expect(june).toMatchObject({ qty: 10_000, sale: 700_00, cost: 620_00, unitCost: 62_00, profit: 80_00 });
  });

  it('two changes on one day keep one row for that day', () => {
    const { s, soap } = soapShop();
    s.ds.today = () => '2026-06-01';
    for (const price of [6200, 6300]) {
      const item = s.api.item(soap)!;
      s.api.saveItem({ id: soap, version: item.version, name: 'Soap', code: 'SP', categoryId: null, unitId: s.ids.pcs, salePricePaise: 7000, purchasePricePaise: price, openingStockMilli: 300_000, openingStockDate: '2026-05-01', minStockMilli: 0 });
    }
    expect(priceHistory(s.db, soap)).toEqual([
      { effectiveFrom: '2026-06-01', purchasePricePaise: 6300 },
      { effectiveFrom: '2026-05-01', purchasePricePaise: 6000 },
    ]);
  });

  it('a purchase bill price still comes first, as before', () => {
    const { s, soap } = soapShop();
    s.api.saveSale({ ...s.sale({ txnDate: '2026-05-20', dueDate: '2026-05-20', lines: [{ itemId: soap, quantityMilli: 50_000, unitId: s.ids.pcs, pricePaise: 5800 }] }), kind: 'purchase', partyId: s.ids.other });
    const r = rowOf(report(s, 'itemProfit', MAY), 'Soap');
    // sales before the 20th at 60, from the 20th at 58: 20+30+25 at 60, 20+5 at 58
    expect(r.cost).toBe(75 * 60_00 + 25 * 58_00);
  });

  it('start: an item from before the history gets one row from its first use; nothing the second time', () => {
    const { s, soap } = soapShop();
    s.db.prepare(`DELETE FROM item_price_history`).run(); // as on a computer updated from v0.2.4
    expect(ensurePriceHistory(s.db, s.ds, '2026-06-15')).toBe(3); // apple, pear, soap
    expect(priceHistory(s.db, soap)).toEqual([{ effectiveFrom: '2026-05-01', purchasePricePaise: 6000 }]);
    expect(ensurePriceHistory(s.db, s.ds, '2026-06-15')).toBe(0);
    // an item with no row yet whose price is changed: its old price is kept for the past
    s.db.prepare(`DELETE FROM item_price_history WHERE item_id = ?`).run(soap);
    s.ds.today = () => '2026-06-01';
    const item = s.api.item(soap)!;
    s.api.saveItem({ id: soap, version: item.version, name: 'Soap', code: 'SP', categoryId: null, unitId: s.ids.pcs, salePricePaise: 7000, purchasePricePaise: 6200, openingStockMilli: 300_000, openingStockDate: '2026-05-01', minStockMilli: 0 });
    expect(rowOf(report(s, 'itemProfit', MAY), 'Soap').cost).toBe(6_000_00);
  });
});

describe('sale returns', () => {
  it('a return of 2 at 70 lowers qty, sales (140), cost (2 x cost on the return date) and profit', () => {
    const { s, soap } = soapShop();
    const before = rowOf(report(s, 'itemProfit', MAY), 'Soap');
    s.api.saveSale({ ...s.sale({ txnDate: '2026-05-30', dueDate: '2026-05-30', lines: [{ itemId: soap, quantityMilli: 2_000, unitId: s.ids.pcs, pricePaise: 7000 }] }), kind: 'sale_return' });
    const t = report(s, 'itemProfit', MAY);
    const after = rowOf(t, 'Soap');
    expect(after.qty).toBe((before.qty as number) - 2_000);
    expect(after.sale).toBe((before.sale as number) - 140_00);
    expect(after.cost).toBe((before.cost as number) - 120_00);
    expect(after.profit).toBe((before.profit as number) - 20_00);
    // totals = Bill wise profit - returns
    const bills = report(s, 'billProfit', MAY).totals!;
    expect(t.totals!.sale).toBe((bills.sale as number) - 140_00);
    expect(t.totals!.cost).toBe((bills.cost as number) - 120_00);
    expect(t.notes.join(' ')).toContain('returns 140.00');
    // details: the return is a line of its own, taken off
    const d = report(s, 'itemProfitDetails', { ...MAY, itemId: soap });
    expect(d.rows.at(-1)).toMatchObject({ type: 'Sale return', qty: -2_000, price: 70_00, unitCost: 60_00, sale: -140_00, cost: -120_00, profit: -20_00 });
    expect(d.totals).toMatchObject({ qty: 98_000, sale: after.sale, cost: after.cost, profit: after.profit });
  });
});

describe('item profit details', () => {
  it('every sale of the item in the range, opening its bill; totals as on the item row', () => {
    const { s, soap } = soapShop();
    const d = report(s, 'itemProfitDetails', { ...MAY, itemId: soap });
    expect(d.rows.map((r) => [r.date, r.qty, r.price, r.profit])).toEqual([
      ['2026-05-03', 20_000, 65_00, 100_00],
      ['2026-05-09', 30_000, 70_00, 300_00],
      ['2026-05-16', 25_000, 75_00, 375_00],
      ['2026-05-22', 20_000, 80_00, 400_00],
      ['2026-05-29', 5_000, 100_00, 200_00],
    ]);
    expect(String(d.rows[0]._open)).toMatch(/^sale:/);
    expect(d.rows[0].party).toBe('Test Customer');
    const r = rowOf(report(s, 'itemProfit', MAY), 'Soap');
    expect(d.totals).toMatchObject({ qty: r.qty, sale: r.sale, cost: r.cost, profit: r.profit, pct: r.pct });
    expect(d.filters).toEqual(['Item: Soap']);
  });
});

// ---------------------------------------------------------------- sync

let fake: FakeGoogle;
beforeEach(async () => {
  fake = await new FakeGoogle().start();
});
afterEach(() => fake.stop());

function engineFor(db: Db, ds: DataService, kind: 'desktop' | 'phone') {
  const endpoints = endpointsAt(fake.base);
  const tokens = new TokenManager({ fetch: (u, i) => fetch(u, i), endpoints, client: { clientId: 'test-client', clientSecret: 'test-secret' }, refreshToken: fake.issueRefreshToken() });
  const api = new GoogleApi({ endpoints, tokens, sleep: async () => undefined, random: () => 0 });
  const store = new SyncStore(db);
  return { store, engine: new SyncEngine({ db, ds, api, store, layout: new DriveLayout(api, store, () => 'Made Up Store'), kind, deviceName: kind }) };
}

describe('price history in sync', () => {
  it('goes desktop -> phone and phone -> desktop; both work out the same profit', async () => {
    const { s, soap } = soapShop();
    const desk = engineFor(s.db, s.ds, 'desktop');
    await desk.engine.syncOnce();
    const pdb = openDatabase(':memory:');
    const pds = new DataService(pdb);
    const phone = engineFor(pdb, pds, 'phone');
    phone.store.setFileId('root', desk.store.fileId('root')!);
    phone.store.setFileId('sync_sheet', desk.store.fileId('sync_sheet')!);
    await phone.engine.syncOnce();
    const papi = createApi(pdb, pds, () => TODAY);
    expect(priceHistory(pdb, soap)).toEqual(priceHistory(s.db, soap));

    // the price is changed on the phone on 1 June; the desktop gets the dated row
    pds.today = () => '2026-06-01';
    const item = papi.item(soap)!;
    papi.saveItem({ id: soap, version: item.version, name: 'Soap', code: 'SP', categoryId: null, unitId: s.ids.pcs, salePricePaise: 7000, purchasePricePaise: 6200, openingStockMilli: 300_000, openingStockDate: '2026-05-01', minStockMilli: 0 });
    await phone.engine.syncOnce();
    await desk.engine.syncOnce();
    expect(priceHistory(s.db, soap)).toEqual(priceHistory(pdb, soap));
    expect(priceHistory(s.db, soap)[0]).toEqual({ effectiveFrom: '2026-06-01', purchasePricePaise: 6200 });
    expect(rowOf(report(s, 'itemProfit', MAY), 'Soap').cost).toBe(6_000_00);
    expect((papi.report('itemProfit', MAY) as ExportTable).rows.find((r) => r.item === 'Soap')!.cost).toBe(6_000_00);
  });

  it('an app version without the table (v0.2.4) skips its rows and keeps working', async () => {
    const { s, soap } = soapShop();
    const desk = engineFor(s.db, s.ds, 'desktop');
    await desk.engine.syncOnce();
    // the changes as they are in the Sync sheet
    const changes = (s.db.prepare(`SELECT table_name AS t, row_id AS id, operation AS op, payload FROM sync_outbox ORDER BY id`).all() as { t: string; id: string; op: string; payload: string }[]).map(
      (r, i): RemoteChange => {
        const payload = JSON.parse(r.payload) as Record<string, unknown>;
        return { changeId: String(i + 1), deviceId: s.ds.deviceId, table: r.t, rowId: r.id, op: r.op as RemoteChange['op'], version: payload.version as number, updatedAt: payload.updated_at as string, payload };
      },
    );
    expect(changes.some((c) => c.table === 'item_price_history')).toBe(true);
    // an older phone: its schema stops before the history table, and it knows only the older tables
    const old = openDatabase(':memory:', { migrations: MIGRATIONS.slice(0, 10) });
    const oldKnown = (t: string) => (SYNCED_TABLES as readonly string[]).filter((x) => x !== 'item_price_history').includes(t);
    const result = applyRemoteChanges(old, new DataService(old), changes, oldKnown);
    expect(result.unknownTables).toBe(changes.filter((c) => c.table === 'item_price_history').length);
    expect(result.applied).toBe(changes.length - result.unknownTables);
    expect((old.prepare(`SELECT name FROM items WHERE id = ?`).get(soap) as { name: string }).name).toBe('Soap');
  });
});

describe('price history edge cases', () => {
  it('an item made today with a back-dated sale, repriced today: the earlier sale keeps the old price', () => {
    const s = makeShop();
    s.ds.today = () => '2026-06-15';
    const id = randomUUID();
    const input = { id, name: 'Late Item', code: null, categoryId: null, unitId: s.ids.pcs, salePricePaise: 1000, purchasePricePaise: 600, openingStockMilli: 0, openingStockDate: '2026-06-15', minStockMilli: 0 };
    s.api.saveItem(input);
    s.api.saveSale(s.sale({ txnDate: '2026-06-10', dueDate: '2026-06-10', lines: [{ itemId: id, quantityMilli: 1000, unitId: s.ids.pcs, pricePaise: 1000 }] }));
    s.api.saveItem({ ...input, version: s.api.item(id)!.version, purchasePricePaise: 700 });
    expect(priceHistory(s.db, id)).toEqual([
      { effectiveFrom: '2026-06-15', purchasePricePaise: 700 },
      { effectiveFrom: '2026-06-10', purchasePricePaise: 600 },
    ]);
    expect(rowOf(report(s, 'itemProfit', { from: '2026-06-10', to: '2026-06-10' }), 'Late Item').cost).toBe(600);
  });
});
