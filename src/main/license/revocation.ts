// The public list of turned-off licenses. Being offline never locks the app.
import { REVOCATION_TIMEOUT_MS, REVOCATION_URL } from './constants';

export type RevocationCheck =
  | { ok: true; ids: Set<string> }
  | { ok: false; why: 'offline' | 'http' | 'broken' };

export type Fetcher = (url: string, init: { signal: AbortSignal; cache?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** Accepts { "revoked": ["id", { "id": "x" }, ...] } or a plain array. */
export function parseRevocationList(text: string): Set<string> | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const list = Array.isArray(data) ? data : (data as { revoked?: unknown })?.revoked;
  if (!Array.isArray(list)) return null;
  const ids = new Set<string>();
  for (const entry of list) {
    if (typeof entry === 'string') ids.add(entry.trim());
    else if (entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string') ids.add((entry as { id: string }).id.trim());
  }
  return ids;
}

export async function fetchRevocations(fetcher: Fetcher, url = REVOCATION_URL, timeoutMs = REVOCATION_TIMEOUT_MS): Promise<RevocationCheck> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetcher(url, { signal: ctl.signal, cache: 'no-store' });
    if (!res.ok) return { ok: false, why: 'http' };
    const ids = parseRevocationList(await res.text());
    return ids ? { ok: true, ids } : { ok: false, why: 'broken' };
  } catch {
    return { ok: false, why: 'offline' };
  } finally {
    clearTimeout(timer);
  }
}

export const isRevoked = (ids: Set<string>, license: { licenseId: string; shopId: string }) =>
  ids.has(license.licenseId) || ids.has(license.shopId);
