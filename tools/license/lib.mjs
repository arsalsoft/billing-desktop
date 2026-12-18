// License keys for Billing by ArsalSoft. Plain Node (no app code), used by the CLI tools.
// Key = base64url(payload JSON) + "." + base64url(Ed25519 signature of those JSON bytes).
// The app checks keys with only the PUBLIC key (src/main/license/public-key.ts).
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';

export const FORMAT_VERSION = 1;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64url = (s) => Buffer.from(s, 'base64url');

/** '7f3a91c2-0b5e44d8' -> '7F3A-91C2-0B5E-44D8', or null if it is not 16 hex characters. */
export function normalizeMachineCode(text) {
  const hex = String(text ?? '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 16) return null;
  return hex.match(/.{4}/g).join('-');
}

export function generateKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

/** Makes an activation key. expires: 'YYYY-MM-DD' or null. */
export function makeLicense({ privatePem, shopId, shopName, machine, expires = null, features = [], issuedAt, licenseId }) {
  if (!shopId || !/^[A-Za-z0-9_.-]{1,40}$/.test(shopId)) throw new Error('shop id: 1-40 letters, digits, - _ .');
  if (!shopName || String(shopName).length > 100) throw new Error('shop name is needed (at most 100 characters)');
  const machineCode = normalizeMachineCode(machine);
  if (!machineCode) throw new Error('machine code must be 16 hex characters, e.g. 7F3A-91C2-0B5E-44D8');
  if (expires !== null && expires !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expires) || Number.isNaN(Date.parse(`${expires}T00:00:00Z`))) throw new Error('expires must be YYYY-MM-DD');
  }
  const payload = {
    v: FORMAT_VERSION,
    licenseId: licenseId ?? randomUUID(),
    shopId,
    shopName: String(shopName),
    machineCode,
    issuedAt: issuedAt ?? new Date().toISOString().slice(0, 10),
    expiresAt: expires ?? null,
    features: Array.isArray(features) ? features.map(String) : [],
  };
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const signature = sign(null, bytes, createPrivateKey(privatePem));
  return `${b64url(bytes)}.${b64url(signature)}`;
}

/** What is inside a key, and whether it is valid (signature, machine, expiry). */
export function inspectLicense(key, { publicPem, machine, today } = {}) {
  const text = String(key ?? '').trim();
  const parts = text.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, problem: 'not a key (expected two parts joined by ".")' };
  let payload;
  const bytes = fromB64url(parts[0]);
  try {
    payload = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, problem: 'the first part is not readable' };
  }
  const result = { ok: true, payload, signatureValid: null, machineMatches: null, expired: null };
  if (publicPem) {
    try {
      result.signatureValid = verify(null, bytes, createPublicKey(publicPem), fromB64url(parts[1]));
    } catch {
      result.signatureValid = false;
    }
  }
  if (machine) result.machineMatches = normalizeMachineCode(machine) === payload.machineCode;
  const day = today ?? new Date().toISOString().slice(0, 10);
  result.expired = payload.expiresAt ? day > payload.expiresAt : false;
  return result;
}
