// Task 015a: rows an older app version skipped are read once the app knows their table, and
// Profit and loss / Balance sheet value stock at the purchase price of that day. Made-up data;
// fake Google only.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApi } from '../src/db/api';
import { DataService } from '../src/db/data-service';
import type { ExportTable } from '../src/db/exports';
import { openDatabase, type Db } from '../src/db/open';
import { priceHistory } from '../src/db/price-history';
import { SYNCED_TABLES, TABLES_BEFORE_PRICE_HISTORY } from '../src/db/tables';
import { SyncEngine } from '../src/main/sync/engine';
import { GoogleApi, endpointsAt } from '../src/main/sync/google-api';
import { DriveLayout } from '../src/main/sync/layout';
import { SyncStore } from '../src/main/sync/sync-store';
import { TokenManager } from '../src/main/sync/tokens';
import type { ReportId, ReportParams } from '../src/shared/report-catalog';
import { FakeGoogle } from './fake-google';
import { makeShop, type Shop } from './fixture';

const MAY = { from: '2026-05-01', to: '2026-05-31' };
const JUNE = { from: '2026-06-01', to: '2026-06-30' };
const report = (api: Shop['api'], id: ReportId, p: Partial<ReportParams>): ExportTable => api.report(id, p as ReportParams) as ExportTable;
const amount = (t: ExportTable, key: string) => t.rows.find((r) => r._key === key)!.amount as number;
const count = (db: Db, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** Soap bought at 60 (300 in stock from 1 May), 100 sold in May; the price goes to 62 on 1 June. */
function soapShop(change = true) {
  const s = makeShop();
  s.ds.today = () => '2026-05-01';
  const soap = randomUUID();
  const input = {
    id: soap, name: 'Soap', code: 'SP', categoryId: null, unitId: s.ids.pcs, salePricePaise: 7000,
    purchasePricePaise: 6000, openingStockMilli: 300_000, openingStockDate: '2026-05-01', minStockMilli: 0,
  };
  s.api.saveItem(input);
  for (const [date, qty, price] of [['2026-05-03', 20, 6500], ['2026-05-09', 30, 7000], ['2026-05-16', 25, 7500], ['2026-05-22', 20, 8000], ['2026-05-29', 5, 10000]] as [string, number, number][]) {
    s.api.saveSale(s.sale({ txnDate: date, dueDate: date, lines: [{ itemId: soap, quantityMilli: qty * 1000, unitId: s.ids.pcs, pricePaise: price }] }));
  }
  const reprice = (paise: number, day: string) => {
    s.ds.today = () => day;
    s.api.saveItem({ ...input, version: s.api.item(soap)!.version, purchasePricePaise: paise });
  };
  if (change) reprice(6200, '2026-06-01');
  return { s, soap, reprice };
}

// ---------------------------------------------------------------- catch-up

let fake: FakeGoogle;
beforeEach(async () => {
  fake = await new FakeGoogle().start();
});
afterEach(() => fake.stop());

function engineFor(db: Db, ds: DataService, kind: 'desktop' | 'phone', more: { knownTables?: readonly string[]; pullRowsPerCall?: number; log?: string[] } = {}) {
  const endpoints = endpointsAt(fake.base);
  const tokens = new TokenManager({ fetch: (u, i) => fetch(u, i), endpoints, client: { clientId: 'test-client', clientSecret: 'test-secret' }, refreshToken: fake.issueRefreshToken() });
  const api = new GoogleApi({ endpoints, tokens, sleep: async () => undefined, random: () => 0 });
  const store = new SyncStore(db);
  const log = more.log ?? [];
  const engine = new SyncEngine({
    db, ds, api, store, layout: new DriveLayout(api, store, () => 'Made Up Store'), kind, deviceName: kind,
    knownTables: more.knownTables, pullRowsPerCall: more.pullRowsPerCall, log: (m) => log.push(m),
  });
  return { store, engine, log };
}

/** A second device on the same Drive (empty database), as an app version that knows `knownTables`. */
function joinDevice(desk: { store: SyncStore }, kind: 'desktop' | 'phone', knownTables?: readonly string[], pullRowsPerCall?: number) {
  const db = openDatabase(':memory:');
  const ds = new DataService(db);
  const d = engineFor(db, ds, kind, { knownTables, pullRowsPerCall });
  d.store.setFileId('root', desk.store.fileId('root')!);
  d.store.setFileId('sync_sheet', desk.store.fileId('sync_sheet')!);
  return { db, ds, ...d, api: createApi(db, ds, () => '2026-06-15') };
}

/** The same device after an update: same database, now knowing every synced table. */
const updated = (dev: { db: Db; ds: DataService }, pullRowsPerCall?: number) => engineFor(dev.db, dev.ds, 'phone', { pullRowsPerCall });

const pulled = (log: string[]) => log.filter((l) => l.startsWith('Read again from the start'));

describe('rows skipped by an older version are read once the app knows their table', () => {
  it('a phone on the 0.2.4 table list skips the price history; after the update it reads it, and its profit equals the desktop\'s', async () => {
    const { s } = soapShop();
    const desk = engineFor(s.db, s.ds, 'desktop');
    await desk.engine.syncOnce();
    const historyRows = count(s.db, 'item_price_history');
    expect(historyRows).toBeGreaterThan(0);

    const phone = joinDevice(desk, 'phone', TABLES_BEFORE_PRICE_HISTORY);
    await phone.engine.syncOnce();
    expect(count(phone.db, 'item_price_history')).toBe(0); // skipped
    expect(JSON.parse(phone.store.get('tables_read_with')!)).toEqual([...TABLES_BEFORE_PRICE_HISTORY]);
    // without the history the phone costs May at today's 62
    expect(report(phone.api, 'itemProfit', MAY).totals!.cost).not.toBe(report(s.api, 'itemProfit', MAY).totals!.cost);

    const conflicts = count(phone.db, 'sync_conflicts');
    const queued = count(phone.db, 'sync_day_queue');
    const lastRow = phone.store.getNumber('last_read_row');
    const after = updated(phone);
    await after.engine.pull();
    expect(pulled(after.log)).toEqual([`Read again from the start for new tables: item_price_history, item_batches, ${historyRows} rows`]);
    console.log(`[catch-up] ${pulled(after.log)[0]}`);
    expect(count(phone.db, 'item_price_history')).toBe(historyRows);
    expect(count(phone.db, 'sync_conflicts')).toBe(conflicts);
    expect(count(phone.db, 'sync_day_queue')).toBe(queued);
    expect(count(phone.db, 'sync_parts')).toBe(0);
    expect(phone.store.getNumber('last_read_row')).toBe(lastRow);
    expect(JSON.parse(phone.store.get('tables_read_with')!)).toEqual([...SYNCED_TABLES]);
    for (const id of ['itemProfit', 'billProfit'] as const) {
      expect(report(phone.api, id, MAY).totals, id).toEqual(report(s.api, id, MAY).totals);
      expect(report(phone.api, id, MAY).rows, id).toEqual(report(s.api, id, MAY).rows);
    }

    // a second pull does not read from the start again
    await after.engine.pull();
    expect(pulled(after.log)).toHaveLength(1);
  });

  it('a second computer on an older version: the pass queues nothing for the day sheets again and records no conflicts', async () => {
    const { s, soap } = soapShop();
    const desk = engineFor(s.db, s.ds, 'desktop');
    await desk.engine.syncOnce();
    // a phone (current version) sells and changes the price: its changes go to the day sheets
    const phone = joinDevice(desk, 'phone');
    await phone.engine.syncOnce();
    phone.ds.today = () => '2026-06-15';
    phone.api.saveSale(s.sale({ lines: [{ itemId: soap, quantityMilli: 1000, unitId: s.ids.pcs, pricePaise: 7000 }] }));
    const item = phone.api.item(soap)!;
    phone.api.saveItem({ id: soap, version: item.version, name: 'Soap', code: 'SP', categoryId: null, unitId: s.ids.pcs, salePricePaise: 7000, purchasePricePaise: 6300, openingStockMilli: 300_000, openingStockDate: '2026-05-01', minStockMilli: 0 });
    await phone.engine.syncOnce();

    const second = joinDevice(desk, 'desktop', TABLES_BEFORE_PRICE_HISTORY);
    await second.engine.syncOnce();
    expect(count(second.db, 'item_price_history')).toBe(0);
    const queued = count(second.db, 'sync_day_queue');
    expect(queued).toBeGreaterThan(0);
    const conflicts = count(second.db, 'sync_conflicts');
    const lastRow = second.store.getNumber('last_read_row');

    const log: string[] = [];
    const after = engineFor(second.db, second.ds, 'desktop', { log });
    await after.engine.pull();
    expect(pulled(log)).toHaveLength(1);
    expect(count(second.db, 'item_price_history')).toBe(count(phone.db, 'item_price_history'));
    expect(priceHistory(second.db, soap)).toEqual(priceHistory(phone.db, soap));
    expect(count(second.db, 'sync_day_queue')).toBe(queued);
    expect(count(second.db, 'sync_conflicts')).toBe(conflicts);
    expect(second.store.getNumber('last_read_row')).toBe(lastRow);
  });

  it('a fresh device does not read from the start again, and keeps the list', async () => {
    const { s } = soapShop();
    const desk = engineFor(s.db, s.ds, 'desktop');
    await desk.engine.syncOnce();
    const fresh = joinDevice(desk, 'phone');
    const reads = () => fake.requests.filter((r) => r.startsWith('GET') && decodeURIComponent(r).includes('changes!A2:H')).length;
    const before = reads();
    await fresh.engine.syncOnce();
    expect(fresh.log.filter((l) => l.startsWith('Read again'))).toEqual([]);
    expect(reads() - before).toBe(1); // only the normal first read
    expect(JSON.parse(fresh.store.get('tables_read_with')!)).toEqual([...SYNCED_TABLES]);
    expect(count(fresh.db, 'item_price_history')).toBe(count(s.db, 'item_price_history'));
  });

  it('a split change of the new table is joined during the pass; no parts are left behind', async () => {
    const { s, soap } = soapShop();
    // make one price history change too long for one cell (as a long row would be)
    const row = s.db.prepare(`SELECT id, payload FROM sync_outbox WHERE table_name = 'item_price_history' ORDER BY id LIMIT 1`).get() as { id: number; payload: string };
    s.db.prepare(`UPDATE sync_outbox SET payload = ? WHERE id = ?`).run(JSON.stringify({ ...JSON.parse(row.payload), note: 'x'.repeat(95_000) }), row.id);
    const desk = engineFor(s.db, s.ds, 'desktop');
    await desk.engine.syncOnce();
    const sheet = desk.store.fileId('sync_sheet')!;
    expect(fake.tab(sheet, 'changes').filter((r) => r[2] === 'item_price_history').length).toBeGreaterThan(count(s.db, 'item_price_history'));

    const phone = joinDevice(desk, 'phone', TABLES_BEFORE_PRICE_HISTORY);
    await phone.engine.syncOnce();
    expect(count(phone.db, 'sync_parts')).toBe(0);
    const after = updated(phone, 2); // small batches so the parts come in different reads
    await after.engine.pull();
    expect(priceHistory(phone.db, soap)).toEqual(priceHistory(s.db, soap));
    expect(count(phone.db, 'sync_parts')).toBe(0);
  });

  it('stopped half way (no internet), the next pull completes the pass', async () => {
    const { s, soap } = soapShop();
    const desk = engineFor(s.db, s.ds, 'desktop');
    await desk.engine.syncOnce();
    const phone = joinDevice(desk, 'phone', TABLES_BEFORE_PRICE_HISTORY);
    await phone.engine.syncOnce();
    const lastRow = phone.store.getNumber('last_read_row');
    expect(lastRow).toBeGreaterThan(6);

    // the second batch of the pass gets no answer (twice: the quick retry too)
    const secondBatch = (m: string, p: string) => m === 'GET' && decodeURIComponent(p).includes('changes!A5:H');
    fake.fail('drop', secondBatch);
    fake.fail('drop', secondBatch);
    const after = updated(phone, 3);
    await expect(after.engine.pull()).rejects.toThrow();
    expect(pulled(after.log)).toEqual([]);
    expect(phone.store.get('tables_read_with')).toBe(JSON.stringify(TABLES_BEFORE_PRICE_HISTORY));
    expect(phone.store.getNumber('last_read_row')).toBe(lastRow);

    await after.engine.pull();
    expect(pulled(after.log)).toHaveLength(1);
    expect(priceHistory(phone.db, soap)).toEqual(priceHistory(s.db, soap));
    expect(count(phone.db, 'item_price_history')).toBe(count(s.db, 'item_price_history'));
    expect(count(phone.db, 'sync_parts')).toBe(0);
    expect(phone.store.getNumber('last_read_row')).toBe(lastRow);
  });
});

// ------------------------------------------------------- stock of that day

describe('Profit and loss: stock at the purchase price of that day', () => {
  it('a price changed to 62 on 1 June leaves May exactly as it was; June\'s closing stock is at 62', () => {
    const { s, reprice } = soapShop(false);
    const may = report(s.api, 'profitLoss', MAY);
    // by hand: 300 brought in on 1 May at 60 = 18,000; 200 left at 60 = 12,000
    expect(amount(may, 'openingStock')).toBe(18_000_00);
    expect(amount(may, 'closingStock')).toBe(12_000_00);
    reprice(6200, '2026-06-01');
    const again = report(s.api, 'profitLoss', MAY);
    for (const key of ['openingStock', 'closingStock', 'grossProfit', 'netProfit']) expect(amount(again, key), key).toBe(amount(may, key));
    expect(again.rows).toEqual(may.rows);
    const june = report(s.api, 'profitLoss', JUNE);
    const fruit = 10 * 80_00 + 5 * 25_00; // the shop's apples and pears, brought in on 1 June
    expect(amount(june, 'openingStock')).toBe(12_000_00 + fruit); // soap: 200 at 60 on 31 May
    expect(amount(june, 'closingStock')).toBe(200 * 62_00 + fruit); // soap: 200 at 62 on 30 June
    expect(june.notes[0]).toBe('Stock at the purchase price of that day');
  });

  it('today: closing stock = Stock summary; the Balance sheet for today is the same as before', () => {
    const { s } = soapShop();
    const today = new Date().toISOString().slice(0, 10) > '2026-06-30' ? new Date().toISOString().slice(0, 10) : '2026-06-30';
    const value = s.api.stockSummary().totalValuePaise;
    const pl = report(s.api, 'profitLoss', { from: '2026-06-01', to: today });
    expect(amount(pl, 'closingStock')).toBe(value);
    const asNow = report(s.api, 'balanceSheet', {});
    const asOfToday = report(s.api, 'balanceSheet', { date: today });
    expect(amount(asNow, 'stock')).toBe(value);
    expect(asOfToday.rows.map((r) => r.amount)).toEqual(asNow.rows.map((r) => r.amount));
    // a past date keeps that day's price
    expect(amount(report(s.api, 'balanceSheet', { date: '2026-05-31' }), 'stock')).toBe(200 * 60_00);
  });

  it('opening stock of an item added in the period is valued at the price on its date', () => {
    const s = makeShop();
    s.ds.today = () => '2026-06-10';
    const id = randomUUID();
    const input = { id, name: 'Rice', code: null, categoryId: null, unitId: s.ids.pcs, salePricePaise: 8000, purchasePricePaise: 5000, openingStockMilli: 10_000, openingStockDate: '2026-06-10', minStockMilli: 0 };
    s.api.saveItem(input);
    const before = report(s.api, 'profitLoss', JUNE);
    s.ds.today = () => '2026-06-20';
    s.api.saveItem({ ...input, version: s.api.item(id)!.version, purchasePricePaise: 5500 });
    const june = report(s.api, 'profitLoss', JUNE);
    // Rice: 10 brought in on 10 June at 50 = 500 in opening stock; 10 left on 30 June at 55 = 550
    expect(amount(june, 'openingStock') - amount(before, 'openingStock')).toBe(0);
    expect(amount(june, 'closingStock') - amount(before, 'closingStock')).toBe(10 * 5_00);
    const tenth = report(s.api, 'profitLoss', { from: '2026-06-10', to: '2026-06-19' });
    // opening = stock on 9 June (Balance sheet of that day) + Rice brought in on 10 June at 50
    expect(amount(tenth, 'openingStock') - amount(report(s.api, 'balanceSheet', { date: '2026-06-09' }), 'stock')).toBe(10 * 50_00);
  });
});
