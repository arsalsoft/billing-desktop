// The phone's sync: the same engine as the desktop, kind 'phone'. Runs on both drivers (the
// phone-db project runs it on SQLite WebAssembly, as on the phone). Fake Google only.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApi } from '../src/db/api';
import { devicePrefix } from '../src/db/core';
import { DataService } from '../src/db/data-service';
import { openDatabase, type Db } from '../src/db/open';
import { SyncEngine } from '../src/main/sync/engine';
import { GoogleApi, endpointsAt } from '../src/main/sync/google-api';
import { DriveLayout } from '../src/main/sync/layout';
import { SyncStore } from '../src/main/sync/sync-store';
import { TokenManager } from '../src/main/sync/tokens';
import { FakeGoogle } from './fake-google';
import { makeShop, TODAY } from './fixture';

let fake: FakeGoogle;
beforeEach(async () => {
  fake = await new FakeGoogle().start();
});
afterEach(() => fake.stop());

function engineFor(db: Db, ds: DataService, kind: 'desktop' | 'phone', name: string) {
  const endpoints = endpointsAt(fake.base);
  const tokens = new TokenManager({ fetch: (u, i) => fetch(u, i), endpoints, client: { clientId: 'test-client', clientSecret: 'test-secret' }, refreshToken: fake.issueRefreshToken() });
  const api = new GoogleApi({ endpoints, tokens, sleep: async () => undefined, random: () => 0 });
  const store = new SyncStore(db);
  const statuses: string[] = [];
  const engine = new SyncEngine({ db, ds, api, store, layout: new DriveLayout(api, store, () => 'Made Up Store'), kind, deviceName: name, onStatus: () => statuses.push('s') });
  return { engine, store, api };
}

/** The desktop with a made-up shop, its whole history sent to the fake Drive. */
async function desktopWithHistory() {
  const shop = makeShop();
  for (let i = 0; i < 3; i++) shop.api.saveSale(shop.sale());
  shop.api.savePayment(shop.payment());
  const d = engineFor(shop.db, shop.ds, 'desktop', 'Shop laptop');
  await d.engine.syncOnce();
  return { shop, ...d };
}

/** A new phone with the pass's two Drive ids, as src/phone/worker.ts sets it up. */
function newPhone(desktop: { store: SyncStore }) {
  const db = openDatabase(':memory:');
  const ds = new DataService(db);
  const p = engineFor(db, ds, 'phone', `Phone ${randomUUID().slice(0, 4)}`);
  p.store.setFileId('root', desktop.store.fileId('root')!);
  p.store.setFileId('sync_sheet', desktop.store.fileId('sync_sheet')!);
  return { db, ds, engine: p.engine, store: p.store, api: createApi(db, ds, () => TODAY) };
}

const devicesTab = (sheet: string) => fake.tab(sheet, 'devices').slice(1);

describe('phone sync', () => {
  it('joins as a phone, takes its own bill series and reads the whole shop history', async () => {
    const desktop = await desktopWithHistory();
    const phone = newPhone(desktop);
    const total = fake.tab(desktop.store.fileId('sync_sheet')!, 'changes').length - 1;
    await phone.engine.syncOnce();

    expect(phone.engine.registered).toBe(true);
    expect(devicePrefix(phone.db)).toBe('M1-');
    const rows = devicesTab(desktop.store.fileId('sync_sheet')!);
    expect(rows.map((r) => r[2])).toEqual(['desktop', 'phone']);
    expect(rows[1][3]).toContain('M1-');
    // everything the desktop has, the phone has
    const names = (db: Db) => (db.prepare(`SELECT name FROM parties WHERE deleted_at IS NULL ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
    expect(names(phone.db)).toEqual(names(desktop.shop.db));
    const count = (db: Db) => (db.prepare(`SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL`).get() as { n: number }).n;
    expect(count(phone.db)).toBe(count(desktop.shop.db));
    expect(phone.api.party(desktop.shop.ids.customer)!.balancePaise).toBe(desktop.shop.api.party(desktop.shop.ids.customer)!.balancePaise);
    expect(phone.api.item(desktop.shop.ids.apple)!.stockMilli).toBe(desktop.shop.api.item(desktop.shop.ids.apple)!.stockMilli);
    expect(phone.engine.progress).toBeNull(); // done
    expect(phone.store.get('last_read_at')).toBeTruthy();
    expect(total).toBeGreaterThan(10);
  });

  it("numbers the phone's bills M1-1, M1-2…; the desktop gets them; the phone writes no day sheets", async () => {
    const desktop = await desktopWithHistory();
    const phone = newPhone(desktop);
    await phone.engine.syncOnce();
    const sheetsBefore = [...fake.files.values()].filter((f) => f.mimeType.endsWith('spreadsheet')).length;

    const s = desktop.shop;
    const saleInput = { ...s.sale(), id: randomUUID() };
    const first = phone.api.saveSale(saleInput);
    const second = phone.api.saveSale({ ...s.sale(), id: randomUUID() });
    expect(phone.api.bill(first.id)!.refNumber).toBe('M1-1');
    expect(phone.api.bill(second.id)!.refNumber).toBe('M1-2');
    await phone.engine.syncOnce();
    expect((phone.db.prepare('SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NULL').get() as { n: number }).n).toBe(0);

    await desktop.engine.syncOnce();
    expect(s.api.bill(first.id)!.refNumber).toBe('M1-1');
    expect(s.api.party(s.ids.customer)!.balancePaise).toBe(phone.api.party(s.ids.customer)!.balancePaise);
    // the desktop's own numbers go on as before
    const own = s.api.saveSale(s.sale());
    expect(s.api.bill(own.id)!.refNumber).toMatch(/^\d+$/);
    // the phone makes no day sheets (the desktop's sheet for the day gets its sales, below)
    expect([...fake.files.values()].filter((f) => f.mimeType.endsWith('spreadsheet')).length).toBe(sheetsBefore);
    expect(phone.store.fileId(`daysheet:${TODAY}`)).toBeNull();
  });

  it("the desktop writes the phones' sales and payments to its day sheets, once", async () => {
    const desktop = await desktopWithHistory();
    const phone = newPhone(desktop);
    await phone.engine.syncOnce();
    const s = desktop.shop;
    const day = desktop.store.fileId(`daysheet:${TODAY}`)!;
    const salesRows = () => fake.tab(day, 'Sales').slice(1);
    const before = salesRows().length;
    const ownBills = salesRows().map((r) => r[3]);

    const a = phone.api.saveSale({ ...s.sale(), id: randomUUID() });
    phone.api.saveSale({ ...s.sale(), id: randomUUID() });
    phone.api.savePayment({ ...s.payment(), id: randomUUID() });
    await phone.engine.syncOnce();
    await desktop.engine.syncOnce();

    const fromPhone = salesRows().slice(before);
    expect(fromPhone.map((r) => [r[0], r[3]])).toEqual([['new', 'M1-1'], ['new', 'M1-2']]);
    expect(fromPhone[0][4]).toBe('Test Customer');
    expect(String(fromPhone[0][5])).toContain('Apple'); // the bill's lines, read after they arrived
    expect(fake.tab(day, 'Payments').slice(1).filter((r) => String(r[3]).startsWith('M1-'))).toHaveLength(1);
    expect(ownBills.every((n) => !String(n).startsWith('M'))).toBe(true);
    expect(desktop.engine.status({ configured: true, connected: true, email: null }).daySheetsWaiting).toBe(0);

    // an edit on the phone is one more row, as on the desktop
    phone.api.saveSale({ ...s.sale(), id: a.id, version: phone.api.bill(a.id)!.version, description: 'from the phone' });
    await phone.engine.syncOnce();
    await desktop.engine.syncOnce();
    expect(salesRows().slice(before).map((r) => [r[0], r[3]])).toEqual([['new', 'M1-1'], ['new', 'M1-2'], ['edited', 'M1-1']]);

    // read again from the start (e.g. the read was cut off and repeated): nothing twice
    const rows = salesRows().length;
    desktop.store.set('last_read_row', 1);
    await desktop.engine.syncOnce();
    await desktop.engine.syncOnce();
    expect(salesRows()).toHaveLength(rows);
    // the phone itself still writes no day sheets
    expect(phone.store.fileId(`daysheet:${TODAY}`)).toBeNull();
  });

  it('a desktop updated from a version without this reads the phone changes it already had, once', async () => {
    const desktop = await desktopWithHistory();
    const phone = newPhone(desktop);
    await phone.engine.syncOnce();
    phone.api.saveSale({ ...desktop.shop.sale(), id: randomUUID() });
    await phone.engine.syncOnce();
    await desktop.engine.syncOnce();
    const day = desktop.store.fileId(`daysheet:${TODAY}`)!;
    const phoneRows = () => fake.tab(day, 'Sales').slice(1).filter((r) => String(r[3]).startsWith('M1-')).length;
    expect(phoneRows()).toBe(1);
    // as an older desktop: the phone's change was read, but never kept for the day sheets
    desktop.shop.db.prepare('DELETE FROM sync_day_queue').run();
    desktop.store.set('phone_days_from_start', '0');
    fake.tab(day, 'Sales').splice(1); // and not on the day sheet
    desktop.store.set(`dayrows:${TODAY}:Sales`, 1);

    await desktop.engine.syncOnce();
    expect(phoneRows()).toBe(1);
    await desktop.engine.syncOnce();
    expect(phoneRows()).toBe(1);
  });

  it("only the phones' changes are added: another desktop's stay on its own day sheets", async () => {
    const desktop = await desktopWithHistory();
    const other = makeShop();
    const second = engineFor(other.db, other.ds, 'desktop', 'Back office');
    second.store.setFileId('root', desktop.store.fileId('root')!);
    second.store.setFileId('sync_sheet', desktop.store.fileId('sync_sheet')!);
    await second.engine.syncOnce();
    expect(other.db.prepare('SELECT COUNT(*) AS n FROM sync_day_queue').get()).toEqual({ n: 0 });
  });

  it('a second phone gets M2-, even when both join at the same time', async () => {
    const desktop = await desktopWithHistory();
    const a = newPhone(desktop);
    const b = newPhone(desktop);
    await Promise.all([a.engine.syncOnce(), b.engine.syncOnce()]);
    expect([devicePrefix(a.db), devicePrefix(b.db)].sort()).toEqual(['M1-', 'M2-']);
    const c = newPhone(desktop);
    await c.engine.syncOnce();
    expect(devicePrefix(c.db)).toBe('M3-');
  });

  it('offline on first open: not ready, nothing lost; joins when the internet is back', async () => {
    const desktop = await desktopWithHistory();
    const phone = newPhone(desktop);
    fake.down = true;
    await phone.engine.syncOnce();
    expect(phone.engine.registered).toBe(false);
    expect(phone.engine.status({ configured: true, connected: true, email: null }).state).toBe('offline');
    fake.down = false;
    await phone.engine.syncOnce();
    expect(phone.engine.registered).toBe(true);
    expect(phone.store.get('last_read_at')).toBeTruthy();
  });
});
