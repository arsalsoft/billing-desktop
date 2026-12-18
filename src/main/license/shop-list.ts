// ArsalSoft's shop list: which shops are on, and which computers each may use. Published as
// licenses/shops.json + shops.json.sig (Ed25519, the same key pair as the activation keys) in
// the public repo. The app reads it at start and every hour when online. Offline it uses the
// last list it verified; a never-verified computer asks to connect once. No timers.
import { createPublicKey, verify } from 'node:crypto';
import { normalizeMachineCode } from './codec';

export const SHOP_LIST_URL = 'https://raw.githubusercontent.com/arsalsoft/billing-desktop/main/licenses/shops.json';
export const SHOP_LIST_SIG_URL = `${SHOP_LIST_URL}.sig`;
export const SHOP_LIST_TIMEOUT_MS = 8000;
export const SHOP_LIST_EVERY_MS = 60 * 60 * 1000;

export interface ShopEntry {
  name: string;
  status: 'active' | 'blocked';
  desktops: string[];
  phones: 'any' | string[];
}

export interface ShopList {
  version: number;
  updatedAt: string;
  shops: Record<string, ShopEntry>;
}

/** The list when it is well formed; null otherwise. */
export function parseShopList(text: string): ShopList | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  const l = o as Partial<ShopList>;
  if (!l || typeof l !== 'object' || !Number.isInteger(l.version) || typeof l.shops !== 'object' || l.shops === null) return null;
  for (const s of Object.values(l.shops)) {
    if (!s || (s.status !== 'active' && s.status !== 'blocked') || !Array.isArray(s.desktops)) return null;
  }
  return { version: l.version!, updatedAt: String(l.updatedAt ?? ''), shops: l.shops as Record<string, ShopEntry> };
}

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
  if (!verifyShopList(text, sig, publicKeyPem)) return { ok: false, why: 'signature' };
  const list = parseShopList(text);
  if (!list) return { ok: false, why: 'format' };
  if (highestVersionSeen !== null && list.version < highestVersionSeen) return { ok: false, why: 'older' };
  return { ok: true, list };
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
  | { unlocked: true; shopId: string; shopName: string }
  | { unlocked: false; reason: 'blocked' | 'not-allowed' | 'unknown-shop'; shopId: string | null; shopName: string | null };

/** What a verified list says about this computer. */
export function decideFromList(list: ShopList, shopId: string | null, machineCode: string): ListDecision {
  const found = findShop(list, shopId, machineCode);
  if (!found) return { unlocked: false, reason: 'unknown-shop', shopId, shopName: null };
  const { id, entry } = found;
  if (entry.status === 'blocked') return { unlocked: false, reason: 'blocked', shopId: id, shopName: entry.name };
  const code = normalizeMachineCode(machineCode);
  if (!entry.desktops.some((d) => normalizeMachineCode(d) === code)) return { unlocked: false, reason: 'not-allowed', shopId: id, shopName: entry.name };
  return { unlocked: true, shopId: id, shopName: entry.name };
}

export type Fetcher = (url: string, init: { signal: AbortSignal; cache?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** Both files, or why not (offline / not there). */
export async function fetchShopList(fetcher: Fetcher, timeoutMs = SHOP_LIST_TIMEOUT_MS): Promise<{ ok: true; text: string; sig: string } | { ok: false; why: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const [a, b] = await Promise.all([
      fetcher(`${SHOP_LIST_URL}?t=${Date.now()}`, { signal: ctl.signal, cache: 'no-store' }),
      fetcher(`${SHOP_LIST_SIG_URL}?t=${Date.now()}`, { signal: ctl.signal, cache: 'no-store' }),
    ]);
    if (!a.ok || !b.ok) return { ok: false, why: `http ${a.ok ? b.status : a.status}` };
    return { ok: true, text: await a.text(), sig: await b.text() };
  } catch {
    return { ok: false, why: 'offline' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * After a check: what the app does with the shop. A computer turned off while the shop is
 * open is never cut off mid-bill: it locks once the open bill is saved or closed (pending).
 */
export function afterCheck(unlocked: boolean, shopOpen: boolean, lockPending: boolean): 'open' | 'stay' | 'pending' | 'locked' {
  if (unlocked) return shopOpen ? 'stay' : 'open';
  void lockPending;
  return shopOpen ? 'pending' : 'locked';
}

/** Checks at start, every hour, and every 5 minutes while locked. Returns a stop function. */
export function scheduleChecks(check: () => void, isLocked: () => boolean, timers: { setInterval: typeof setInterval; clearInterval: typeof clearInterval } = globalThis): () => void {
  check();
  const hourly = timers.setInterval(check, SHOP_LIST_EVERY_MS);
  const whileLocked = timers.setInterval(() => {
    if (isLocked()) check();
  }, 5 * 60 * 1000);
  return () => {
    timers.clearInterval(hourly);
    timers.clearInterval(whileLocked);
  };
}
