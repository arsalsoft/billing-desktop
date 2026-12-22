// The phone's data worker: the shop database (SQLite WebAssembly, kept in the app's private
// storage through OPFS "SAH pool") and the same data service, api and Google sync engine as the
// desktop. The screen talks to it by messages (./protocol.ts), as the desktop screen talks to its
// main process.
/// <reference lib="webworker" />
import sqlite3InitModule, { type SAHPoolUtil } from '@sqlite.org/sqlite-wasm';
import { createApi } from '../db/api';
import { MIGRATIONS, devicePrefix } from '../db/core';
import { DataService } from '../db/data-service';
import { FlowError } from '../db/flows/common';
import { checkPin, listUsers, loginRequired } from '../db/flows/users';
import { prepareWasm } from '../db/wasm-sqlite';
import { checkCall, forSalesman, type Session } from '../main/permissions';
import { SyncEngine } from '../main/sync/engine';
import { endpointsAt, GOOGLE_ENDPOINTS, GoogleApi, type FetchLike } from '../main/sync/google-api';
import { DriveLayout } from '../main/sync/layout';
import { SyncStore } from '../main/sync/sync-store';
import { TokenManager } from '../main/sync/tokens';
import { isoDate } from '../shared/format';
import type { PhonePass } from '../shared/phone-pass';
import type { ShopMode } from '../shared/shop-list-core';
import type { Db } from '../db/core';
import type { FetchAnswer, FetchAsk, PhoneSyncStatus, Reply, Request, WorkerInfo } from './protocol';

const DB_FILE = '/shop.sqlite3';
const SAFETY_PREFIX = '/before-update-v';
/** Testing mode: a copy of the shop's data to practise on, and the last one put aside. */
const TEST_FILE = '/testing.sqlite3';
const OLD_TEST_FILE = '/testing-old.sqlite3';

declare const self: DedicatedWorkerGlobalScope;

let db: Db | null = null;
let ds: DataService | null = null;
let api: ReturnType<typeof createApi> | null = null;
let store: SyncStore | null = null;
let engine: SyncEngine | null = null;
let session: Session | null = null;
let info: WorkerInfo | null = null;
let sqlite: Awaited<ReturnType<typeof sqlite3InitModule>> | null = null;
let files: SAHPoolUtil | null = null;

interface OpenData {
  db: Db;
  ds: DataService;
  api: ReturnType<typeof createApi>;
}
let mode: ShopMode = 'live';
let testing: Promise<OpenData> | null = null;

// ------------------------------------------------------------------ fetch through the screen

let nextFetch = 1;
const waitingFetch = new Map<number, (a: FetchAnswer) => void>();

const screenFetch: FetchLike = (url, init) =>
  new Promise<Response>((resolve, reject) => {
    const fetchId = nextFetch++;
    waitingFetch.set(fetchId, (a) => {
      if (a.failed) return reject(new TypeError(a.failed)); // read as "offline" by the sync code
      const empty = a.status === 204 || a.status === 205 || a.status === 304;
      resolve(new Response(empty ? null : a.body, { status: a.status }));
    });
    const ask: FetchAsk = { fetchId, url, init };
    self.postMessage({ fetch: ask });
  });

// ------------------------------------------------------------------------- database

/** Opens the shop database; before a newer app changes it, a safety copy is kept (the last one only). */
async function openShop(pool: SAHPoolUtil, sqlite3: Awaited<ReturnType<typeof sqlite3InitModule>>, seed?: ArrayBuffer): Promise<{ db: Db; safetyCopy: string | null }> {
  if (seed && !pool.getFileNames().includes(DB_FILE)) await pool.importDb(DB_FILE, seed);
  let safetyCopy: string | null = null;
  if (pool.getFileNames().includes(DB_FILE)) {
    const probe = new pool.OpfsSAHPoolDb(DB_FILE);
    const version = Number(probe.selectValue('PRAGMA user_version') ?? 0);
    probe.close();
    if (version > 0 && version < MIGRATIONS.length) {
      for (const f of pool.getFileNames()) if (f.startsWith(SAFETY_PREFIX)) pool.unlink(f);
      safetyCopy = `${SAFETY_PREFIX}${version}.sqlite3`;
      await pool.importDb(safetyCopy, pool.exportFile(DB_FILE));
    }
  }
  return { db: prepareWasm(sqlite3, new pool.OpfsSAHPoolDb(DB_FILE), DB_FILE), safetyCopy };
}

// -------------------------------------------------------------------- testing mode
//
// The shop's own data stays open and keeps reading the shop's changes from Drive; the screens
// work on the testing copy. The engine only ever sees the shop's own data, so nothing entered
// while testing is sent.

/** The testing copy; made from the shop's data as it is now if testing is only starting. */
async function openTesting(): Promise<OpenData> {
  if (!files || !sqlite) throw new Error('Not started.');
  if (!files.getFileNames().includes(TEST_FILE)) await files.importDb(TEST_FILE, files.exportFile(DB_FILE));
  const d = prepareWasm(sqlite, new files.OpfsSAHPoolDb(TEST_FILE), TEST_FILE);
  const s = new DataService(d);
  return { db: d, ds: s, api: createApi(d, s) };
}

/** Testing is over: the copy is put aside (only the last one is kept). */
async function endTesting(): Promise<void> {
  const open = testing;
  testing = null;
  if (open) await open.then((o) => o.db.close()).catch(() => undefined);
  if (!files?.getFileNames().includes(TEST_FILE)) return;
  if (files.getFileNames().includes(OLD_TEST_FILE)) files.unlink(OLD_TEST_FILE);
  await files.importDb(OLD_TEST_FILE, files.exportFile(TEST_FILE));
  files.unlink(TEST_FILE);
}

/** The shop's history has been read from Drive once (before that no screen of the shop opens). */
const hasShopData = () => !!store?.get('last_read_at');
const isTesting = () => mode === 'testing' && hasShopData();

/** The data the screens work on. */
function shopData(): OpenData | Promise<OpenData> {
  if (!db || !ds || !api) throw new Error('Not started.');
  if (!isTesting()) return { db, ds, api };
  if (!testing) {
    testing = openTesting();
    testing.catch(() => (testing = null)); // tried again at the next request; never the shop's own data instead
  }
  return testing;
}

async function setMode(next: ShopMode): Promise<void> {
  if (next !== mode) session = null;
  mode = next;
  if (next === 'live') await endTesting();
}

/** The pass's Drive files are this phone's sync files. A pass for other files starts the link over. */
function linkDrive(s: SyncStore, d: Db, pass: PhonePass): void {
  const known = s.fileId('sync_sheet');
  if (known && known !== pass.spreadsheetId) {
    s.forgetDrive();
    d.prepare(`UPDATE sync_outbox SET sent_at = NULL, day_sheet_at = NULL, attempts = 0, last_error = NULL`).run();
  }
  s.setFileId('root', pass.folderId);
  s.setFileId('sync_sheet', pass.spreadsheetId);
}

async function init(pass: PhonePass, dev?: { googleBase?: string; seed?: ArrayBuffer }): Promise<WorkerInfo> {
  if (info) return info;
  const sqlite3 = await sqlite3InitModule();
  let pool: SAHPoolUtil;
  try {
    pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'arsalsoft-billing', initialCapacity: 8 });
  } catch {
    throw new Error('This phone cannot keep the shop data. Update "Android System WebView" from the Play Store, then open the app again.');
  }
  sqlite = sqlite3;
  files = pool;
  const opened = await openShop(pool, sqlite3, dev?.seed);
  db = opened.db;
  ds = new DataService(db);
  api = createApi(db, ds);
  store = new SyncStore(db);
  linkDrive(store, db, pass);
  if (!store.get('device_name')) store.set('device_name', `Phone ${ds.deviceId.slice(0, 4).toUpperCase()}`);

  const endpoints = dev?.googleBase ? endpointsAt(dev.googleBase) : GOOGLE_ENDPOINTS;
  const tokens = new TokenManager({ fetch: screenFetch, endpoints, client: { clientId: pass.clientId, clientSecret: pass.clientSecret }, refreshToken: pass.refreshToken });
  const gapi = new GoogleApi({ endpoints, tokens, fetch: screenFetch });
  const s = store;
  const layout = new DriveLayout(gapi, s, () => pass.shopName);
  engine = new SyncEngine({
    db,
    ds,
    api: gapi,
    store: s,
    layout,
    kind: 'phone',
    deviceName: () => s.get('device_name') ?? 'Phone',
    onStatus: () => self.postMessage({ event: 'status' }),
    log: (m) => console.warn(m),
  });
  ds.onOutboxWrite(() => engine?.kick());
  // started by the screen once ArsalSoft's list lets this phone in (op sync / start)
  info = { deviceId: ds.deviceId, dbFile: DB_FILE, safetyCopy: opened.safetyCopy };
  return info;
}

// ------------------------------------------------------------------------- answers

function syncStatus(): PhoneSyncStatus {
  if (!engine || !store || !db) throw new Error('Not started.');
  const base = engine.status({ configured: true, connected: true, email: null });
  return {
    ...base,
    ...(isTesting() ? { state: 'testing' as const, waiting: 0, daySheetsWaiting: 0, conflicts: 0 } : {}),
    deviceName: store.get('device_name') ?? 'Phone',
    registered: engine.registered,
    ready: engine.registered && !!store.get('last_read_at'),
    progress: engine.progress,
    billPrefix: devicePrefix(db),
  };
}

const currentSession = (d: Db): Session | null => (loginRequired(d) ? session : null);

async function call(method: string, args: unknown[]): Promise<unknown> {
  const { db: shop, ds: data, api: calls } = await shopData();
  if (loginRequired(shop) && !session) throw new FlowError('Log in with your PIN first.');
  const fn = (calls as unknown as Record<string, (...a: unknown[]) => unknown>)[method];
  if (typeof fn !== 'function') throw new Error(`Unknown request: ${method}`);
  const who = currentSession(shop);
  const denied = checkCall(method, args, who, {
    today: isoDate(),
    entryDate: (id) => (shop.prepare(`SELECT txn_date FROM transactions WHERE id = ?`).get(id) as { txn_date: string } | undefined)?.txn_date ?? null,
  });
  if (denied) throw new FlowError(denied);
  data.actor = who ? { id: who.id, name: who.name } : null;
  const value = fn(...args);
  return who?.role === 'salesman' ? forSalesman(method, value) : value;
}

async function answer(r: Request): Promise<unknown> {
  switch (r.op) {
    case 'init':
      return init(r.pass, r.dev);
    case 'call':
      return call(r.method, r.args);
    case 'auth': {
      const { db: shop } = await shopData();
      if (r.action === 'status') {
        return {
          required: loginRequired(shop),
          user: currentSession(shop),
          users: listUsers(shop).filter((u) => u.active).map(({ id, name, role }) => ({ id, name, role })),
        };
      }
      if (r.action === 'logout') {
        session = null;
        return { ok: true };
      }
      const u = checkPin(shop, r.userId, r.pin);
      if (!u) return { ok: false, error: 'Wrong PIN.' };
      session = { id: u.id, name: u.name, role: u.role };
      return { ok: true, user: session };
    }
    case 'sync':
      if (!engine || !store) throw new Error('Not started.');
      if (r.action === 'status') return syncStatus();
      if (r.action === 'now') {
        await engine.syncOnce();
        return syncStatus();
      }
      if (r.action === 'kick') {
        engine.kick(300);
        return null;
      }
      if (r.action === 'start') {
        engine.start();
        return null;
      }
      if (r.action === 'stop') {
        engine.stop();
        return null;
      }
      if (r.action === 'conflicts') {
        return db!
          .prepare(
            `SELECT id, table_name AS tableName, row_id AS rowId, kept_device_id AS keptDeviceId, kept_version AS keptVersion,
                    lost_device_id AS lostDeviceId, lost_version AS lostVersion, lost_payload AS lostPayload, created_at AS createdAt
             FROM sync_conflicts WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 200`,
          )
          .all();
      }
      if (r.action === 'setDeviceName') {
        const n = String(r.name ?? '').trim().slice(0, 60);
        if (!n) throw new FlowError('Enter a name for this phone.');
        engine.setDeviceName(n);
        engine.kick(200);
        return syncStatus();
      }
      throw new Error('Unknown sync request.');
    case 'mode':
      await setMode(r.mode);
      return null;
    case 'hasUnsentWork':
      return db ? (db.prepare(`SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NULL`).get() as { n: number }).n : 0;
  }
}

self.onmessage = async (e: MessageEvent<{ id?: number; req?: Request; fetchAnswer?: FetchAnswer }>) => {
  const m = e.data;
  if (m.fetchAnswer) {
    const done = waitingFetch.get(m.fetchAnswer.fetchId);
    waitingFetch.delete(m.fetchAnswer.fetchId);
    done?.(m.fetchAnswer);
    return;
  }
  if (m.id === undefined || !m.req) return;
  let reply: Reply;
  try {
    reply = { id: m.id, ok: true, value: await answer(m.req) };
  } catch (err) {
    if (!(err instanceof FlowError)) console.error(err);
    reply = { id: m.id, ok: false, error: (err as Error).message };
  }
  self.postMessage({ reply });
};
