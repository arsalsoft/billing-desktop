import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateKeyPair, inspectLicense, makeLicense } from '../tools/license/lib.mjs';
import { decodeLicense } from '../src/main/license/codec';
import { devMachineCode, devSkipRevocation, devUnlockAllowed } from '../src/main/license/dev';
import { evaluateLicense } from '../src/main/license/evaluate';
import { cleanPart, machineCodeFrom, parsePowerShellIds, parseRegMachineGuid, stableParts, type MachineParts } from '../src/main/license/machine';
import { LicenseManager } from '../src/main/license/manager';
import { parseRevocationList, type Fetcher } from '../src/main/license/revocation';
import { tempDir } from './helpers';

// Key pairs made here only. No private key is stored anywhere.
const pair = generateKeyPair();
const other = generateKeyPair();
const MACHINE = '7F3A-91C2-0B5E-44D8';
const OTHER_MACHINE = '1111-2222-3333-4444';
const key = (over: Partial<Parameters<typeof makeLicense>[0]> = {}) =>
  makeLicense({ privatePem: pair.privatePem, shopId: 'shop01', shopName: 'Sample Traders', machine: MACHINE, issuedAt: '2026-12-18', licenseId: 'lic-1', ...over });
const at = (iso: string) => new Date(iso);
const evalWith = (k: string | null, over: Partial<Parameters<typeof evaluateLicense>[0]> = {}) =>
  evaluateLicense({ key: k, machineCode: MACHINE, now: at('2026-12-18T10:00:00'), lastSeenAt: null, revoked: false, publicKeyPem: pair.publicPem, ...over });

describe('activation keys', () => {
  it('a valid key opens the app; the tools and the app agree on the format', () => {
    const k = key();
    expect(k).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/); // one pasteable line
    expect(evalWith(k)).toMatchObject({ unlocked: true, reason: null, license: { shopId: 'shop01', shopName: 'Sample Traders', expiresAt: null } });
    expect(decodeLicense(k, pair.publicPem)).toMatchObject({ ok: true, payload: { machineCode: MACHINE, features: [], v: 1 } });
    const seen = inspectLicense(k, { publicPem: pair.publicPem, machine: MACHINE });
    expect(seen).toMatchObject({ ok: true, signatureValid: true, machineMatches: true, expired: false });
  });

  it('valid key, wrong machine -> locked', () => {
    expect(evalWith(key(), { machineCode: OTHER_MACHINE })).toMatchObject({ unlocked: false, reason: 'wrong-machine' });
  });

  it('tampered payload, tampered signature, key from another private key -> locked', () => {
    const [p, s] = key().split('.');
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    const changed = Buffer.from(JSON.stringify({ ...payload, expiresAt: null, machineCode: OTHER_MACHINE })).toString('base64url');
    expect(evalWith(`${changed}.${s}`, { machineCode: OTHER_MACHINE })).toMatchObject({ unlocked: false, reason: 'bad-key' });
    const sig = Buffer.from(s, 'base64url');
    sig[5] ^= 0xff;
    expect(evalWith(`${p}.${sig.toString('base64url')}`)).toMatchObject({ unlocked: false, reason: 'bad-key' });
    const foreign = makeLicense({ privatePem: other.privatePem, shopId: 'shop01', shopName: 'X', machine: MACHINE });
    expect(evalWith(foreign)).toMatchObject({ unlocked: false, reason: 'bad-key' });
    expect(evalWith('not a key')).toMatchObject({ reason: 'bad-key' });
    expect(evalWith(null)).toMatchObject({ reason: 'no-key' });
  });

  it('expiry: expired locks, 10 days left warns, no expiry never warns', () => {
    expect(evalWith(key({ expires: '2026-12-17' }))).toMatchObject({ unlocked: false, reason: 'expired' });
    expect(evalWith(key({ expires: '2026-12-18' }))).toMatchObject({ unlocked: true, expiresInDays: 0 }); // last valid day
    expect(evalWith(key({ expires: '2026-12-28' }))).toMatchObject({ unlocked: true, expiresInDays: 10 });
    expect(evalWith(key({ expires: '2027-02-01' }))).toMatchObject({ unlocked: true, expiresInDays: null });
    expect(evalWith(key({ expires: null }))).toMatchObject({ unlocked: true, expiresInDays: null });
  });

  it('clock moved back 3 days: warns, and the expiry still counts from the latest time seen', () => {
    const lastSeenAt = '2026-12-21T10:00:00';
    const r = evalWith(key({ expires: '2026-12-20' }), { now: at('2026-12-18T10:00:00'), lastSeenAt: new Date(lastSeenAt).toISOString() });
    expect(r).toMatchObject({ clockBack: true, unlocked: false, reason: 'expired' });
    expect(evalWith(key(), { now: at('2026-12-18T10:00:00'), lastSeenAt: new Date(lastSeenAt).toISOString() })).toMatchObject({ clockBack: true, unlocked: true });
    // one day back (time zone, small fix) is not a warning
    expect(evalWith(key(), { now: at('2026-12-20T10:00:00'), lastSeenAt: new Date(lastSeenAt).toISOString() })).toMatchObject({ clockBack: false });
  });

  it('revoked -> locked', () => {
    expect(evalWith(key(), { revoked: true })).toMatchObject({ unlocked: false, reason: 'revoked' });
  });
});

describe('the public key in the app', () => {
  it('is a real Ed25519 key, not marked as test, and keys made by the tests do not open it', async () => {
    const { PUBLIC_KEY_PEM, PUBLIC_KEY_IS_TEST } = await import('../src/main/license/public-key');
    const { createPublicKey } = await import('node:crypto');
    expect(createPublicKey(PUBLIC_KEY_PEM).asymmetricKeyType).toBe('ed25519');
    expect(PUBLIC_KEY_IS_TEST).toBe(false);
    expect(decodeLicense(key(), PUBLIC_KEY_PEM)).toEqual({ ok: false, reason: 'signature' });
  });
});

describe('development switches', () => {
  it('ARSALSOFT_DEV_UNLOCK works only when running from source; a packaged build ignores it', () => {
    expect(devUnlockAllowed(false, { ARSALSOFT_DEV_UNLOCK: '1' })).toBe(true);
    expect(devUnlockAllowed(true, { ARSALSOFT_DEV_UNLOCK: '1' })).toBe(false);
    expect(devUnlockAllowed(false, {})).toBe(false);
    expect(devUnlockAllowed(false, { ARSALSOFT_DEV_UNLOCK: 'yes' })).toBe(false);
    expect(devMachineCode(false, { ARSALSOFT_DEV_MACHINE_CODE: '7f3a91c20b5e44d8' })).toBe(MACHINE);
    expect(devMachineCode(true, { ARSALSOFT_DEV_MACHINE_CODE: '7f3a91c20b5e44d8' })).toBeNull();
    expect(evalWith(null, { devUnlock: true })).toMatchObject({ unlocked: true, devUnlocked: true });
    expect(devSkipRevocation(false, { ARSALSOFT_DEV_NO_REVOCATION: '1' })).toBe(true);
    expect(devSkipRevocation(true, { ARSALSOFT_DEV_NO_REVOCATION: '1' })).toBe(false);
  });
});

describe('machine code', () => {
  const parts: MachineParts = { machineGuid: 'A1B2C3D4-0000-1111-2222-333344445555', diskSerial: 'WD-123', boardSerial: 'MB42', cpuId: 'BFEBFBFF000906EA' };
  it('is 16 hex characters in groups, the same every time', () => {
    const a = machineCodeFrom(parts);
    expect(a.code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(machineCodeFrom({ ...parts })).toEqual(a);
    expect(machineCodeFrom({ ...parts, diskSerial: 'WD-999' }).code).not.toBe(a.code);
    expect(a.weak).toBe(false);
  });
  it('uses the parts it can read; never fails with none', () => {
    expect(machineCodeFrom({ ...parts, boardSerial: null, cpuId: null }).code).toMatch(/^[0-9A-F-]{19}$/);
    expect(machineCodeFrom({ machineGuid: null, diskSerial: null, boardSerial: null, cpuId: null })).toMatchObject({ weak: true });
  });
  it('ignores placeholder ids and reads the Windows outputs', () => {
    expect(cleanPart('To be filled by O.E.M.')).toBeNull();
    expect(cleanPart('Default string')).toBeNull();
    expect(cleanPart('  ab12 ')).toBe('AB12');
    expect(parseRegMachineGuid('\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    a1b2c3d4-0000-1111-2222-333344445555\r\n')).toBe(
      'A1B2C3D4-0000-1111-2222-333344445555',
    );
    expect(parseRegMachineGuid('ERROR: The system was unable to find the specified registry key')).toBeNull();
    expect(parsePowerShellIds('{"disk":"  WD-123 ","board":"Default string","cpu":"BFEBFBFF000906EA"}')).toEqual({
      diskSerial: 'WD-123', boardSerial: null, cpuId: 'BFEBFBFF000906EA',
    });
    expect(parsePowerShellIds('garbage')).toEqual({ diskSerial: null, boardSerial: null, cpuId: null });
  });
  it('stays the same on this computer when a part is missing today; another computer gets its own', () => {
    const today = { ...parts, diskSerial: null }; // slow disk query today
    expect(machineCodeFrom(stableParts(today, parts).parts).code).toBe(machineCodeFrom(parts).code);
    const elsewhere = { ...parts, machineGuid: 'FFFF0000-0000-1111-2222-333344445555' };
    expect(machineCodeFrom(stableParts(elsewhere, parts).parts).code).not.toBe(machineCodeFrom(parts).code);
  });
});

describe('revocation list', () => {
  it('reads ids, objects or a plain array; rejects broken JSON', () => {
    expect([...parseRevocationList('{ "revoked": ["lic-9", { "id": "shop07" }] }')!]).toEqual(['lic-9', 'shop07']);
    expect([...parseRevocationList('["lic-1"]')!]).toEqual(['lic-1']);
    expect(parseRevocationList('{ "revoked": [')).toBeNull();
    expect(parseRevocationList('{ "other": 1 }')).toBeNull();
    expect(JSON.parse(readFileSync('licenses/revoked.json', 'utf8'))).toEqual({ revoked: [] });
  });
});

// ------------------------------------------------------------- manager

let dir: string;
let cleanup: () => void;
beforeEach(() => ({ dir, cleanup } = tempDir()));
afterEach(() => cleanup());

const respond = (body: string, ok = true): Fetcher => async () => ({ ok, status: ok ? 200 : 404, text: async () => body });
const offline: Fetcher = async () => {
  throw new Error('getaddrinfo ENOTFOUND');
};

function manager(o: { machine?: string; fetcher?: Fetcher; now?: Date; folder?: string; logs?: string[] } = {}) {
  return new LicenseManager({
    dir: o.folder ?? join(dir, 'license'),
    publicKeyPem: pair.publicPem,
    readMachineParts: async () => ({ machineGuid: null, diskSerial: null, boardSerial: null, cpuId: null }),
    machineCodeOverride: o.machine ?? MACHINE,
    now: () => o.now ?? at('2026-12-18T10:00:00'),
    fetcher: o.fetcher ?? null,
    log: (m) => o.logs?.push(m),
  });
}

describe('license manager', () => {
  it('first run is locked (connect once: no list or key yet); activating with a valid key opens it and survives a restart', async () => {
    const m = manager();
    expect(await m.init()).toMatchObject({ unlocked: false, reason: 'connect-once', machineCode: MACHINE });
    expect(m.activate('rubbish')).toMatchObject({ ok: false, error: expect.stringMatching(/not valid/) });
    expect(m.activate(key({ machine: OTHER_MACHINE }))).toMatchObject({ ok: false, error: expect.stringMatching(/another computer/) });
    expect(m.activate(key({ expires: '2026-01-01' }))).toMatchObject({ ok: false, error: expect.stringMatching(/expired/) });
    const pasted = `  ${key().slice(0, 30)}\n${key().slice(30)}  `; // line breaks from copying
    expect(m.activate(pasted)).toMatchObject({ ok: true, status: { unlocked: true } });
    expect(await manager().init()).toMatchObject({ unlocked: true });
  });

  it('data folder copied to another computer: locked, and nothing in it changes', async () => {
    const m = manager();
    await m.init();
    m.activate(key());
    // the app data folder, with a database beside the license files
    const dbFile = join(dir, 'license', 'shop-billing.db');
    writeFileSync(dbFile, 'made-up database bytes');
    const copy = join(dir, 'copied');
    cpSync(join(dir, 'license'), copy, { recursive: true });
    const hash = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
    const before = hash(join(copy, 'shop-billing.db'));
    const elsewhere = manager({ machine: OTHER_MACHINE, folder: copy });
    expect(await elsewhere.init()).toMatchObject({ unlocked: false, reason: 'wrong-machine', machineCode: OTHER_MACHINE });
    expect(hash(join(copy, 'shop-billing.db'))).toBe(before);
    expect(readFileSync(join(copy, 'activation.key'), 'utf8').trim()).toBe(key()); // key kept as it was
    // activating there with a key for that computer opens everything as before
    expect(elsewhere.activate(key({ machine: OTHER_MACHINE }))).toMatchObject({ ok: true });
    expect(hash(join(copy, 'shop-billing.db'))).toBe(before);
  });

  it('revoked while online locks; unreachable or broken list keeps working; a later clean list opens again', async () => {
    const logs: string[] = [];
    const m = manager({ fetcher: respond('{ "revoked": ["lic-1"] }'), logs });
    await m.init();
    m.activate(key());
    expect(await m.checkRevocation()).toMatchObject({ unlocked: false, reason: 'revoked' });
    expect(m.lastRevocationCheckAt).toBeTruthy();
    // next start offline: still locked (the last good check said so)
    const offlineStart = manager({ fetcher: offline, logs });
    expect(await offlineStart.init()).toMatchObject({ reason: 'revoked' });
    expect(await offlineStart.checkRevocation()).toMatchObject({ reason: 'revoked' });
    // turned back on
    const cleared = manager({ fetcher: respond('{ "revoked": [] }') });
    await cleared.init();
    expect(await cleared.checkRevocation()).toMatchObject({ unlocked: true });
    // by shop id too
    const byShop = manager({ fetcher: respond('{ "revoked": ["shop01"] }') });
    await byShop.init();
    expect(await byShop.checkRevocation()).toMatchObject({ reason: 'revoked' });
  });

  it('revocation list unreachable, 404 or broken JSON: keeps working and logs it', async () => {
    for (const fetcher of [offline, respond('', false), respond('{ "revoked": [ broken')]) {
      const logs: string[] = [];
      const folder = join(dir, `f${Math.random()}`);
      const m = manager({ fetcher, logs, folder });
      await m.init();
      m.activate(key());
      expect(await m.checkRevocation()).toMatchObject({ unlocked: true });
      expect(logs.join()).toMatch(/Revocation list/);
    }
  });

  it('remembers the latest time seen across starts (clock moved back 3 days)', async () => {
    const m = manager({ now: at('2026-12-21T10:00:00') });
    await m.init();
    m.activate(key({ expires: '2026-12-31' }));
    const back = manager({ now: at('2026-12-18T10:00:00') });
    expect(await back.init()).toMatchObject({ unlocked: true, clockBack: true });
    // and it did not forget the later time
    const state = JSON.parse(readFileSync(join(dir, 'license', 'license-state.json'), 'utf8'));
    expect(state.lastSeenAt).toBe(at('2026-12-21T10:00:00').toISOString());
    // the clock cannot be used to stay inside an expired key's dates
    const later = manager({ now: at('2027-01-05T10:00:00') });
    expect(await later.init()).toMatchObject({ reason: 'expired' });
    const backAgain = manager({ now: at('2026-12-25T10:00:00') });
    expect(await backAgain.init()).toMatchObject({ reason: 'expired', clockBack: true });
  });

  it('reads real machine parts when there is no override, and keeps them for next time', async () => {
    const read = async (): Promise<MachineParts> => ({ machineGuid: 'GUID-1', diskSerial: 'DISK', boardSerial: null, cpuId: 'CPU' });
    const m = new LicenseManager({ dir: join(dir, 'license'), publicKeyPem: pair.publicPem, readMachineParts: read });
    const first = (await m.init()).machineCode;
    const missingDisk = async (): Promise<MachineParts> => ({ machineGuid: 'GUID-1', diskSerial: null, boardSerial: null, cpuId: 'CPU' });
    const again = new LicenseManager({ dir: join(dir, 'license'), publicKeyPem: pair.publicPem, readMachineParts: missingDisk });
    expect((await again.init()).machineCode).toBe(first);
  });
});

describe('license tools', () => {
  it('keygen refuses to write inside the app folder', async () => {
    const { execFileSync } = await import('node:child_process');
    let out = '';
    try {
      execFileSync('node', ['tools/license/keygen.mjs', 'tmp-keys-should-not-exist'], { encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      out = String((err as { stderr?: string }).stderr);
    }
    expect(out).toMatch(/inside the app folder/);
    const { existsSync } = await import('node:fs');
    expect(existsSync('tmp-keys-should-not-exist')).toBe(false); // nothing created in the repo
  });

  it('keygen, make and check work end to end outside the repo', async () => {
    const { execFileSync } = await import('node:child_process');
    const keys = join(dir, 'keys');
    mkdirSync(keys);
    const printed = execFileSync('node', ['tools/license/keygen.mjs', keys], { encoding: 'utf8' });
    const publicPem = /-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/.exec(printed)![0];
    copyFileSync(join(keys, 'private.pem'), join(keys, 'copy.pem'));
    const made = execFileSync(
      'node',
      ['tools/license/make.mjs', '--private', join(keys, 'private.pem'), '--shop-id', 'shop01', '--shop-name', 'Sample Traders', '--machine', MACHINE, '--expires', '2027-12-31'],
      { encoding: 'utf8' },
    ).trim();
    writeFileSync(join(keys, 'public.pem'), publicPem);
    const checked = execFileSync('node', ['tools/license/check.mjs', made, '--machine', MACHINE, '--public', join(keys, 'public.pem')], { encoding: 'utf8' });
    expect(checked).toMatch(/Signature  : valid/);
    expect(checked).toMatch(/This machine: matches/);
    expect(checked).toMatch(/Expires    : 2027-12-31/);
    expect(checked).toMatch(/Result     : OK/);
    expect(evaluateLicense({ key: made, machineCode: MACHINE, now: at('2026-12-18T10:00:00'), lastSeenAt: null, revoked: false, publicKeyPem: publicPem })).toMatchObject({ unlocked: true });
    // refuses to overwrite an existing private key
    let err = '';
    try {
      execFileSync('node', ['tools/license/keygen.mjs', keys], { encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      err = String((e as { stderr?: string }).stderr);
    }
    expect(err).toMatch(/already exists/);
  });
});
