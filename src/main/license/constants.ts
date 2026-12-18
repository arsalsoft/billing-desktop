/** Public list of turned-off licenses (see licenses/README.md in the repo). */
export const REVOCATION_URL = 'https://raw.githubusercontent.com/arsalsoft/billing-desktop/main/licenses/revoked.json';
export const REVOCATION_TIMEOUT_MS = 5000;
/** Warn this many days before a key expires. */
export const EXPIRY_WARNING_DAYS = 15;
/** The clock may go back this much (time zone changes, small fixes) before we warn. */
export const CLOCK_BACK_TOLERANCE_MS = 2 * 24 * 60 * 60 * 1000;
