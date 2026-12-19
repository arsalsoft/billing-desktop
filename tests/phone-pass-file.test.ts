// The phone pass made by itself (src/main/sync/phone-pass-file.ts) and the owner-only requests
// of Settings > Phones (src/main/phones-ipc.ts). Fake Google only; made-up shop codes and client.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DataService } from '../src/db/data-service';
import { openDatabase } from '../src/db/open';
import { SyncEngine } from '../src/main/sync/engine';
import { GoogleApi, endpointsAt } from '../src/main/sync/google-api';
import { DriveLayout } from '../src/main/sync/layout';
import { TokenManager } from '../src/main/sync/oauth';
import { PhonePassKeeper, phonePassFileName, type PhonePassInputs } from '../src/main/sync/phone-pass-file';
import { SyncStore } from '../src/main/sync/sync-store';
import { phonesHandlers } from '../src/main/phones-ipc';
import { OWNER_ONLY_MESSAGE, type Session } from '../src/main/permissions';
import { parsePhonePass } from '../src/shared/phone-pass';
import { FakeGoogle } from './fake-google';

const CLIENT = { clientId: 'made-up-client.apps.example', clientSecret: 'made-up-secret' };
let fake: FakeGoogle;
let dir: string;

beforeEach(async () => {
  fake = await new FakeGoogle().start();
  dir = join(mkdtempSync(join(tmpdir(), 'pass-')), 'phone-pass');
});
afterEach(async () => {
  await fake.stop();
  rmSync(join(dir, '..'), { recursive: true, force: true });
});

/** A desktop with Drive: the engine makes the folder and Sync sheet on its first upload. */
function desktop() {
  const db = openDatabase(':memory:');
  const ds = new DataService(db);
  ds.insert('units', { name: 'Pieces', short_name: 'pcs' });
  const store = new SyncStore(db);
  const state = { shopId: 'shop99' as string | null, refreshToken: fake.issueRefreshToken() as string | null };
  const endpoints = endpointsAt(fake.base);
  const tokens = new TokenManager({ fetch: (u, i) => fetch(u, i), endpoints, client: CLIENT, refreshToken: state.refreshToken! });
  const api = new GoogleApi({ endpoints, tokens, sleep: async () => undefined, random: () => 0 });
  const engine = new SyncEngine({ db, ds, api, store, layout: new DriveLayout(api, store, () => 'Made Up Store'), deviceName: 'Shop laptop' });
  const inputs = (): PhonePassInputs => ({
    shopId: state.shopId,
    shopName: 'Made Up Store',
    client: state.refreshToken ? CLIENT : null,
    refreshToken: state.refreshToken,
    folderId: store.fileId('root'),
    spreadsheetId: store.fileId('sync_sheet'),
  });
  let clock = Date.parse('2026-12-19T10:00:00.000Z');
  const keeper = () => new PhonePassKeeper({ dir, inputs, now: () => new Date((clock += 60_000)) });
  return { store, engine, state, keeper };
}

const passFiles = () => (existsSync(dir) ? readdirSync(dir) : []);
const readPass = (shopId = 'shop99') => {
  const r = parsePhonePass(readFileSync(join(dir, phonePassFileName(shopId)), 'utf8'));
  if (!r.ok) throw new Error(r.error);
  return r.pass;
};

describe('phone pass made by itself', () => {
  it('appears after Drive is connected and the first upload made the folder and Sync sheet; a whole, valid pass', async () => {
    const d = desktop();
    const k = d.keeper();
    expect(k.update()).toBe('none'); // connected, but no Drive folder yet
    expect(k.status()).toEqual({ ready: false, madeAt: null });
    await d.engine.syncOnce();
    expect(k.update()).toBe('written');
    expect(passFiles()).toEqual(['shop99-phone-pass.json']);
    const pass = readPass();
    expect(pass).toMatchObject({
      shopId: 'shop99',
      shopName: 'Made Up Store',
      folderId: d.store.fileId('root'),
      spreadsheetId: d.store.fileId('sync_sheet'),
      clientId: CLIENT.clientId,
      refreshToken: d.state.refreshToken,
    });
    expect(k.status()).toEqual({ ready: true, madeAt: pass.madeAt });
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'shop99-phone-pass.json')).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
  });

  it('is not written again when nothing changed: more rounds, or the app started again', async () => {
    const d = desktop();
    await d.engine.syncOnce();
    expect(d.keeper().update()).toBe('written');
    const before = readFileSync(join(dir, 'shop99-phone-pass.json'), 'utf8');
    const mtime = statSync(join(dir, 'shop99-phone-pass.json')).mtimeMs;
    const k = d.keeper(); // a new start
    await d.engine.syncOnce();
    expect(k.update()).toBe('unchanged');
    expect(k.update()).toBe('unchanged');
    expect(readFileSync(join(dir, 'shop99-phone-pass.json'), 'utf8')).toBe(before);
    expect(statSync(join(dir, 'shop99-phone-pass.json')).mtimeMs).toBe(mtime);
  });

  it('is written again on a new refresh token, a new Drive folder or another shop code', async () => {
    const d = desktop();
    await d.engine.syncOnce();
    const k = d.keeper();
    k.update();
    const first = readPass();

    d.state.refreshToken = fake.issueRefreshToken(); // Drive connected again
    expect(k.update()).toBe('written');
    const second = readPass();
    expect(second.refreshToken).toBe(d.state.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.madeAt > first.madeAt).toBe(true);

    d.store.setFileId('root', 'made-up-folder-0002'); // a new Drive folder
    expect(k.update()).toBe('written');
    expect(readPass().folderId).toBe('made-up-folder-0002');

    d.state.shopId = 'shop42'; // the shop code changed: the old file goes
    expect(k.update()).toBe('written');
    expect(passFiles()).toEqual(['shop42-phone-pass.json']);
    expect(readPass('shop42').shopId).toBe('shop42');
  });

  it('is deleted when Drive is disconnected, and comes back on the next connect', async () => {
    const d = desktop();
    await d.engine.syncOnce();
    const k = d.keeper();
    k.update();
    d.state.refreshToken = null;
    d.store.forgetDrive();
    expect(k.update()).toBe('removed');
    expect(passFiles()).toEqual([]);
    expect(k.status()).toEqual({ ready: false, madeAt: null });
    expect(k.update()).toBe('none');

    d.state.refreshToken = fake.issueRefreshToken();
    await d.engine.syncOnce();
    expect(k.update()).toBe('written');
  });
});

describe('Settings > Phones requests', () => {
  const owner: Session = { id: 'u1', name: 'Owner', role: 'owner' };
  const salesman: Session = { id: 'u2', name: 'Bilal', role: 'salesman' };

  async function handlers(session: Session | null, locked: string | null = null) {
    const d = desktop();
    await d.engine.syncOnce();
    const k = d.keeper();
    k.update();
    const target = join(dir, '..', 'copy.json');
    const h = phonesHandlers({
      locked: () => locked,
      session: () => session,
      backup: () => ({ phonePass: () => k.make(), phonePassStatus: () => k.status() }),
      pickTarget: async () => target,
    });
    return { h, d, target };
  }

  it('a salesman gets neither the status nor a copy; nothing is written for him', async () => {
    const { h, d, target } = await handlers(salesman);
    for (const reply of [await h['phones:passStatus'](), await h['phones:makePass']()]) {
      expect(reply).toEqual({ ok: false, error: OWNER_ONLY_MESSAGE });
      expect(JSON.stringify(reply)).not.toContain(d.state.refreshToken!);
    }
    expect(existsSync(target)).toBe(false);
  });

  it('a locked computer gets nothing either', async () => {
    const { h } = await handlers(owner, 'This computer is not activated.');
    expect(await h['phones:passStatus']()).toEqual({ ok: false, error: 'This computer is not activated.' });
    expect((await h['phones:makePass']()).ok).toBe(false);
  });

  it('the owner sees only ready / made, never the pass; "Save a copy…" writes it where he picked', async () => {
    for (const who of [owner, null]) {
      const { h, d, target } = await handlers(who);
      const status = await h['phones:passStatus']();
      expect(status).toEqual({ ok: true, status: { ready: true, madeAt: readPass().madeAt } });
      expect(JSON.stringify(status)).not.toContain(d.state.refreshToken!);
      expect(JSON.stringify(status)).not.toContain(CLIENT.clientSecret);
      const saved = await h['phones:makePass']();
      expect(saved).toEqual({ ok: true, path: target });
      expect(JSON.stringify(saved)).not.toContain(d.state.refreshToken!);
      expect(parsePhonePass(readFileSync(target, 'utf8')).ok).toBe(true);
      rmSync(target);
    }
  });

  it('no other request of the desktop reaches the pass', () => {
    const src = (f: string) => readFileSync(f, 'utf8');
    const main = readdirSync('src/main', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => `src/main/${f.replaceAll('\\', '/')}`); // Windows lists src\main\...
    // only the Phones requests ask the backup service for the pass, and only the service holds the keeper
    expect(main.filter((f) => /\.phonePass\(|phonePassStatus\(/.test(src(f))).sort()).toEqual(['src/main/phones-ipc.ts', 'src/main/sync/service.ts']);
    expect(main.filter((f) => /new PhonePassKeeper/.test(src(f)))).toEqual(['src/main/sync/service.ts']);
    expect(main.filter((f) => /PHONE_PASS_FOLDER|phone-pass\//.test(src(f))).sort()).toEqual(['src/main/sync/phone-pass-file.ts', 'src/main/sync/service.ts']);
    // the preload offers only the two Phones requests
    expect(src('src/preload/index.ts').match(/'phones:[a-zA-Z]+'/g)?.sort()).toEqual(["'phones:makePass'", "'phones:passStatus'"]);
  });
});
