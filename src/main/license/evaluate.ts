// Decides whether the app may open. Pure: everything comes in as arguments.
import { CLOCK_BACK_TOLERANCE_MS, EXPIRY_WARNING_DAYS } from './constants';
import { decodeLicense, normalizeMachineCode, type LicensePayload } from './codec';
import type { ShopMode } from '../../shared/shop-list-core';

export type LockReason =
  | 'no-key'
  | 'bad-key'
  | 'wrong-machine'
  | 'expired'
  | 'revoked'
  /** shop list: the shop is turned off */
  | 'blocked'
  /** shop list: this computer is not one of the shop's */
  | 'not-allowed'
  /** shop list: no shop for this computer / shop code */
  | 'unknown-shop'
  /** never verified a shop list and no old key: connect to the internet once */
  | 'connect-once';

export interface LicenseStatus {
  unlocked: boolean;
  reason: LockReason | null;
  machineCode: string;
  license: Pick<LicensePayload, 'licenseId' | 'shopId' | 'shopName' | 'expiresAt' | 'features'> | null;
  /** Days left when the key expires within EXPIRY_WARNING_DAYS, else null. */
  expiresInDays: number | null;
  /** The computer's clock went back more than the tolerance. */
  clockBack: boolean;
  /** Opened without a key while running from source (ARSALSOFT_DEV_UNLOCK). */
  devUnlocked: boolean;
  /** What decided: ArsalSoft's shop list, an old activation key, or development */
  source?: 'list' | 'key' | 'dev' | null;
  /** The shop this computer belongs to (from the list, the shop code or the old key) */
  shopId?: string | null;
  shopName?: string | null;
  /** The shop list last verified on this computer */
  listVersion?: number | null;
  listCheckedAt?: string | null;
  /** The shop's own data or the testing copy (shop list; not set = live) */
  mode?: ShopMode;
}

export interface EvaluateInput {
  key: string | null;
  machineCode: string;
  now: Date;
  /** Latest time the app has seen (ISO), or null. */
  lastSeenAt: string | null;
  /** Last online check found this license turned off. */
  revoked: boolean;
  publicKeyPem: string;
  devUnlock?: boolean;
}

const DAY = 24 * 60 * 60 * 1000;
/** Local calendar day of a time, as YYYY-MM-DD. */
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysBetween = (fromDay: string, toDay: string) =>
  Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / DAY);

export function evaluateLicense(input: EvaluateInput): LicenseStatus {
  const lastSeen = input.lastSeenAt ? Date.parse(input.lastSeenAt) : NaN;
  const clockBack = Number.isFinite(lastSeen) && input.now.getTime() < lastSeen - CLOCK_BACK_TOLERANCE_MS;
  // Never let a clock moved back stretch an expiry: use the latest time ever seen.
  const effective = Number.isFinite(lastSeen) && lastSeen > input.now.getTime() ? new Date(lastSeen) : input.now;
  const base: LicenseStatus = {
    unlocked: false,
    reason: null,
    machineCode: input.machineCode,
    license: null,
    expiresInDays: null,
    clockBack,
    devUnlocked: false,
  };

  if (input.devUnlock) return { ...base, unlocked: true, devUnlocked: true };
  if (!input.key) return { ...base, reason: 'no-key' };
  const decoded = decodeLicense(input.key, input.publicKeyPem);
  if (!decoded.ok) return { ...base, reason: 'bad-key' };
  const p = decoded.payload;
  const license = { licenseId: p.licenseId, shopId: p.shopId, shopName: p.shopName, expiresAt: p.expiresAt, features: p.features };
  if (normalizeMachineCode(p.machineCode) !== normalizeMachineCode(input.machineCode)) return { ...base, license, reason: 'wrong-machine' };
  if (input.revoked) return { ...base, license, reason: 'revoked' };
  if (p.expiresAt) {
    const today = dayOf(effective);
    if (today > p.expiresAt) return { ...base, license, reason: 'expired' };
    const left = daysBetween(today, p.expiresAt);
    return { ...base, license, unlocked: true, expiresInDays: left <= EXPIRY_WARNING_DAYS ? left : null };
  }
  return { ...base, license, unlocked: true };
}
