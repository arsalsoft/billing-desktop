import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPair, makeLicense } from '../tools/license/lib.mjs';
import { addShop, allowDesktop, blockShop, disallowDesktop, EMPTY_LIST, listText, setMode, signList, unblockShop, verifyListText, type ToolList } from '../tools/license/shops-lib.mjs';
import { LicenseManager } from '../src/main/license/manager';
import { afterCheck, decideFromList, parseShopList, readSignedList, scheduleChecks, SHOP_LIST_EVERY_MS, type Fetcher } from '../src/main/license/shop-list';
import { tempDir } from './helpers';
import { PUBLIC_KEY_PEM } from '../src/main/license/public-key';

const pair = generateKeyPair();
const stranger = generateKeyPair();
const LAPTOP = '4CC0-DBD6-D47C-F5C8';
const OTHER = '1111-2222-3333-4444';

let dir: string;
let cleanup: () => void;
beforeEach(() => ({ dir, cleanup } = tempDir()));
afterEach(() => cleanup());

/** A shop list with shop01 (the laptop), signed with the test key; edit lets a test change it. */
const baseList = (): ToolList => allowDesktop(addShop({ ...EMPTY_LIST, shops: {} }, 'shop01', 'Shop 01'), 'shop01', LAPTOP);
let served: { text: string; sig: string } | null;
let online: boolean;
const publish = (list: ToolList, privatePem = pair.privatePem) => {
  const s = signList(list, privatePem);
  served = { text: s.text, sig: s.sig };
  return s.list;
};
const fetcher: Fetcher = async (url) => {
  if (!online) throw new Error('offline');
  if (!served) return { ok: false, status: 404, text: async () => '' };
  return { ok: true, status: 200, text: async () => (url.includes('.sig') ? served!.sig : served!.text) };
};
const manager = (over: Partial<ConstructorParameters<typeof LicenseManager>[0]> = {}) =>
  new LicenseManager({
    dir: join(dir, 'license'),
    publicKeyPem: pair.publicPem,
    readMachineParts: async () => ({ machineGuid: null, uuid: null, serial: null, computerName: 'x' }) as never,
    machineCodeOverride: LAPTOP,
    listFetcher: fetcher,
    shopFile: join(dir, 'shop.json'),
    ...over,
  });
const oldKey = () =>
  writeFileSync(join(dir, 'license', 'activation.key'), makeLicense({ privatePem: pair.privatePem, shopId: 'shop01', shopName: 'Shop 01', machine: LAPTOP }));

beforeEach(() => {
  served = null;
  online = true;
});

describe('the shop list decides (no keys to type)', () => {
  it('active shop with this computer listed: open', async () => {
    publish(baseList());
    const m = manager();
    await m.init();
    expect(m.status).toMatchObject({ unlocked: false, reason: 'connect-once' }); // nothing verified yet
    const s = await m.checkShopList();
    expect(s).toMatchObject({ unlocked: true, source: 'list', shopId: 'shop01', shopName: 'Shop 01', listVersion: 1 });
  });

  it('blocked: locked; unblocked: open again at the next check', async () => {
    const list = publish(baseList());
    const m = manager();
    await m.init();
    await m.checkShopList();
    publish(blockShop(list, 'shop01'));
    expect(await m.checkShopList()).toMatchObject({ unlocked: false, reason: 'blocked', shopId: 'shop01' });
    publish(unblockShop(blockShop(list, 'shop01'), 'shop01'));
    // signList bumps the version from the list given; publish a newer one
    const newer = signList({ ...unblockShop(list, 'shop01'), version: 10 }, pair.privatePem);
    served = { text: newer.text, sig: newer.sig };
    expect(await m.checkShopList()).toMatchObject({ unlocked: true });
  });

  it('a computer not listed: locked with its machine code and shop code; opens by itself once ArsalSoft adds it', async () => {
    let list = publish(baseList());
    const m = manager({ machineCodeOverride: OTHER });
    await m.init();
    m.setShopCode('shop01');
    expect(await m.checkShopList()).toMatchObject({ unlocked: false, reason: 'not-allowed', machineCode: OTHER, shopId: 'shop01' });
    list = publish(allowDesktop(list, 'shop01', OTHER));
    expect(await m.checkShopList()).toMatchObject({ unlocked: true, shopId: 'shop01' });
    // taken off again
    publish(disallowDesktop(list, 'shop01', OTHER));
    expect(await m.checkShopList()).toMatchObject({ unlocked: false, reason: 'not-allowed' });
  });

  it('a listed computer needs no shop code; an unknown shop code says so', async () => {
    publish(baseList());
    const m = manager();
    await m.init();
    expect(await m.checkShopList()).toMatchObject({ unlocked: true, shopId: 'shop01' }); // found by its machine code
    const n = manager({ machineCodeOverride: OTHER });
    await n.init();
    n.setShopCode('shop99');
    expect(await n.checkShopList()).toMatchObject({ unlocked: false, reason: 'unknown-shop' });
    expect(() => n.setShopCode('no spaces!')).toThrow(/shop code/);
  });

  it('a list that is unsigned, signed by someone else, changed after signing, or broken is ignored', async () => {
    const m = manager();
    await m.init();
    served = { text: listText(baseList()), sig: '' };
    expect(await m.checkShopList()).toMatchObject({ unlocked: false, reason: 'connect-once' });
    publish(baseList(), stranger.privatePem);
    expect(await m.checkShopList()).toMatchObject({ unlocked: false, reason: 'connect-once' });
    const good = signList(baseList(), pair.privatePem);
    served = { text: good.text.replace('"active"', '"active" '), sig: good.sig };
    expect(await m.checkShopList()).toMatchObject({ unlocked: false });
    // and a file on disk changed by hand is not trusted either
    served = { text: good.text, sig: good.sig };
    await m.checkShopList();
    expect(m.status.unlocked).toBe(true);
    const stateFile = join(dir, 'license', 'license-state.json');
    const st = JSON.parse(readFileSync(stateFile, 'utf8'));
    writeFileSync(stateFile, JSON.stringify({ ...st, shopListText: st.shopListText.replace('4CC0-DBD6-D47C-F5C8', '1111-2222-3333-4444') }));
    const again = manager({ listFetcher: null });
    await again.init();
    expect(again.status).toMatchObject({ unlocked: false, reason: 'connect-once' });
  });

  it('an older list than one already seen is ignored (no going back)', async () => {
    const v1 = publish(baseList()); // version 1
    const blocked = signList({ ...blockShop(v1, 'shop01'), version: 5 }, pair.privatePem); // version 6
    const m = manager();
    await m.init();
    served = { text: blocked.text, sig: blocked.sig };
    expect(await m.checkShopList()).toMatchObject({ unlocked: false, reason: 'blocked', listVersion: 6 });
    publish(baseList()); // version 1 again, "active": an old file
    expect(await m.checkShopList()).toMatchObject({ unlocked: false, reason: 'blocked', listVersion: 6 });
    const old = signList(baseList(), pair.privatePem);
    expect(readSignedList(old.text, old.sig, pair.publicPem, 6)).toEqual({ ok: false, why: 'older' });
  });

  it('offline: the last verified result, no timers, even after a long time; never verified and offline: connect once', async () => {
    publish(baseList());
    let now = new Date('2026-12-19T10:00:00Z');
    const m = manager({ now: () => now });
    await m.init();
    await m.checkShopList();
    online = false;
    now = new Date('2027-06-19T10:00:00Z'); // six months without internet
    const later = manager({ now: () => now });
    await later.init();
    expect(await later.checkShopList()).toMatchObject({ unlocked: true, source: 'list' });
    // a brand new computer with no internet
    const fresh = manager({ dir: join(dir, 'other-license'), shopFile: join(dir, 'other-shop.json') });
    await fresh.init();
    expect(await fresh.checkShopList()).toMatchObject({ unlocked: false, reason: 'connect-once' });
  });

  it('an old activation key (the live laptop) keeps working until the list is reachable; then the list decides', async () => {
    const m = manager();
    await m.init();
    oldKey();
    expect(m.refresh()).toMatchObject({ unlocked: true, source: 'key', shopId: 'shop01' });
    online = false;
    expect(await m.checkShopList()).toMatchObject({ unlocked: true, source: 'key' });
    online = true;
    served = null; // the list is not published yet (or its .sig is missing)
    expect(await m.checkShopList()).toMatchObject({ unlocked: true, source: 'key' });
    const list = publish(baseList());
    expect(await m.checkShopList()).toMatchObject({ unlocked: true, source: 'list' }); // the live shop stays open
    const blocked = signList({ ...blockShop(list, 'shop01'), version: 9 }, pair.privatePem);
    served = { text: blocked.text, sig: blocked.sig };
    expect(await m.checkShopList()).toMatchObject({ unlocked: false, reason: 'blocked' }); // the key no longer decides
  });

  it('the published list in the repo is signed by ArsalSoft and opens shop01 on the live laptop', () => {
    const text = readFileSync('licenses/shops.json', 'utf8');
    const seeded = parseShopList(text)!;
    expect(seeded.shops.shop01).toMatchObject({ status: 'active', desktops: [LAPTOP], phones: 'any' });
    expect(decideFromList(seeded, 'shop01', LAPTOP)).toMatchObject({ unlocked: true, shopId: 'shop01' });
    // The list in the repo must carry ArsalSoft's real signature, or every shop would ignore it.
    expect(existsSync('licenses/shops.json.sig')).toBe(true);
    expect(verifyListText(text, readFileSync('licenses/shops.json.sig', 'utf8').trim(), PUBLIC_KEY_PEM)).toBe(true);
    const s = signList(seeded as ToolList, pair.privatePem);
    expect(verifyListText(s.text, s.sig, pair.publicPem)).toBe(true);
    expect(verifyListText(s.text, s.sig, stranger.publicPem)).toBe(false);
    expect(s.list.version).toBe(seeded.version + 1);
  });
});

describe('testing or live, set from ArsalSoft\'s side', () => {
  it('a list without a mode (as before 0.2.7) is live; testing and back again at the next checks', async () => {
    const list = publish(baseList());
    expect(served!.text).not.toContain('mode');
    const m = manager();
    await m.init();
    expect(await m.checkShopList()).toMatchObject({ unlocked: true, mode: 'live' });
    const testing = publish(setMode(list, 'shop01', 'testing'));
    expect(await m.checkShopList()).toMatchObject({ unlocked: true, mode: 'testing' });
    // no internet, and the app started again: still testing
    online = false;
    const again = manager();
    await again.init();
    expect(again.status).toMatchObject({ unlocked: true, mode: 'testing' });
    expect(await again.checkShopList()).toMatchObject({ mode: 'testing' });
    online = true;
    publish(setMode(testing, 'shop01', 'production')); // the same as live
    expect(served!.text).toContain('"mode": "live"');
    expect(await again.checkShopList()).toMatchObject({ unlocked: true, mode: 'live' });
  });

  it('an old list saying testing does not bring testing back', async () => {
    const testing = publish(setMode(baseList(), 'shop01', 'testing'));
    const old = served!;
    const m = manager();
    await m.init();
    await m.checkShopList();
    publish(setMode(testing, 'shop01', 'live'));
    await m.checkShopList();
    served = old;
    expect(await m.checkShopList()).toMatchObject({ mode: 'live', listVersion: 2 });
  });

  it('only this shop changes; a wrong word is refused by the tool and is not testing in the app', () => {
    const two = addShop(baseList(), 'shop02', 'Shop 02');
    const l = setMode(two, 'shop01', 'testing');
    expect(l.shops.shop01.mode).toBe('testing');
    expect(l.shops.shop02).toEqual(two.shops.shop02);
    expect(() => setMode(two, 'shop01', 'tetsing')).toThrow(/testing or live/);
    expect(() => setMode(two, 'shop03', 'testing')).toThrow(/not in the list/);
    const odd = parseShopList(listText({ ...two, shops: { shop01: { ...two.shops.shop01, mode: 'Testing' as never } } }))!;
    expect(decideFromList(odd, 'shop01', LAPTOP)).toMatchObject({ unlocked: true, mode: 'live' });
  });
});

describe('checking times and an open bill', () => {
  it('checks at start, every 10 minutes, and every 5 minutes only while locked', () => {
    vi.useFakeTimers();
    let locked = false;
    const check = vi.fn();
    const stop = scheduleChecks(check, () => locked);
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(9 * 60 * 1000);
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60 * 1000);
    expect(check).toHaveBeenCalledTimes(2); // the regular check
    locked = true;
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(check).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(SHOP_LIST_EVERY_MS);
    expect(check).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
  it('turned off while the shop is open: pending until the open bill is saved or closed; turned on: opens', () => {
    expect(afterCheck(false, true, false)).toBe('pending');
    expect(afterCheck(false, true, true)).toBe('pending');
    expect(afterCheck(false, false, false)).toBe('locked');
    expect(afterCheck(true, false, false)).toBe('open');
    expect(afterCheck(true, true, true)).toBe('stay');
  });
});
