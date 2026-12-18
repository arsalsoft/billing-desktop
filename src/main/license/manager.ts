// The activation lock: reads the key and state, decides locked / unlocked, activates,
// checks the revocation list and remembers the latest time seen.
// It never touches shop data: the main process opens the database only when unlocked.
import { decodeLicense, normalizeMachineCode } from './codec';
import { evaluateLicense, type LicenseStatus } from './evaluate';
import { machineCodeFrom, stableParts, type MachineParts } from './machine';
import { fetchRevocations, isRevoked, type Fetcher } from './revocation';
import { LicenseStore, type LicenseState } from './store';

export interface LicenseManagerOptions {
  dir: string;
  publicKeyPem: string;
  readMachineParts: () => Promise<MachineParts>;
  /** Made-up code (running from source only). */
  machineCodeOverride?: string | null;
  devUnlock?: boolean;
  now?: () => Date;
  fetcher?: Fetcher | null;
  revocationUrl?: string;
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

  /** Re-checks with the saved key and remembers the latest time seen. */
  refresh(): LicenseStatus {
    const now = this.now();
    this.current = evaluateLicense({
      key: this.store.readKey(),
      machineCode: this.machineCode,
      now,
      lastSeenAt: this.state.lastSeenAt,
      revoked: this.state.revoked,
      publicKeyPem: this.opts.publicKeyPem,
      devUnlock: this.opts.devUnlock,
    });
    const last = this.state.lastSeenAt ? Date.parse(this.state.lastSeenAt) : 0;
    if (now.getTime() > last) this.state = { ...this.state, lastSeenAt: now.toISOString() };
    this.save();
    return this.current;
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
