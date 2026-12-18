import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DataService } from '../src/db/data-service';
import { openDatabase, type Db } from '../src/db/open';
import { compareVersions } from '../src/main/sync/apply';
import { DAY_HEADERS, monthFolderName } from '../src/main/sync/daysheet';
import { PUSH_ROWS_PER_CALL, SyncEngine } from '../src/main/sync/engine';
import { GoogleApi, endpointsAt } from '../src/main/sync/google-api';
import { DriveLayout, ROOT_PREFIX } from '../src/main/sync/layout';
import { authUrl, emailFromIdToken, exchangeCode, makePkce, parseClientConfig, startLoopback, TokenManager } from '../src/main/sync/oauth';
import { CHANGES_HEADER, encodeChange, joinParts, MAX_CELL, parseRow } from '../src/main/sync/rows';
import { SyncStore } from '../src/main/sync/sync-store';
import { FakeGoogle } from './fake-google';
import { makeShop, TODAY, type Shop } from './fixture';

let fake: FakeGoogle;
const sleeps: number[] = [];

beforeEach(async () => {
  fake = await new FakeGoogle().start();
  sleeps.length = 0;
});
afterEach(() => fake.stop());

interface Device {
  db: Db;
  ds: DataService;
  store: SyncStore;
  engine: SyncEngine;
  api: GoogleApi;
}

function device(db: Db, ds = new DataService(db)): Device {
  const endpoints = endpointsAt(fake.base);
  const tokens = new TokenManager({ fetch: (u, i) => fetch(u, i), endpoints, client: { clientId: 'test-client', clientSecret: 'test-secret' }, refreshToken: fake.issueRefreshToken() });
  const api = new GoogleApi({ endpoints, tokens, sleep: async (ms) => void sleeps.push(ms), random: () => 0 });
  const store = new SyncStore(db);
  const layout = new DriveLayout(api, store, () => 'Test Shop');
  return { db, ds, store, api, engine: new SyncEngine({ db, ds, api, store, layout, deviceName: 'Test desktop' }) };
}

/** A second device reading the same Drive (as a paired phone would). */
function secondDevice(first: Device): Device {
  const db = openDatabase(':memory:');
  const d = device(db);
  for (const k of ['root', 'sync_folder', 'sync_sheet']) d.store.setFileId(k, first.store.fileId(k)!);
  return d;
}

const syncSheetId = (d: Device) => d.store.fileId('sync_sheet')!;
const changes = (d: Device) => fake.tab(syncSheetId(d), 'changes');
const unsent = (db: Db) => (db.prepare('SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NULL').get() as { n: number }).n;
const outboxTotal = (db: Db) => (db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number }).n;
const appends = () => fake.requests.filter((r) => r.includes('/values/changes') && r.endsWith(':append')).length;

describe('push', () => {
  it('sends the outbox in batches of 500 rows and marks rows sent only after Google confirms', async () => {
    const db = openDatabase(':memory:');
    const ds = new DataService(db);
    for (let i = 0; i < 1200; i++) ds.insert('units', { name: `U${i}`, short_name: `u${i}` });
    const d = device(db, ds);
    await d.engine.syncOnce();
    expect(unsent(db)).toBe(0);
    expect(appends()).toBe(Math.ceil(1200 / PUSH_ROWS_PER_CALL));
    const rows = changes(d);
    expect(rows[0]).toEqual(CHANGES_HEADER);
    expect(rows.length).toBe(1 + 1200);
    expect(rows[1].slice(0, 6)).toEqual(['1', ds.deviceId, 'units', expect.any(String), 'create', '1']);
    expect(d.engine.status({ configured: true, connected: true, email: null })).toMatchObject({ state: 'idle', waiting: 0 });
  });

  it('a retry after a lost answer never makes duplicates', async () => {
    const s = makeShop();
    const d = device(s.db, s.ds);
    await d.engine.syncOnce(); // set up the sheet, send what is there
    for (let i = 0; i < 5; i++) s.api.saveSale(s.sale());
    // Google writes the rows but the answer never arrives
    fake.fail('drop-after', (m, p) => p.includes('/values/changes') && p.endsWith(':append'));
    await d.engine.syncOnce();
    expect(d.engine.status({ configured: true, connected: true, email: null }).state).toBe('offline');
    expect(unsent(s.db)).toBeGreaterThan(0);
    await d.engine.syncOnce();
    expect(unsent(s.db)).toBe(0);
    const ids = changes(d).slice(1).map((r) => `${r[1]}:${r[0]}`);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(outboxTotal(s.db));
  });

  it('offline: everything waits; back online: all of it is sent', async () => {
    const s = makeShop();
    const d = device(s.db, s.ds);
    fake.down = true; // the network is down
    await d.engine.syncOnce();
    expect(d.engine.status({ configured: true, connected: true, email: null })).toMatchObject({ state: 'offline', waiting: outboxTotal(s.db) });
    s.api.saveSale(s.sale()); // the shop keeps working
    fake.down = false; // back online
    await d.engine.syncOnce();
    expect(unsent(s.db)).toBe(0);
    expect(changes(d).length - 1).toBe(outboxTotal(s.db));
  });

  it('401: refreshes the token once and carries on; 429 and rate-limit 403: waits and retries', async () => {
    const s = makeShop();
    const d = device(s.db, s.ds);
    await d.engine.syncOnce();
    s.api.saveSale(s.sale());
    fake.expireAccessTokens();
    fake.fail('429', (m, p) => p.endsWith(':append'));
    fake.fail('403rate', (m, p) => p.endsWith(':append'));
    await d.engine.syncOnce();
    expect(unsent(s.db)).toBe(0);
    expect(fake.count('POST /token')).toBeGreaterThanOrEqual(2); // first token + refresh after 401
    expect(sleeps).toEqual([1000, 2000]); // exponential backoff (jitter fixed at 0 here)
  });

  it('500 on reads: retried; 500 on an append: not repeated blindly, checked first, never duplicated', async () => {
    const s = makeShop();
    const d = device(s.db, s.ds);
    await d.engine.syncOnce();
    s.api.saveSale(s.sale());
    fake.fail('500', (m, p) => m === 'GET');
    fake.fail('500', (m, p) => p.endsWith(':append'));
    await d.engine.syncOnce();
    expect(d.engine.status({ configured: true, connected: true, email: null }).state).toBe('error');
    await d.engine.syncOnce();
    expect(unsent(s.db)).toBe(0);
    const ids = changes(d).slice(1).map((r) => r[0]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(outboxTotal(s.db));
  });

  it('a revoked sign-in stops syncing and asks to connect again; the shop keeps working', async () => {
    const s = makeShop();
    const d = device(s.db, s.ds);
    fake.revokeRefreshTokens();
    await d.engine.syncOnce();
    expect(d.engine.status({ configured: true, connected: true, email: null }).state).toBe('signed-out');
    expect(s.api.saveSale(s.sale()).refNumber).toBeTruthy();
  });
});

describe('pull', () => {
  it('applies another device\'s insert, update and delete; skips its own changes', async () => {
    const a = device(openDatabase(':memory:'));
    await a.engine.syncOnce();
    const b = secondDevice(a);
    const p = a.ds.insert('parties', { name: 'From desktop' });
    a.ds.update('parties', p.id, { phone: '0300' });
    a.ds.softDelete('parties', p.id);
    await a.engine.syncOnce();
    await b.engine.syncOnce();
    expect(b.ds.get('parties', p.id)).toMatchObject({ name: 'From desktop', phone: '0300', version: 3, deleted_at: expect.any(String), device_id: a.ds.deviceId });
    expect(b.db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get()).toEqual({ n: 0 }); // applied without new outbox rows
    // b's own change goes up and is not applied to b again
    b.ds.insert('units', { name: 'Box', short_name: 'Box' });
    await b.engine.syncOnce();
    expect(b.engine.lastApply).toMatchObject({ applied: 0 });
    await a.engine.syncOnce();
    expect(a.ds.list('units').map((u) => u.name)).toContain('Box');
  });

  it('works out balances and stock from the rows, never from numbers sent', async () => {
    const s = makeShop();
    const a = device(s.db, s.ds);
    s.api.saveSale(s.sale({ lines: [{ itemId: s.ids.apple, quantityMilli: 3000, unitId: s.ids.pcs, pricePaise: 10000 }] }));
    await a.engine.syncOnce();
    const b = secondDevice(a);
    await b.engine.syncOnce();
    expect(b.ds.get('parties', s.ids.customer)!.current_balance_paise).toBe(30000);
    expect(b.ds.get('items', s.ids.apple)!.stock_qty_milli).toBe(7000);
  });

  it('version rules: higher version, then later time, then higher device id', () => {
    const x = { version: 2, updated_at: '2026-01-01T00:00:00.000Z', device_id: 'a' };
    expect(compareVersions({ ...x, version: 3 }, x)).toBeGreaterThan(0);
    expect(compareVersions({ ...x, updated_at: '2026-01-02T00:00:00.000Z' }, x)).toBeGreaterThan(0);
    expect(compareVersions({ ...x, device_id: 'b' }, x)).toBeGreaterThan(0);
    expect(compareVersions(x, { ...x })).toBe(0);
    expect(compareVersions({ ...x, version: 1, updated_at: '2030-01-01T00:00:00.000Z' }, x)).toBeLessThan(0);
  });

  it('same row edited on two devices: both end with the same winner and keep the losing copy', async () => {
    const a = device(openDatabase(':memory:'));
    const p = a.ds.insert('parties', { name: 'Shared' });
    await a.engine.syncOnce();
    const b = secondDevice(a);
    await b.engine.syncOnce();
    a.ds.update('parties', p.id, { phone: 'from A' }); // v2 on A
    await new Promise((r) => setTimeout(r, 5));
    b.ds.update('parties', p.id, { phone: 'from B' }); // v2 on B, later
    await a.engine.syncOnce();
    await b.engine.syncOnce();
    await a.engine.syncOnce();
    expect(a.ds.get('parties', p.id)!.phone).toBe('from B');
    expect(b.ds.get('parties', p.id)!.phone).toBe('from B');
    const lostOnA = a.db.prepare('SELECT * FROM sync_conflicts').all() as { lost_payload: string; lost_device_id: string }[];
    expect(lostOnA).toHaveLength(1);
    expect(JSON.parse(lostOnA[0].lost_payload).phone).toBe('from A');
    expect(b.db.prepare('SELECT COUNT(*) AS n FROM sync_conflicts').get()).toEqual({ n: 1 });
    expect(a.engine.status({ configured: true, connected: true, email: null }).conflicts).toBe(1);
  });

  it('a lower version from another device loses and is kept as a conflict; an older copy from the same device is just skipped', async () => {
    const a = device(openDatabase(':memory:'));
    const p = a.ds.insert('parties', { name: 'X' });
    await a.engine.syncOnce();
    const b = secondDevice(a);
    await b.engine.syncOnce();
    a.ds.update('parties', p.id, { phone: '1' });
    a.ds.update('parties', p.id, { phone: '2' }); // v3 on A
    b.ds.update('parties', p.id, { phone: 'b' }); // v2 on B
    await b.engine.syncOnce();
    await a.engine.syncOnce(); // A gets B's v2: loses to A's v3
    expect(a.ds.get('parties', p.id)).toMatchObject({ phone: '2', version: 3 });
    expect(a.db.prepare('SELECT COUNT(*) AS n FROM sync_conflicts').get()).toEqual({ n: 1 });
    await b.engine.syncOnce(); // B gets A's v2 (skipped, older, same device as v3) and v3 (wins)
    expect(b.ds.get('parties', p.id)).toMatchObject({ phone: '2', version: 3 });
  });
});

describe('big changes', () => {
  it('splits a payload over 40,000 characters into parts and joins them on read', async () => {
    const outbox = { id: 7, table_name: 'parties', row_id: 'r1', operation: 'update', payload: JSON.stringify({ id: 'r1', version: 2, updated_at: 'x', address: 'a'.repeat(95_000) }) };
    const rows = encodeChange(outbox, 'dev');
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r[7].length <= MAX_CELL + 20 && r[0] === '7')).toBe(true);
    const parsed = rows.map((r) => parseRow(r)!);
    expect(parsed.map((p) => p.part)).toEqual([{ no: 1, count: 3 }, { no: 2, count: 3 }, { no: 3, count: 3 }]);
    expect(joinParts(parsed.slice(0, 2).map((p) => ({ ...p.part!, chunk: p.text })))).toBeNull(); // still waiting
    expect(joinParts([...parsed].reverse().map((p) => ({ ...p.part!, chunk: p.text })))).toBe(outbox.payload);
  });

  it('a big row arrives whole on the other device', async () => {
    const a = device(openDatabase(':memory:'));
    const p = a.ds.insert('parties', { name: 'Long', address: 'x'.repeat(120_000) });
    await a.engine.syncOnce();
    expect(changes(a).filter((r) => r[3] === p.id).length).toBe(4);
    const b = secondDevice(a);
    await b.engine.syncOnce();
    expect((b.ds.get('parties', p.id)!.address as string).length).toBe(120_000);
    expect(b.db.prepare('SELECT COUNT(*) AS n FROM sync_parts').get()).toEqual({ n: 0 });
  });
});

describe('day sheets and folders', () => {
  it('month folder names sort', () => {
    expect(monthFolderName(1)).toBe('01 January');
    expect(monthFolderName(12)).toBe('12 December');
  });

  it('makes year, month and day folders once per day and writes a row per sale change', async () => {
    const s = makeShop();
    const d = device(s.db, s.ds);
    const sale = s.sale();
    s.api.saveSale(sale);
    s.api.saveSale(s.sale({ txnDate: '2026-06-02', dueDate: '2026-06-02' }));
    await d.engine.syncOnce();
    const v = s.api.bill(sale.id)!.version;
    s.api.saveSale({ ...sale, version: v, description: 'changed' });
    await d.engine.syncOnce();
    s.api.deleteSale(sale.id);
    await d.engine.syncOnce();

    expect(fake.findFiles(`${ROOT_PREFIX}Test Shop`)).toHaveLength(1);
    expect(fake.findFiles('2026')).toHaveLength(1);
    expect(fake.findFiles('06 June')).toHaveLength(1);
    expect(fake.findFiles('15')).toHaveLength(1);
    expect(fake.findFiles('02')).toHaveLength(1);
    const sheets = fake.findFiles(`Test Shop ${TODAY}`);
    expect(sheets).toHaveLength(1); // made once although three pushes wrote to it
    const day = sheets[0].id;
    const sales = fake.tab(day, 'Sales');
    expect(sales[0]).toEqual(DAY_HEADERS.Sales);
    expect(sales.slice(1).map((r) => [r[0], r[2], r[3], r[4]])).toEqual([
      ['new', TODAY, '1', 'Test Customer'],
      ['edited', TODAY, '1', 'Test Customer'],
      ['deleted', TODAY, '1', 'Test Customer'],
    ]);
    expect(sales[1].slice(5, 9)).toEqual(['1 x Apple', 100, 0, 100]);
    expect(sales[2][9]).toBe('changed');
    // the 2 June sale is on its own day sheet, not today's
    expect(fake.tab(fake.findFiles('Test Shop 2026-06-02')[0].id, 'Sales')).toHaveLength(2);
    // items and parties made by the fixture are on the sheet of the day they were saved
    expect(d.engine.status({ configured: true, connected: true, email: null }).daySheetsWaiting).toBe(0);
  });

  it('registers the device once and keeps its last seen time', async () => {
    const s = makeShop();
    const d = device(s.db, s.ds);
    await d.engine.syncOnce();
    s.api.saveSale(s.sale());
    await d.engine.syncOnce();
    const devices = fake.tab(syncSheetId(d), 'devices');
    expect(devices).toHaveLength(2);
    expect(devices[1].slice(0, 4)).toEqual([s.ds.deviceId, 'Test desktop', 'desktop', 'sale: 2+']);
    expect(devices[1][5]).not.toBe(devices[1][4]); // last seen updated after the second push
  });
});

describe('first upload of imported history', () => {
  it('sends 10,190 initial-load rows in batches, with progress, while the app stays usable', async () => {
    const db = openDatabase(':memory:');
    const ds = new DataService(db);
    ds.transaction(() => {
      for (let i = 0; i < 10_190; i++) ds.insert('item_categories', { name: `Cat ${i}` }, { initialLoad: true });
    });
    const d = device(db, ds);
    const seen: number[] = [];
    const engine = new SyncEngine({
      db, ds, api: d.api, store: d.store, layout: new DriveLayout(d.api, d.store, () => 'Test Shop'),
      onStatus: () => seen.push(engine.status({ configured: true, connected: true, email: null }).initialSent),
    });
    const running = engine.syncOnce();
    ds.insert('units', { name: 'Box', short_name: 'Box' }); // the shop keeps saving meanwhile
    await running;
    await engine.syncOnce();
    expect(engine.status({ configured: true, connected: true, email: null })).toMatchObject({ initialTotal: 10_190, initialSent: 10_190, waiting: 0 });
    expect(appends()).toBeGreaterThanOrEqual(Math.ceil(10_190 / PUSH_ROWS_PER_CALL));
    expect(new Set(seen).size).toBeGreaterThan(5); // progress moved in steps
    expect(fake.tab(d.store.fileId('sync_sheet')!, 'changes').length - 1).toBe(10_191);
  });
});

describe('Google sign-in', () => {
  it('PKCE with a loopback redirect: browser sign-in gives a refresh token and the account e-mail', async () => {
    const endpoints = endpointsAt(fake.base);
    const client = { clientId: 'test-client', clientSecret: 'test-secret' };
    const loop = await startLoopback();
    const { verifier, challenge } = makePkce();
    const state = randomUUID();
    const url = authUrl({ endpoints, clientId: client.clientId, redirectUri: loop.redirectUri, challenge, state });
    expect(url).toContain('code_challenge_method=S256');
    expect(new URL(url).searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file openid email');
    const waiting = loop.waitForCode(state, 5000);
    await fetch(url); // "the browser": the fake redirects to the loopback address
    const code = await waiting;
    loop.close();
    const tokens = await exchangeCode({ fetch: (u, i) => fetch(u, i), endpoints, client, code, verifier, redirectUri: loop.redirectUri });
    expect(tokens.refresh_token).toBeTruthy();
    expect(emailFromIdToken(tokens.id_token)).toBe('owner@example.test');
    // a wrong verifier is refused
    const loop2 = await startLoopback();
    const w2 = loop2.waitForCode('s2', 5000);
    await fetch(authUrl({ endpoints, clientId: client.clientId, redirectUri: loop2.redirectUri, challenge, state: 's2' }));
    const code2 = await w2;
    loop2.close();
    await expect(exchangeCode({ fetch: (u, i) => fetch(u, i), endpoints, client, code: code2, verifier: 'wrong', redirectUri: loop2.redirectUri })).rejects.toThrow();
  });

  it('a redirect with the wrong state is refused', async () => {
    const loop = await startLoopback();
    const check = expect(loop.waitForCode('expected', 5000)).rejects.toThrow(/did not finish/);
    await fetch(`${loop.redirectUri}/?code=x&state=other`);
    await check;
    loop.close();
  });

  it('reads the client file Google gives; anything else means "not set up"', () => {
    expect(parseClientConfig(JSON.stringify({ installed: { client_id: 'id.apps', client_secret: 's', redirect_uris: ['http://localhost'] } }))).toEqual({ clientId: 'id.apps', clientSecret: 's' });
    expect(parseClientConfig('{}')).toBeNull();
    expect(parseClientConfig('not json')).toBeNull();
  });
});

describe('without backup set up', () => {
  it('the app works and changes wait in the outbox', () => {
    const s: Shop = makeShop();
    const r = s.api.saveSale(s.sale());
    expect(r.refNumber).toBe('1');
    expect(unsent(s.db)).toBe(outboxTotal(s.db));
  });
});

describe('download from Google Drive', () => {
  it('joins the day sheets of a range into one workbook; a deleted sheet is listed; offline and not connected say so', async () => {
    const { downloadDaySheets } = await import('../src/main/sync/drive-download');
    const ExcelJS = (await import('exceljs')).default;
    const s = makeShop();
    const d = device(s.db, s.ds);
    s.api.saveSale(s.sale({ txnDate: '2026-06-01', dueDate: '2026-06-01' }));
    s.api.saveSale(s.sale({ txnDate: '2026-06-02', dueDate: '2026-06-02' }));
    s.api.saveSale(s.sale({ txnDate: '2026-07-01', dueDate: '2026-07-01' }));
    await d.engine.syncOnce();

    const r = await downloadDaySheets(s.db, d.api, '2026-06-01', '2026-06-30');
    expect(r.days).toEqual(['2026-06-01', '2026-06-02']);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.data as never);
    const sales = wb.getWorksheet('Sales')!;
    expect(sales.getRow(1).getCell(1).value).toBe('Day');
    expect(sales.rowCount).toBe(3); // header + one sale per day
    expect(sales.getRow(2).getCell(1).value).toBe('2026-06-01');

    fake.deleteFile(d.store.fileId('daysheet:2026-06-02')!);
    expect((await downloadDaySheets(s.db, d.api, '2026-06-01', '2026-06-30')).missing).toEqual(['2026-06-02']);
    await expect(downloadDaySheets(s.db, d.api, '2030-01-01', '2030-01-31')).rejects.toMatchObject({ code: 'no-sheets' });
    await expect(downloadDaySheets(s.db, null, null, null)).rejects.toMatchObject({ code: 'not-connected' });
    fake.down = true;
    await expect(downloadDaySheets(s.db, d.api, '2026-06-01', '2026-06-30')).rejects.toMatchObject({ code: 'offline' });
    fake.down = false;
  });

  it('a new device name goes to the devices tab on the next push', async () => {
    const s = makeShop();
    const d = device(s.db, s.ds);
    await d.engine.syncOnce();
    d.engine.setDeviceName('Counter PC');
    d.engine['o'].deviceName = undefined; // use the stored name, as the app does
    await d.engine.syncOnce();
    expect(fake.tab(syncSheetId(d), 'devices')[1][1]).toBe('Counter PC');
  });
});

describe('purchases and expenses are backed up and synced', () => {
  it('arrive on the other device with stock and balances worked out there; day sheets list them', async () => {
    const { addExpenseCategory, saveExpense } = await import('../src/db/flows/expenses');
    const s = makeShop();
    const a = device(s.db, s.ds);
    s.api.saveSale(s.sale({ kind: 'purchase', partyId: s.ids.other, refNumber: 'SUP-1', lines: [{ itemId: s.ids.apple, quantityMilli: 4000, unitId: s.ids.pcs, pricePaise: 7000 }] } as never));
    const cat = addExpenseCategory(s.db, s.ds, 'Electricity').id;
    saveExpense(s.db, s.ds, { id: randomUUID(), categoryId: cat, amountPaise: 99_900, paymentTypeId: s.ids.cash, txnDate: TODAY, txnTimeSeconds: 0, description: null });
    await a.engine.syncOnce();
    const b = secondDevice(a);
    await b.engine.syncOnce();
    expect(b.ds.get('items', s.ids.apple)!.stock_qty_milli).toBe(14_000);
    expect(b.ds.get('parties', s.ids.other)!.current_balance_paise).toBe(-28_000);
    expect(b.db.prepare(`SELECT COUNT(*) AS n FROM transactions WHERE txn_type = 'expense'`).get()).toEqual({ n: 1 });
    const other = fake.tab(fake.findFiles(`Test Shop ${TODAY}`)[0].id, 'Other').slice(1).map((r) => r[3]);
    expect(other).toEqual(expect.arrayContaining(['Purchase bill', 'Expense']));
  });
});
