// The phone app's logic in Node: the phone pass (made on the desktop, taken in by the phone),
// the updater (versions, SHA-512, never over an open bill) and the turn-off switch. Test keys
// are made here; no real key, pass or token is used.
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildPhonePass, choosePass, parsePhonePass, phonePassText, type PhonePass } from '../src/shared/phone-pass';
import { compareVersions, downloadMatches, downloadUrl, isNewer, mayInstall, parseLatest, PhoneUpdater, type AndroidLatest, type UpdaterDeps } from '../src/phone/updater';
import { PhoneLicense, rawPublicKey, verifyListAsync, type KeyValue } from '../src/phone/license';
import { PUBLIC_KEY_PEM } from '../src/main/license/public-key';
import { SHOP_LIST_SIG_URL, SHOP_LIST_URL } from '../src/shared/shop-list-core';

// ---------------------------------------------------------------------------- pass

const passFor = (over: Partial<PhonePass> = {}): PhonePass => ({
  kind: 'arsalsoft-phone-pass',
  v: 1,
  shopId: 'shop99',
  shopName: 'Made Up Store',
  spreadsheetId: 'sheet-made-up-0001',
  folderId: 'folder-made-up-0001',
  clientId: 'made-up-client.apps.example',
  clientSecret: 'made-up-secret',
  refreshToken: 'made-up-refresh-token',
  madeAt: '2026-12-19T10:00:00.000Z',
  ...over,
});

describe('phone pass', () => {
  it('the desktop makes one only when it has a shop code, Drive access and the sync sheet', () => {
    const base = {
      shopId: 'shop99', shopName: 'Made Up Store', client: { clientId: 'made-up-client.apps.example', clientSecret: 'made-up-secret' },
      refreshToken: 'made-up-refresh-token', folderId: 'folder-made-up-0001', spreadsheetId: 'sheet-made-up-0001', now: '2026-12-19T10:00:00.000Z',
    };
    const made = buildPhonePass(base);
    expect(made).toEqual({ ok: true, pass: passFor() });
    expect(buildPhonePass({ ...base, shopId: null })).toMatchObject({ ok: false, error: expect.stringContaining('shop code') });
    expect(buildPhonePass({ ...base, refreshToken: null })).toMatchObject({ ok: false, error: expect.stringContaining('Connect Google Drive') });
    expect(buildPhonePass({ ...base, spreadsheetId: null })).toMatchObject({ ok: false, error: expect.stringContaining('first backup') });
  });

  it('reads a pass back and refuses what is not one', () => {
    expect(parsePhonePass(phonePassText(passFor()))).toEqual({ ok: true, pass: passFor() });
    expect(parsePhonePass('not json').ok).toBe(false);
    expect(parsePhonePass(JSON.stringify({ ...passFor(), kind: 'other' })).ok).toBe(false);
    expect(parsePhonePass(JSON.stringify({ ...passFor(), v: 2 }))).toMatchObject({ ok: false, error: expect.stringContaining('newer') });
    expect(parsePhonePass(JSON.stringify({ ...passFor(), shopId: 'Bad Shop!' })).ok).toBe(false);
    expect(parsePhonePass(JSON.stringify({ ...passFor(), refreshToken: '' })).ok).toBe(false);
  });

  it('first open keeps the built-in pass; an update APK (no pass) uses the kept one; a new shop APK replaces it', () => {
    const text = phonePassText(passFor());
    expect(choosePass(text, null)).toEqual({ ok: true, pass: passFor(), keep: true });
    expect(choosePass(null, text)).toEqual({ ok: true, pass: passFor(), keep: false });
    expect(choosePass(text, text)).toEqual({ ok: true, pass: passFor(), keep: false });
    const renewed = phonePassText(passFor({ refreshToken: 'made-up-new-refresh-token' }));
    expect(choosePass(renewed, text)).toMatchObject({ ok: true, keep: true, pass: { refreshToken: 'made-up-new-refresh-token' } });
    expect(choosePass(null, null)).toMatchObject({ ok: false, error: expect.stringContaining('not set up') });
    // another shop's APK never takes over this phone's data
    expect(choosePass(phonePassText(passFor({ shopId: 'shop42', shopName: 'Other Store' })), text)).toMatchObject({ ok: false });
  });
});

// ------------------------------------------------------------------------- updater

const apk = Buffer.from('made-up apk bytes');
const sha = createHash('sha512').update(apk).digest('base64');
const latest = (over: Partial<AndroidLatest> = {}): AndroidLatest => ({ version: '0.2.0', file: 'ArsalSoft-Billing-android-0.2.0.apk', sha512: sha, size: apk.length, notes: null, ...over });

describe('phone updater', () => {
  it('compares versions and reads android-latest.json strictly', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.9.9', '1.0.0')).toBe(-1);
    const l = parseLatest(JSON.stringify(latest()))!;
    expect(l).toMatchObject({ version: '0.2.0', size: apk.length });
    expect(isNewer(l, '0.1.6')).toBe(true);
    expect(isNewer(l, '0.2.0')).toBe(false);
    expect(downloadUrl(l)).toBe('https://github.com/arsalsoft/billing-desktop/releases/download/v0.2.0/ArsalSoft-Billing-android-0.2.0.apk');
    expect(parseLatest(JSON.stringify(latest({ file: 'ArsalSoft-Billing-shop01-0.2.0.apk' })))).toBeNull(); // never a shop APK
    expect(parseLatest(JSON.stringify(latest({ file: 'ArsalSoft-Billing-android-0.3.0.apk' })))).toBeNull();
    expect(parseLatest(JSON.stringify(latest({ sha512: 'abc' })))).toBeNull();
    expect(parseLatest('{')).toBeNull();
  });

  it('a download counts only with the exact SHA-512 and size', () => {
    const l = latest();
    expect(downloadMatches(l, { sha512: sha, size: apk.length })).toBe(true);
    expect(downloadMatches(l, { sha512: createHash('sha512').update('other').digest('base64'), size: apk.length })).toBe(false);
    expect(downloadMatches(l, { sha512: sha, size: apk.length - 1 })).toBe(false);
  });

  const deps = (over: Partial<UpdaterDeps> = {}) => {
    const calls: string[] = [];
    let unsaved = false;
    const d: UpdaterDeps = {
      currentVersion: '0.1.6',
      enabled: true,
      fetchText: async (url) => (calls.push(`get ${url.split('?')[0]}`), { ok: true, status: 200, text: JSON.stringify(latest()) }),
      download: async (url, file) => (calls.push(`download ${url} ${file}`), { path: `/cache/${file}`, sha512: sha, size: apk.length }),
      install: async (path) => (calls.push(`install ${path}`), { started: true, needsPermission: false }),
      unsavedWork: () => unsaved,
      ...over,
    };
    return { d, calls, setUnsaved: (v: boolean) => (unsaved = v) };
  };

  it('newer: downloads, checks, offers Install; never installs over an open bill', async () => {
    const { d, calls, setUnsaved } = deps();
    const u = new PhoneUpdater(d);
    const v = await u.check();
    expect(v).toMatchObject({ phase: 'ready', availableVersion: '0.2.0' });
    expect(calls[0]).toBe('get https://github.com/arsalsoft/billing-desktop/releases/latest/download/android-latest.json');
    expect(calls[1]).toContain('ArsalSoft-Billing-android-0.2.0.apk');
    setUnsaved(true);
    expect(await u.install()).toMatchObject({ ok: false, message: expect.stringContaining('Save or close the open bill') });
    expect(calls.some((c) => c.startsWith('install'))).toBe(false);
    expect(u.status().lastError).toContain('Save or close');
    setUnsaved(false);
    expect(await u.install()).toEqual({ ok: true });
    expect(calls.at(-1)).toBe('install /cache/ArsalSoft-Billing-android-0.2.0.apk');
  });

  it('a damaged download is not offered; same version: nothing; offline: says so; off in the web build', async () => {
    const bad = new PhoneUpdater(deps({ download: async () => ({ path: '/cache/x.apk', sha512: sha, size: 3 }) }).d);
    expect(await bad.check()).toMatchObject({ phase: 'idle', lastError: expect.stringContaining('not complete') });
    expect((await bad.install()).ok).toBe(false);

    const same = deps({ currentVersion: '0.2.0' });
    expect(await new PhoneUpdater(same.d).check()).toMatchObject({ phase: 'idle', availableVersion: null });
    expect(same.calls.some((c) => c.startsWith('download'))).toBe(false);

    const offline = new PhoneUpdater(deps({ fetchText: async () => Promise.reject(new TypeError('Failed to fetch')) }).d);
    expect(await offline.check()).toMatchObject({ phase: 'idle', lastError: 'No internet.' });

    const off = deps({ enabled: false });
    expect(await new PhoneUpdater(off.d).check()).toMatchObject({ phase: 'disabled' });
    expect(off.calls).toEqual([]);
  });

  it('asks for "Install unknown apps" the first time', async () => {
    const u = new PhoneUpdater(deps({ install: async () => ({ started: false, needsPermission: true }) }).d);
    await u.check();
    expect(await u.install()).toMatchObject({ ok: false, message: expect.stringContaining('Install unknown apps') });
  });

  it('never installs while an unsaved bill is open', () => {
    expect(mayInstall(true).ok).toBe(false);
    expect(mayInstall(false).ok).toBe(true);
  });
});

// --------------------------------------------------------------------- turn-off switch

function testKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), privateKey };
}
const listText = (version: number, status: 'active' | 'blocked', phones: 'any' | string[] = 'any') =>
  JSON.stringify({ version, updatedAt: '2026-12-19T10:00:00.000Z', shops: { shop99: { name: 'Made Up Store', status, desktops: ['AAAA-BBBB-CCCC-DDDD'], phones } } }, null, 2) + '\n';
const sigOf = (text: string, key: KeyObject) => sign(null, Buffer.from(text, 'utf8'), key).toString('base64') + '\n';

function memory(): KeyValue & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v) };
}

/** A fake GitHub holding the list files (or offline). */
function server() {
  const s = { text: '', sig: '', offline: false };
  const fetcher = async (url: string) => {
    if (s.offline) throw new TypeError('Failed to fetch');
    const base = url.split('?')[0];
    if (base === SHOP_LIST_URL) return { ok: true, status: 200, text: async () => s.text };
    if (base === SHOP_LIST_SIG_URL) return { ok: true, status: 200, text: async () => s.sig };
    return { ok: false, status: 404, text: async () => '' };
  };
  return { s, fetcher };
}

describe('phone turn-off switch', () => {
  it('reads the raw key from the PEM and checks signatures like the desktop', async () => {
    expect(rawPublicKey(PUBLIC_KEY_PEM)).toHaveLength(32);
    const k = testKeys();
    const text = listText(1, 'active');
    expect(await verifyListAsync(text, sigOf(text, k.privateKey), k.pem)).toBe(true);
    expect(await verifyListAsync(text.replace('active', 'blocked'), sigOf(text, k.privateKey), k.pem)).toBe(false);
    expect(await verifyListAsync(text, sigOf(text, testKeys().privateKey), k.pem)).toBe(false);
    expect(await verifyListAsync(text, 'not a signature', k.pem)).toBe(false);
  });

  it('never verified + offline: connect once. Active: open. Blocked: locked. Unblocked: open again', async () => {
    const k = testKeys();
    const { s, fetcher } = server();
    const storage = memory();
    const make = () => new PhoneLicense({ shopId: 'shop99', shopName: 'Made Up Store', deviceId: () => 'phone-device-1', storage, fetcher, publicKeyPem: k.pem });
    const lic = make();
    s.offline = true;
    expect(await lic.load()).toMatchObject({ unlocked: false, reason: 'connect-once' });
    expect(await lic.check()).toMatchObject({ unlocked: false, reason: 'connect-once' });

    s.offline = false;
    s.text = listText(1, 'active');
    s.sig = sigOf(s.text, k.privateKey);
    expect(await lic.check()).toMatchObject({ unlocked: true, reason: null, source: 'list', listVersion: 1, machineCode: '' });

    s.text = listText(2, 'blocked');
    s.sig = sigOf(s.text, k.privateKey);
    expect(await lic.check()).toMatchObject({ unlocked: false, reason: 'blocked', shopName: 'Made Up Store' });

    // offline for months: the last verified list still decides, after a restart too
    s.offline = true;
    const restarted = make();
    expect(await restarted.load()).toMatchObject({ unlocked: false, reason: 'blocked' });
    s.offline = false;
    s.text = listText(3, 'active');
    s.sig = sigOf(s.text, k.privateKey);
    expect(await restarted.check()).toMatchObject({ unlocked: true });
  });

  it('ignores unsigned, foreign-signed and older lists, and a changed kept copy', async () => {
    const k = testKeys();
    const { s, fetcher } = server();
    const storage = memory();
    const lic = new PhoneLicense({ shopId: 'shop99', shopName: 'Made Up Store', deviceId: () => 'phone-device-1', storage, fetcher, publicKeyPem: k.pem });
    s.text = listText(5, 'blocked');
    s.sig = sigOf(s.text, k.privateKey);
    await lic.check();
    expect(lic.view.reason).toBe('blocked');

    s.text = listText(6, 'active');
    s.sig = '';
    expect((await lic.check()).unlocked).toBe(false); // unsigned
    s.sig = sigOf(s.text, testKeys().privateKey);
    expect((await lic.check()).unlocked).toBe(false); // someone else's key
    s.text = listText(4, 'active');
    s.sig = sigOf(s.text, k.privateKey);
    expect((await lic.check()).unlocked).toBe(false); // older than one seen

    // the kept copy changed by hand on the phone: not trusted
    const kept = JSON.parse(storage.data.get('shop-list')!) as { text: string };
    kept.text = kept.text.replace('blocked', 'active');
    storage.data.set('shop-list', JSON.stringify(kept));
    const again = new PhoneLicense({ shopId: 'shop99', shopName: 'Made Up Store', deviceId: () => 'phone-device-1', storage, fetcher: async () => Promise.reject(new TypeError('offline')), publicKeyPem: k.pem });
    expect(await again.load()).toMatchObject({ unlocked: false, reason: 'connect-once' });
  });

  it('phones "any" lets every phone in; a list of phones lets only those in; an unknown shop stays shut', async () => {
    const k = testKeys();
    const { s, fetcher } = server();
    const lic = (shopId: string, device: string) => new PhoneLicense({ shopId, shopName: 'x', deviceId: () => device, storage: memory(), fetcher, publicKeyPem: k.pem });
    s.text = listText(1, 'active', ['phone-device-1']);
    s.sig = sigOf(s.text, k.privateKey);
    expect((await lic('shop99', 'phone-device-1').check()).unlocked).toBe(true);
    expect(await lic('shop99', 'phone-device-2').check()).toMatchObject({ unlocked: false, reason: 'not-allowed' });
    expect(await lic('shop42', 'phone-device-1').check()).toMatchObject({ unlocked: false, reason: 'unknown-shop' });
  });
});

describe('phone testing mode', () => {
  it('follows the shop list: live without a mode, testing, still testing offline after a restart, live again', async () => {
    const k = testKeys();
    const { s, fetcher } = server();
    const storage = memory();
    const make = () => new PhoneLicense({ shopId: 'shop99', shopName: 'Made Up Store', deviceId: () => 'phone-device-1', storage, fetcher, publicKeyPem: k.pem });
    const publish = (version: number, mode?: 'testing' | 'live') => {
      const l = JSON.parse(listText(version, 'active')) as { shops: { shop99: { mode?: string } } };
      if (mode) l.shops.shop99.mode = mode;
      s.text = JSON.stringify(l);
      s.sig = sigOf(s.text, k.privateKey);
    };
    const lic = make();
    let changes = 0;
    lic.onChanged(() => changes++);
    publish(1);
    expect(await lic.check()).toMatchObject({ unlocked: true, mode: 'live' });
    const before = changes;
    publish(2, 'testing');
    expect(await lic.check()).toMatchObject({ unlocked: true, mode: 'testing' });
    expect(changes).toBeGreaterThan(before); // the screen is told
    s.offline = true;
    const restarted = make();
    expect(await restarted.load()).toMatchObject({ unlocked: true, mode: 'testing' });
    s.offline = false;
    publish(3, 'live');
    expect(await restarted.check()).toMatchObject({ unlocked: true, mode: 'live' });
  });
});

describe('desktop-only actions', () => {
  it('the phone has no download, printing, PDF / share, reminders, computer-only settings or key hints; the desktop has them all', async () => {
    const { capabilitiesFor } = await import('../src/renderer/src/platform');
    const desktop = capabilitiesFor(false);
    const phone = capabilitiesFor(true);
    expect(Object.values(desktop).every((v) => v === true)).toBe(true);
    expect(Object.values(phone).every((v) => v === false)).toBe(true);
    expect(Object.keys(phone).sort()).toEqual(['computerSettings', 'download', 'keyHints', 'mouse', 'pdfShare', 'print', 'reminders']);
  });

  it('screens ask the capability list (CAN), never the platform itself', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dirs = ['src/renderer/src/screens', 'src/renderer/src/components'];
    const offenders = dirs.flatMap((d) =>
      readdirSync(d).filter((f) => f.endsWith('.tsx') && /\bIS_PHONE\b/.test(readFileSync(join(d, f), 'utf8'))).map((f) => `${d}/${f}`),
    );
    expect(offenders).toEqual([]);
  });

  it('no key hint is written straight into a box or tooltip (they go through withKeys / keyHint / Kbd)', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dirs = ['src/renderer/src/screens', 'src/renderer/src/components'];
    const hint = /(placeholder|title)="[^"]*(\((Ctrl|Alt|Shift|F\d)|Double-click|Ctrl\+|Alt\+)/;
    const offenders = dirs.flatMap((d) =>
      readdirSync(d)
        .filter((f) => f.endsWith('.tsx'))
        .flatMap((f) => readFileSync(join(d, f), 'utf8').split('\n').filter((l) => hint.test(l)).map((l) => `${d}/${f}: ${l.trim()}`)),
    );
    expect(offenders).toEqual([]);
  });
});

describe('phone start', () => {
  it('marks the page as the phone first, so the capability list is right whenever it is read', async () => {
    const { readFileSync } = await import('node:fs');
    const main = readFileSync('src/phone/main.tsx', 'utf8');
    const mark = main.indexOf("document.documentElement.classList.add('phone')");
    expect(mark).toBeGreaterThan(0);
    for (const later of ['startTouch()', "import('../renderer/src/ui')", "import('../renderer/src/App')"]) expect(main.indexOf(later)).toBeGreaterThan(mark);
    expect(readFileSync('src/renderer/src/platform.ts', 'utf8')).toContain("classList.contains('phone')");
  });
});

describe('phone taps', () => {
  const tap = { moved: 2, ms: 120, scrolled: false, onControl: false, cardList: false, wasSelected: false };
  it('one tap opens a row in a list without a card (Bills, Records, Documents, statements)', async () => {
    const { rowTap } = await import('../src/phone/touch');
    expect(rowTap(tap)).toBe('open');
    expect(rowTap({ ...tap, wasSelected: true })).toBe('open');
  });
  it('a list with a card (Parties, Items): the first tap selects and shows the card, a tap on the selected row opens', async () => {
    const { rowTap } = await import('../src/phone/touch');
    expect(rowTap({ ...tap, cardList: true })).toBe('select-show-card');
    expect(rowTap({ ...tap, cardList: true, wasSelected: true })).toBe('open');
  });
  it('the end of a swipe, a scroll or a long press opens nothing; a button in a row does its own thing', async () => {
    const { rowTap, TAP_SLOP_PX, TAP_MAX_MS } = await import('../src/phone/touch');
    expect(rowTap({ ...tap, moved: TAP_SLOP_PX + 1 })).toBe('nothing');
    expect(rowTap({ ...tap, scrolled: true })).toBe('nothing');
    expect(rowTap({ ...tap, cardList: true, wasSelected: true, scrolled: true })).toBe('nothing');
    expect(rowTap({ ...tap, ms: TAP_MAX_MS + 1 })).toBe('nothing');
    expect(rowTap({ ...tap, onControl: true })).toBe('select');
  });
});
