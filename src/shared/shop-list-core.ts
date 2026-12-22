// ArsalSoft's shop list, the parts without Node: the desktop (src/main/license/shop-list.ts)
// and the phone (src/phone/license.ts) both use these. Each checks the signature its own way
// (Node's crypto / plain JS), with the same public key.

export const SHOP_LIST_URL = 'https://raw.githubusercontent.com/arsalsoft/billing-desktop/main/licenses/shops.json';
export const SHOP_LIST_SIG_URL = `${SHOP_LIST_URL}.sig`;
export const SHOP_LIST_TIMEOUT_MS = 8000;
export const SHOP_LIST_EVERY_MS = 10 * 60 * 1000;

/**
 * live: the shop's own data. testing: a separate copy to practise on; nothing entered reaches the
 * shop's data, Google Drive or the daily backup (src/main/shop-mode.ts, src/phone/worker.ts).
 */
export type ShopMode = 'live' | 'testing';

export interface ShopEntry {
  name: string;
  status: 'active' | 'blocked';
  desktops: string[];
  phones: 'any' | string[];
  /** Not there (every list before 0.2.7) = live. */
  mode?: ShopMode;
}

/** Only exactly "testing" is testing: anything else is the shop's own data. */
export const shopMode = (e: Pick<ShopEntry, 'mode'>): ShopMode => (e.mode === 'testing' ? 'testing' : 'live');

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
/** A list whose signature was checked: used, unless older than one already seen. */
export function acceptList(
  signatureOk: boolean,
  text: string,
  highestVersionSeen: number | null,
): { ok: true; list: ShopList } | { ok: false; why: 'signature' | 'format' | 'older' } {
  if (!signatureOk) return { ok: false, why: 'signature' };
  const list = parseShopList(text);
  if (!list) return { ok: false, why: 'format' };
  if (highestVersionSeen !== null && list.version < highestVersionSeen) return { ok: false, why: 'older' };
  return { ok: true, list };
}

/**
 * What a verified list says about a phone of a shop. Phones have no machine code:
 * "phones": "any" lets every phone of the shop in; a list names the phones' device ids.
 */
export function decidePhone(
  list: ShopList,
  shopId: string,
  deviceId: string,
): { unlocked: true; shopName: string; mode: ShopMode } | { unlocked: false; reason: 'blocked' | 'not-allowed' | 'unknown-shop'; shopName: string | null } {
  const entry = Object.prototype.hasOwnProperty.call(list.shops, shopId) ? list.shops[shopId] : undefined;
  if (!entry) return { unlocked: false, reason: 'unknown-shop', shopName: null };
  if (entry.status === 'blocked') return { unlocked: false, reason: 'blocked', shopName: entry.name };
  const phones = entry.phones ?? 'any';
  if (phones !== 'any' && !(Array.isArray(phones) && phones.includes(deviceId))) return { unlocked: false, reason: 'not-allowed', shopName: entry.name };
  return { unlocked: true, shopName: entry.name, mode: shopMode(entry) };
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

/** Checks at start, every 10 minutes, and every 5 minutes while locked. Returns a stop function. */
export function scheduleChecks(check: () => void, isLocked: () => boolean, timers: { setInterval: typeof setInterval; clearInterval: typeof clearInterval } = globalThis): () => void {
  check();
  const regular = timers.setInterval(check, SHOP_LIST_EVERY_MS);
  const whileLocked = timers.setInterval(() => {
    if (isLocked()) check();
  }, 5 * 60 * 1000);
  return () => {
    timers.clearInterval(regular);
    timers.clearInterval(whileLocked);
  };
}
