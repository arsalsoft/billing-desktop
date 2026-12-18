// Files in the app data folder: the activation key and a small state file.
// Copying them to another computer does not help: the machine code will not match.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MachineParts } from './machine';

export interface LicenseState {
  /** Latest time the app has seen (ISO). */
  lastSeenAt: string | null;
  /** Last time the revocation list was read successfully (ISO). */
  lastRevocationCheckAt: string | null;
  /** That check found this license turned off. */
  revoked: boolean;
  /** Machine ids remembered for this computer (keeps the code stable). */
  machineParts: MachineParts | null;
  /** The last shop list verified here (exact text and signature, checked again on every load). */
  shopListText: string | null;
  shopListSig: string | null;
  /** Highest list version ever verified here: an older list is never taken again. */
  shopListVersion: number | null;
  /** When the list was last read successfully (ISO). */
  shopListCheckedAt: string | null;
}

const EMPTY_STATE: LicenseState = {
  lastSeenAt: null,
  lastRevocationCheckAt: null,
  revoked: false,
  machineParts: null,
  shopListText: null,
  shopListSig: null,
  shopListVersion: null,
  shopListCheckedAt: null,
};

export class LicenseStore {
  constructor(private readonly dir: string) {}

  private file(name: string) {
    return join(this.dir, name);
  }

  readKey(): string | null {
    try {
      const k = readFileSync(this.file('activation.key'), 'utf8').trim();
      return k || null;
    } catch {
      return null;
    }
  }

  writeKey(key: string): void {
    this.writeAtomic('activation.key', key.trim() + '\n');
  }

  readState(): LicenseState {
    try {
      return { ...EMPTY_STATE, ...(JSON.parse(readFileSync(this.file('license-state.json'), 'utf8')) as Partial<LicenseState>) };
    } catch {
      return { ...EMPTY_STATE };
    }
  }

  writeState(state: LicenseState): void {
    this.writeAtomic('license-state.json', JSON.stringify(state, null, 2));
  }

  private writeAtomic(name: string, text: string): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = this.file(`${name}.tmp`);
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, this.file(name));
  }
}
