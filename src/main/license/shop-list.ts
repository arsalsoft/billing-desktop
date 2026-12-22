// ArsalSoft's shop list: which shops are on, and which computers each may use. Published as
// licenses/shops.json + shops.json.sig (Ed25519, the same key pair as the activation keys) in
// the public repo. The app reads it at start and every 10 minutes when online. Offline it uses the
// last list it verified; a never-verified computer asks to connect once. No timers.
import { createPublicKey, verify } from 'node:crypto';
import { normalizeMachineCode } from './codec';
import { acceptList, shopMode, type ShopEntry, type ShopList, type ShopMode } from '../../shared/shop-list-core';

export {
  SHOP_LIST_URL,
  SHOP_LIST_SIG_URL,
  SHOP_LIST_TIMEOUT_MS,
  SHOP_LIST_EVERY_MS,
  parseShopList,
  acceptList,
  decidePhone,
  fetchShopList,
  afterCheck,
  scheduleChecks,
  shopMode,
  type ShopEntry,
  type ShopList,
  type ShopMode,
  type Fetcher,
} from '../../shared/shop-list-core';

/** True when sigBase64 is ArsalSoft's signature of exactly these bytes. */
export function verifyShopList(text: string, sigBase64: string, publicKeyPem: string): boolean {
  try {
    const sig = Buffer.from(sigBase64.trim(), 'base64');
    if (sig.length !== 64) return false;
    return verify(null, Buffer.from(text, 'utf8'), createPublicKey(publicKeyPem), sig);
  } catch {
    return false;
  }
}

/** A verified list, or why it is not used. */
export function readSignedList(
  text: string,
  sig: string,
  publicKeyPem: string,
  highestVersionSeen: number | null,
): { ok: true; list: ShopList } | { ok: false; why: 'signature' | 'format' | 'older' } {
  return acceptList(verifyShopList(text, sig, publicKeyPem), text, highestVersionSeen);
}

/** The shop this computer belongs to: the one it is listed under, else its shop code. */
export function findShop(list: ShopList, shopId: string | null, machineCode: string): { id: string; entry: ShopEntry } | null {
  const code = normalizeMachineCode(machineCode);
  const listed = (e: ShopEntry) => e.desktops.some((d) => normalizeMachineCode(d) === code);
  if (shopId && list.shops[shopId] && listed(list.shops[shopId])) return { id: shopId, entry: list.shops[shopId] };
  for (const [id, entry] of Object.entries(list.shops)) if (listed(entry)) return { id, entry };
  if (shopId && list.shops[shopId]) return { id: shopId, entry: list.shops[shopId] };
  return null;
}

export type ListDecision =
  | { unlocked: true; shopId: string; shopName: string; mode: ShopMode }
  | { unlocked: false; reason: 'blocked' | 'not-allowed' | 'unknown-shop'; shopId: string | null; shopName: string | null };

/** What a verified list says about this computer. */
export function decideFromList(list: ShopList, shopId: string | null, machineCode: string): ListDecision {
  const found = findShop(list, shopId, machineCode);
  if (!found) return { unlocked: false, reason: 'unknown-shop', shopId, shopName: null };
  const { id, entry } = found;
  if (entry.status === 'blocked') return { unlocked: false, reason: 'blocked', shopId: id, shopName: entry.name };
  const code = normalizeMachineCode(machineCode);
  if (!entry.desktops.some((d) => normalizeMachineCode(d) === code)) return { unlocked: false, reason: 'not-allowed', shopId: id, shopName: entry.name };
  return { unlocked: true, shopId: id, shopName: entry.name, mode: shopMode(entry) };
}
