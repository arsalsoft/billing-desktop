// ArsalSoft's shop list (licenses/shops.json + shops.json.sig): which shops are on and which
// computers each may use. Plain Node, used by tools/license/shops.mjs and the tests.
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { normalizeMachineCode } from './lib.mjs';

export const EMPTY_LIST = { version: 0, updatedAt: '', shops: {} };

const SHOP_ID = /^[a-z0-9][a-z0-9_-]{1,39}$/;

/** The list as text, the way it is published (signed bytes). */
export const listText = (list) => `${JSON.stringify(list, null, 2)}\n`;

export function addShop(list, shopId, name) {
  if (!SHOP_ID.test(shopId ?? '')) throw new Error('shop id: 2-40 small letters, digits, - or _ (e.g. shop01)');
  if (!name || String(name).length > 100) throw new Error('shop name is needed (at most 100 characters)');
  if (list.shops[shopId]) throw new Error(`${shopId} is already in the list`);
  return { ...list, shops: { ...list.shops, [shopId]: { name: String(name), status: 'active', desktops: [], phones: 'any' } } };
}

const shop = (list, shopId) => {
  const s = list.shops[shopId];
  if (!s) throw new Error(`${shopId} is not in the list (npm run shop:add -- ${shopId} "Shop name")`);
  return s;
};
const withShop = (list, shopId, patch) => ({ ...list, shops: { ...list.shops, [shopId]: { ...shop(list, shopId), ...patch } } });

export function allowDesktop(list, shopId, machine) {
  const code = normalizeMachineCode(machine);
  if (!code) throw new Error('machine code must be 16 hex characters, e.g. 4CC0-DBD6-D47C-F5C8');
  const s = shop(list, shopId);
  if (s.desktops.includes(code)) return list;
  return withShop(list, shopId, { desktops: [...s.desktops, code] });
}

export function disallowDesktop(list, shopId, machine) {
  const code = normalizeMachineCode(machine);
  if (!code) throw new Error('machine code must be 16 hex characters');
  const s = shop(list, shopId);
  if (!s.desktops.includes(code)) throw new Error(`${code} is not allowed for ${shopId}`);
  return withShop(list, shopId, { desktops: s.desktops.filter((d) => d !== code) });
}

export const blockShop = (list, shopId) => withShop(list, shopId, { status: 'blocked' });
export const unblockShop = (list, shopId) => withShop(list, shopId, { status: 'active' });

/** testing: the shop practises on a copy of its data; live: its own data (also "production"). */
export function setMode(list, shopId, mode) {
  const m = { testing: 'testing', test: 'testing', live: 'live', production: 'live' }[String(mode ?? '').toLowerCase()];
  if (!m) throw new Error('mode: testing or live');
  return withShop(list, shopId, { mode: m });
}

/** Next version, today's time, and the signature of exactly the text written. */
export function signList(list, privatePem, now = new Date()) {
  const next = { ...list, version: (list.version ?? 0) + 1, updatedAt: now.toISOString() };
  const text = listText(next);
  const sig = sign(null, Buffer.from(text, 'utf8'), createPrivateKey(privatePem)).toString('base64');
  return { list: next, text, sig: `${sig}\n` };
}

export function verifyListText(text, sig, publicPem) {
  try {
    const s = Buffer.from(String(sig).trim(), 'base64');
    return s.length === 64 && verify(null, Buffer.from(text, 'utf8'), createPublicKey(publicPem), s);
  } catch {
    return false;
  }
}
