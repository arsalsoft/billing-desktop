export const FORMAT_VERSION: number;
export function normalizeMachineCode(text: string | null | undefined): string | null;
export function generateKeyPair(): { privatePem: string; publicPem: string };
export function makeLicense(o: {
  privatePem: string;
  shopId: string;
  shopName: string;
  machine: string;
  expires?: string | null;
  features?: string[];
  issuedAt?: string;
  licenseId?: string;
}): string;
export function inspectLicense(
  key: string,
  o?: { publicPem?: string; machine?: string; today?: string },
):
  | { ok: false; problem: string }
  | { ok: true; payload: Record<string, unknown>; signatureValid: boolean | null; machineMatches: boolean | null; expired: boolean | null };
