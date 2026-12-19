// How long the app's own internet calls (Google Drive / Sheets sign-in and sync, ArsalSoft's shop
// list) wait for each address of a server before trying the next.
//
// Node tries a server's addresses one after another and by default gives each only 250 ms. On a
// slow link (a phone hotspot takes about 0.6 s to reach Google) where IPv6 is offered but goes
// nowhere, it gives up on the working IPv4 address after 250 ms, then waits on IPv6 until the call
// fails ("fetch failed"). Browsers wait longer, so the same laptop signs in to Google fine in Chrome.
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';

export const ADDRESS_ATTEMPT_MS = 2500;

export function tuneNetwork(): void {
  setDefaultAutoSelectFamilyAttemptTimeout(ADDRESS_ATTEMPT_MS);
}
