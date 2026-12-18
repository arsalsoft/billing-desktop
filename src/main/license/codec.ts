// Reading and checking activation keys. Same format as tools/license/lib.mjs:
// base64url(payload JSON) + "." + base64url(Ed25519 signature of those JSON bytes).
import { createPublicKey, verify } from 'node:crypto';

export interface LicensePayload {
  v: number;
  licenseId: string;
  shopId: string;
  shopName: string;
  /** XXXX-XXXX-XXXX-XXXX */
  machineCode: string;
  /** YYYY-MM-DD */
  issuedAt: string;
  /** YYYY-MM-DD (last valid day) or null = never expires */
  expiresAt: string | null;
  features: string[];
}

export type DecodeResult = { ok: true; payload: LicensePayload } | { ok: false; reason: 'format' | 'signature' };

/** '7f3a91c20b5e44d8' -> '7F3A-91C2-0B5E-44D8'; null if not 16 hex characters. */
export function normalizeMachineCode(text: string | null | undefined): string | null {
  const hex = String(text ?? '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 16) return null;
  return hex.match(/.{4}/g)!.join('-');
}

function isPayload(p: unknown): p is LicensePayload {
  const o = p as Record<string, unknown>;
  return (
    !!o &&
    typeof o === 'object' &&
    o.v === 1 &&
    typeof o.licenseId === 'string' &&
    typeof o.shopId === 'string' &&
    typeof o.shopName === 'string' &&
    typeof o.machineCode === 'string' &&
    typeof o.issuedAt === 'string' &&
    (o.expiresAt === null || (typeof o.expiresAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.expiresAt))) &&
    Array.isArray(o.features)
  );
}

/** Checks the signature with the public key and reads the payload. Never throws. */
export function decodeLicense(key: string, publicKeyPem: string): DecodeResult {
  const parts = String(key ?? '').trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1] || !/^[A-Za-z0-9_-]+$/.test(parts[0] + parts[1])) {
    return { ok: false, reason: 'format' };
  }
  const bytes = Buffer.from(parts[0], 'base64url');
  const signature = Buffer.from(parts[1], 'base64url');
  let valid = false;
  try {
    valid = verify(null, bytes, createPublicKey(publicKeyPem), signature);
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'signature' };
  let payload: unknown;
  try {
    payload = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, reason: 'format' };
  }
  if (!isPayload(payload)) return { ok: false, reason: 'format' };
  return { ok: true, payload };
}
