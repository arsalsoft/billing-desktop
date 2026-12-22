// The activation lock: reads the key and state, decides locked / unlocked, activates,
// checks the revocation list and remembers the latest time seen.
// It never touches shop data: the main process opens the database only when unlocked.
import { decodeLicense, normalizeMachineCode } from './codec';
import { evaluateLicense, type LicenseStatus } from './evaluate';
import { machineCodeFrom, stableParts, type MachineParts } from './machine';
import { fetchRevocations, isRevoked, type Fetcher } from './revocation';
import { LicenseStore, type LicenseState } from './store';
import { decideFromList, fetchShopList, readSignedList, type Fetcher as ListFetcher, type ShopMode } from './shop-list';
import { readFileSync, writeFileSync } from 'node:fs';

export interface LicenseManagerOptions {
  dir: string;
  publicKeyPem: string;
  readMachineParts: () => Promise<MachineParts>;
  /** Made-up code (running from source only). */
  machineCodeOverride?: string | null;
  devUnlock?: boolean;
  /** Running from source with the lock skipped: live or testing. */
  devMode?: () => ShopMode;
  now?: () => Date;
  fetcher?: Fetcher | null;
  revocationUrl?: string;
  /** shop.json in the app data folder: { "shopId": "shop01" } (setup day, or the lock screen) */
  shopFile?: string;
  /** Reads ArsalSoft's shop list (null: never, e.g. tests of the old key alone) */
  listFetcher?: ListFetcher | null;
  log?: (message: string) => void;
}

export type ActivateResult = { ok: true; status: LicenseStatus } | { ok: false; error: string; status: LicenseStatus };

export class LicenseManager {
  private readonly store: LicenseStore;
  private readonly now: () => Date;
  private readonly log: (m: string) => void;
  private state: LicenseState;
  private machineCode = '';
  private weakCode = false;
  private current: LicenseStatus | null = null;

  constructor(private readonly opts: LicenseManagerOptions) {
    this.store = new LicenseStore(opts.dir);
    this.now = opts.now ?? (() => new Date());
    this.log = opts.log ?? (() => undefined);
    this.state = this.store.readState();
  }

  /** Works out the machine code and the status. Call once at start. */
  async init(): Promise<LicenseStatus> {
    const override = normalizeMachineCode(this.opts.machineCodeOverride ?? null);
    if (override) {
      this.machineCode = override;
    } else {
      const current = await this.opts.readMachineParts();
      const { parts, remember } = stableParts(current, this.state.machineParts);
      const { code, weak } = machineCodeFrom(parts);
      this.machineCode = code;
      this.weakCode = weak;
      if (weak) this.log('Machine code: no hardware id could be read; using the computer name.');
      this.state = { ...this.state, machineParts: remember };
    }
    return this.refresh();
  }

  get status(): LicenseStatus {
    if (!this.current) throw new Error('LicenseManager.init() first');
    return this.current;
  }

  get isWeakMachineCode(): boolean {
    return this.weakCode;
  }

  /** The shop code saved on this computer (shop.json), if any. */
  shopCode(): string | null {
    if (!this.opts.shopFile) return null;
    try {
      const id = (JSON.parse(readFileSync(this.opts.shopFile, 'utf8')) as { shopId?: unknown }).shopId;
      return typeof id === 'string' && id.trim() ? id.trim() : null;
    } catch {
      return null;
    }
  }

  /** Saves the shop code typed on the lock screen. */
  setShopCode(code: string): void {
    const id = String(code ?? '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(id)) throw new Error('Type the shop code ArsalSoft gave you (letters and numbers).');
    if (!this.opts.shopFile) throw new Error('No place to keep the shop code.');
    writeFileSync(this.opts.shopFile, JSON.stringify({ shopId: id }, null, 1));
  }

  /**
   * Re-checks: ArsalSoft's shop list decides once one was verified here; before that an old
   * activation key keeps working as before. Remembers the latest time seen.
   */
  refresh(): LicenseStatus {
    const now = this.now();
    const fromKey = evaluateLicense({
      key: this.store.readKey(),
      machineCode: this.machineCode,
      now,
      lastSeenAt: this.state.lastSeenAt,
      revoked: this.state.revoked,
      publicKeyPem: this.opts.publicKeyPem,
      devUnlock: this.opts.devUnlock,
    });
    this.current = this.decide(fromKey);
    const last = this.state.lastSeenAt ? Date.parse(this.state.lastSeenAt) : 0;
    if (now.getTime() > last) this.state = { ...this.state, lastSeenAt: now.toISOString() };
    this.save();
    return this.current;
  }

  private decide(fromKey: LicenseStatus): LicenseStatus {
    const shopId = this.shopCode() ?? fromKey.license?.shopId ?? null;
    const list = this.verifiedList();
    const common = { shopId, shopName: fromKey.license?.shopName ?? null, listVersion: list?.version ?? null, listCheckedAt: this.state.shopListCheckedAt };
    if (fromKey.devUnlocked) return { ...fromKey, ...common, source: 'dev', mode: this.opts.devMode?.() ?? 'live' };
    if (list) {
      const d = decideFromList(list, shopId, this.machineCode);
      const named = { ...common, shopId: d.shopId, shopName: d.shopName ?? common.shopName };
      // the old revocation list still applies for one release
      if (this.state.revoked) return { ...fromKey, ...named, unlocked: false, reason: 'revoked', expiresInDays: null, source: 'list' };
      if (d.unlocked) return { ...fromKey, ...named, unlocked: true, reason: null, expiresInDays: null, source: 'list', mode: d.mode };
      return { ...fromKey, ...named, unlocked: false, reason: d.reason, expiresInDays: null, source: 'list' };
    }
    // Never verified a list here: an old key works as before; without one, connect once.
    if (fromKey.unlocked) return { ...fromKey, ...common, source: 'key' };
    return { ...fromKey, ...common, reason: fromKey.reason === 'no-key' ? 'connect-once' : fromKey.reason, source: 'key' };
  }

  /** The last verified list, checked again here (a changed file on disk is not trusted). */
  private verifiedList() {
    if (!this.state.shopListText || !this.state.shopListSig) return null;
    const r = readSignedList(this.state.shopListText, this.state.shopListSig, this.opts.publicKeyPem, null);
    return r.ok ? r.list : null;
  }

  /**
   * Reads ArsalSoft's shop list (start, every 10 minutes, "Check again"). Offline or not reachable:
   * nothing changes. Unsigned, wrongly signed, broken or older than one seen before: ignored.
   */
  async checkShopList(): Promise<LicenseStatus> {
    if (this.opts.devUnlock) return this.refresh(); // from source: only the mode file can have changed
    if (!this.opts.listFetcher) return this.status;
    const r = await fetchShopList(this.opts.listFetcher);
    if (!r.ok) {
      this.log(`Shop list not reached (${r.why}); using the last one verified.`);
      return this.status;
    }
    const read = readSignedList(r.text, r.sig, this.opts.publicKeyPem, this.state.shopListVersion);
    if (!read.ok) {
      this.log(`Shop list ignored (${read.why}).`);
      return this.status;
    }
    this.state = {
      ...this.state,
      shopListText: r.text,
      shopListSig: r.sig.trim(),
      shopListVersion: Math.max(read.list.version, this.state.shopListVersion ?? 0),
      shopListCheckedAt: this.now().toISOString(),
    };
    return this.refresh();
  }

  /** Checks a pasted key; saves it only if it is valid for this computer. */
  activate(key: string): ActivateResult {
    const text = String(key ?? '').replace(/\s+/g, '');
    const decoded = decodeLicense(text, this.opts.publicKeyPem);
    if (!decoded.ok) {
      return { ok: false, error: 'This activation key is not valid. Check that it was copied completely.', status: this.status };
    }
    if (normalizeMachineCode(decoded.payload.machineCode) !== this.machineCode) {
      return { ok: false, error: `This key is for another computer (${decoded.payload.machineCode}). This computer is ${this.machineCode}.`, status: this.status };
    }
    const trial = evaluateLicense({
      key: text,
      machineCode: this.machineCode,
      now: this.now(),
      lastSeenAt: this.state.lastSeenAt,
      revoked: false,
      publicKeyPem: this.opts.publicKeyPem,
    });
    if (trial.reason === 'expired') return { ok: false, error: `This key expired on ${decoded.payload.expiresAt}.`, status: this.status };
    this.store.writeKey(text);
    // A new key starts clean; the next online check decides about revocation again.
    this.state = { ...this.state, revoked: false };
    return { ok: true, status: this.refresh() };
  }

  /**
   * Reads the public revocation list. Offline, unreachable or broken list: keeps working
   * (logs it). Listed: locked until a later check no longer lists it.
   */
  async checkRevocation(): Promise<LicenseStatus> {
    if (!this.opts.fetcher || this.opts.devUnlock) return this.status;
    const license = this.status.license;
    if (!license) return this.status;
    const r = await fetchRevocations(this.opts.fetcher, this.opts.revocationUrl);
    if (!r.ok) {
      if (r.why === 'broken') this.log('Revocation list could not be read (broken JSON); keeping the last result.');
      else this.log(`Revocation list not reached (${r.why}); keeping the last result.`);
      return this.status;
    }
    const revoked = isRevoked(r.ids, license);
    this.state = { ...this.state, revoked, lastRevocationCheckAt: this.now().toISOString() };
    if (revoked) this.log(`License ${license.licenseId} is on the revocation list.`);
    return this.refresh();
  }

  get lastRevocationCheckAt(): string | null {
    return this.state.lastRevocationCheckAt;
  }

  private save(): void {
    try {
      this.store.writeState(this.state);
    } catch (err) {
      this.log(`Could not save license state: ${(err as Error).message}`);
    }
  }
}
