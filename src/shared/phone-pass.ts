// The phone pass: what a shop's phone app needs to reach the shop's Google Drive without a
// Google sign-in on the phone. Made by the desktop (Settings > Phones > Make phone pass), saved
// only to a file the owner picks, built into that shop's APK by ArsalSoft. It holds a refresh
// token and the client secret: never put one in the repo, a log, Drive or a public release.

export const PHONE_PASS_KIND = 'arsalsoft-phone-pass';

export interface PhonePass {
  kind: typeof PHONE_PASS_KIND;
  v: 1;
  shopId: string;
  shopName: string;
  /** The "Sync" spreadsheet (tabs changes, devices) and the shop's root folder in Drive. */
  spreadsheetId: string;
  folderId: string;
  /** The same Google OAuth client as the desktop (drive.file sees the files it made). */
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  madeAt: string;
}

const SHOP_ID = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const GOOGLE_ID = /^[A-Za-z0-9_-]{10,200}$/;

/** The pass when the text is a whole, well-formed pass; otherwise what is wrong with it. */
export function parsePhonePass(text: string): { ok: true; pass: PhonePass } | { ok: false; error: string } {
  let o: Partial<PhonePass>;
  try {
    o = JSON.parse(text) as Partial<PhonePass>;
  } catch {
    return { ok: false, error: 'The phone pass is not a phone pass file.' };
  }
  if (!o || typeof o !== 'object' || o.kind !== PHONE_PASS_KIND) return { ok: false, error: 'The phone pass is not a phone pass file.' };
  if (o.v !== 1) return { ok: false, error: 'This phone pass is from a newer app.' };
  if (typeof o.shopId !== 'string' || !SHOP_ID.test(o.shopId)) return { ok: false, error: 'The phone pass has no shop code.' };
  if (typeof o.spreadsheetId !== 'string' || !GOOGLE_ID.test(o.spreadsheetId)) return { ok: false, error: 'The phone pass has no sync sheet.' };
  if (typeof o.folderId !== 'string' || !GOOGLE_ID.test(o.folderId)) return { ok: false, error: 'The phone pass has no Drive folder.' };
  if (typeof o.clientId !== 'string' || !o.clientId || typeof o.clientSecret !== 'string' || !o.clientSecret) {
    return { ok: false, error: 'The phone pass has no Google client.' };
  }
  if (typeof o.refreshToken !== 'string' || o.refreshToken.length < 10) return { ok: false, error: 'The phone pass has no Google access.' };
  return {
    ok: true,
    pass: {
      kind: PHONE_PASS_KIND,
      v: 1,
      shopId: o.shopId,
      shopName: typeof o.shopName === 'string' ? o.shopName : o.shopId,
      spreadsheetId: o.spreadsheetId,
      folderId: o.folderId,
      clientId: o.clientId,
      clientSecret: o.clientSecret,
      refreshToken: o.refreshToken,
      madeAt: typeof o.madeAt === 'string' ? o.madeAt : '',
    },
  };
}

export const phonePassText = (p: PhonePass) => `${JSON.stringify(p, null, 2)}\n`;

/**
 * At start: the pass built into this APK (shop APK) or the one kept from before (after an update
 * APK, which carries none). A different built-in pass (a new shop APK after a lost phone)
 * replaces the kept one; one shop's APK never takes over another shop's phone data.
 */
export function choosePass(
  builtIn: string | null,
  kept: string | null,
): { ok: true; pass: PhonePass; keep: boolean } | { ok: false; error: string } {
  const old = kept ? parsePhonePass(kept) : null;
  const fresh = builtIn ? parsePhonePass(builtIn) : null;
  if (fresh && !fresh.ok) return fresh;
  if (fresh?.ok) {
    if (old?.ok && old.pass.shopId !== fresh.pass.shopId) {
      return { ok: false, error: `This app is for ${fresh.pass.shopName}, but this phone already has ${old.pass.shopName}'s data. Call ArsalSoft.` };
    }
    const same = old?.ok && phonePassText(old.pass) === phonePassText(fresh.pass);
    return { ok: true, pass: fresh.pass, keep: !same };
  }
  if (old?.ok) return { ok: true, pass: old.pass, keep: false };
  return { ok: false, error: "This app is not set up for a shop yet. Install your shop's app from ArsalSoft." };
}

/** The desktop's pass for its phones; an error text when the desktop is not ready to make one. */
export function buildPhonePass(o: {
  shopId: string | null;
  shopName: string;
  client: { clientId: string; clientSecret: string } | null;
  refreshToken: string | null;
  folderId: string | null;
  spreadsheetId: string | null;
  now: string;
}): { ok: true; pass: PhonePass } | { ok: false; error: string } {
  if (!o.shopId) return { ok: false, error: 'This computer has no shop code yet. Call ArsalSoft.' };
  if (!o.client || !o.refreshToken) return { ok: false, error: 'Connect Google Drive first (Settings > Backup).' };
  if (!o.folderId || !o.spreadsheetId) return { ok: false, error: 'Wait for the first backup to Google Drive to finish, then try again.' };
  const r = parsePhonePass(
    phonePassText({
      kind: PHONE_PASS_KIND,
      v: 1,
      shopId: o.shopId,
      shopName: o.shopName || o.shopId,
      spreadsheetId: o.spreadsheetId,
      folderId: o.folderId,
      clientId: o.client.clientId,
      clientSecret: o.client.clientSecret,
      refreshToken: o.refreshToken,
      madeAt: o.now,
    }),
  );
  return r;
}
