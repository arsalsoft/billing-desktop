// The phone's turn-off switch: ArsalSoft's signed shop list (task 011a), the same list and public
// key as the desktop. Read at start and every 10 minutes when online (every 5 minutes while locked).
// Offline: the last list this phone verified decides, with no timers. Never verified: connect once.
import * as ed from '@noble/ed25519';
import { PUBLIC_KEY_PEM } from '../main/license/public-key';
import { fromBase64 } from '../db/bytes';
import { acceptList, decidePhone, fetchShopList, type Fetcher, type ShopList } from '../shared/shop-list-core';
import type { LicenseView } from '../shared/ipc';
import { ARSALSOFT_PHONE } from '../shared/brand';

/** The raw 32-byte Ed25519 key from the SPKI PEM (its last 32 bytes). */
export function rawPublicKey(pem: string): Uint8Array {
  const der = fromBase64(pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''));
  if (der.length !== 44) throw new Error('Not an Ed25519 public key.');
  return der.slice(12);
}

/** True when sig (base64) is ArsalSoft's signature of exactly this text. */
export async function verifyListAsync(text: string, sigBase64: string, publicKeyPem = PUBLIC_KEY_PEM): Promise<boolean> {
  try {
    const sig = fromBase64(sigBase64.trim());
    if (sig.length !== 64) return false;
    return await ed.verifyAsync(sig, new TextEncoder().encode(text), rawPublicKey(publicKeyPem));
  } catch {
    return false;
  }
}

/** Where the last verified list is kept (Android: the app's private preferences). */
export interface KeyValue {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

interface Kept {
  text: string;
  sig: string;
  /** The highest list version this phone has seen: an older list is never taken back. */
  highest: number;
  checkedAt: string;
}

const KEY = 'shop-list';

export class PhoneLicense {
  private list: ShopList | null = null;
  private kept: Kept | null = null;
  private listeners = new Set<() => void>();
  view: LicenseView;

  constructor(
    private readonly o: {
      shopId: string;
      shopName: string;
      deviceId: () => string;
      storage: KeyValue;
      fetcher: Fetcher;
      publicKeyPem?: string;
      now?: () => Date;
    },
  ) {
    this.view = this.decide();
  }

  onChanged(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Loads the kept list, checking its signature again (a changed file opens nothing). */
  async load(): Promise<LicenseView> {
    const raw = await this.o.storage.get(KEY);
    let kept: Kept | null = null;
    try {
      kept = raw ? (JSON.parse(raw) as Kept) : null;
    } catch {
      kept = null;
    }
    if (kept && typeof kept.text === 'string' && typeof kept.sig === 'string') {
      const ok = await verifyListAsync(kept.text, kept.sig, this.o.publicKeyPem);
      const r = acceptList(ok, kept.text, null);
      if (r.ok) {
        this.kept = { ...kept, highest: Math.max(Number(kept.highest) || 0, r.list.version) };
        this.list = r.list;
      }
    }
    return this.update();
  }

  /** Reads ArsalSoft's list now. Offline or a bad list: the last verified one stays. */
  async check(): Promise<LicenseView> {
    const got = await fetchShopList(this.o.fetcher);
    if (got.ok) {
      const ok = await verifyListAsync(got.text, got.sig, this.o.publicKeyPem);
      const r = acceptList(ok, got.text, this.kept?.highest ?? null);
      if (r.ok) {
        const checkedAt = (this.o.now?.() ?? new Date()).toISOString();
        this.kept = { text: got.text, sig: got.sig, highest: Math.max(this.kept?.highest ?? 0, r.list.version), checkedAt };
        this.list = r.list;
        await this.o.storage.set(KEY, JSON.stringify(this.kept));
      }
    }
    return this.update();
  }

  private update(): LicenseView {
    const before = JSON.stringify(this.view);
    this.view = { ...this.decide(), lockPending: this.view?.lockPending ?? false };
    if (JSON.stringify(this.view) !== before) for (const l of this.listeners) l();
    return this.view;
  }

  /** Locked while a bill may be open: the screen calls this once nothing is unsaved. */
  setPending(pending: boolean): LicenseView {
    this.view = { ...this.view, lockPending: pending };
    for (const l of this.listeners) l();
    return this.view;
  }

  private decide(): LicenseView {
    const base: LicenseView = {
      unlocked: false,
      reason: 'connect-once',
      machineCode: '',
      license: null,
      expiresInDays: null,
      clockBack: false,
      devUnlocked: false,
      phone: ARSALSOFT_PHONE,
      publicKeyIsTest: false,
      packaged: true,
      weakMachineCode: false,
      lastRevocationCheckAt: null,
      source: null,
      shopId: this.o.shopId,
      shopName: this.o.shopName,
      listVersion: null,
      listCheckedAt: this.kept?.checkedAt ?? null,
      lockPending: false,
    };
    if (!this.list) return base;
    const d = decidePhone(this.list, this.o.shopId, this.o.deviceId());
    return {
      ...base,
      source: 'list',
      listVersion: this.list.version,
      shopName: d.shopName ?? this.o.shopName,
      unlocked: d.unlocked,
      reason: d.unlocked ? null : d.reason,
      mode: d.unlocked ? d.mode : undefined,
    };
  }
}
