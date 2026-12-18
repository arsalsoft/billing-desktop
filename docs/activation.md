# Activation: controlled from ArsalSoft's side

Nobody types activation keys any more. ArsalSoft turns shops and computers on and off in a
signed list in this repo; the app reads it at start and every hour when online (every 5
minutes while it is locked).

## The shop list

`licenses/shops.json` + `licenses/shops.json.sig` (Ed25519 signature of the exact file, made
with ArsalSoft's private key; the app has only the public key in `src/main/license/public-key.ts`):

    { "version": 3, "updatedAt": "...", "shops": {
        "shop01": { "name": "Shop 01", "status": "active", "desktops": ["4CC0-DBD6-D47C-F5C8"], "phones": "any" } } }

- **active + this computer's machine code listed** → the app opens.
- **blocked** → "This shop's licence is turned off. Call ArsalSoft." An open bill is never cut
  off: the app locks once it is saved or closed.
- **machine code not listed** → lock screen with the machine code and shop code, "Call ArsalSoft
  to turn this computer on". It opens by itself at the next check after it is added ("Check
  again" checks at once).
- **Unsigned, wrongly signed, changed or broken file** → ignored. A list with a lower `version`
  than one already seen on this computer is ignored (no going back to an older list).
- **Offline** → the last verified list decides, with no time limit and no warnings. A computer
  that has never verified a list (and has no old key) shows "Connect to the internet once".
- **The shop of a computer**: the shop it is listed under; else `shop.json` in the app data
  folder (`{"shopId": "shop01"}`, setup day or the lock screen's "Shop code"); else the shop id
  in an old activation key.
- **Old activation keys** (the first laptop) keep working exactly as before until the list is
  reached once; after that the list decides. `revoked.json` is still read for this release.

## Arslan's side (never commits or pushes by itself)

    npm run shop:add -- shop02 "Shop name"
    npm run shop:allow -- shop02 1A2B-3C4D-5E6F-7A8B        (shop:disallow to take a computer off)
    npm run shop:block -- shop02                            (shop:unblock to turn it on again)
    npm run shop:sign -- --private ~/arsalsoft-keys/private.pem
    npm run shop:show                                       (SIGNED, valid / NOT SIGNED)
    git add licenses/shops.json licenses/shops.json.sig && git commit -m "Shop list" && git push

`shop:sign` adds 1 to `version`, sets `updatedAt`, writes the `.sig`, and refuses a private key
that does not match the app's public key.

---

# Before (activation keys, still read for the first laptop)


The app opens only on a computer ArsalSoft has activated. A copy of the installed app
or of its data folder on another computer opens locked.

## How it works

1. **Machine code.** On Windows the app reads the registry `MachineGuid`, the serial of
   the system disk, the board serial and the CPU id (PowerShell `Get-CimInstance`). It
   hashes them with SHA-256 and shows the first 16 hex characters: `7F3A-91C2-0B5E-44D8`.
   Parts that cannot be read are left out; reading never stops the app. The parts are
   remembered (per `MachineGuid`) so the code stays the same across reboots and updates.
2. **Activation key.** One line: `base64url(payload) + "." + base64url(signature)`. The
   payload is `{ v, licenseId, shopId, shopName, machineCode, issuedAt, expiresAt|null,
   features }`, signed with Ed25519. The app holds only the PUBLIC key
   (`src/main/license/public-key.ts`). The private key never goes into this repo.
3. **Every start** the app checks: signature valid, machine code matches, not expired,
   not turned off. The key and a small state file live in the app data folder
   (`<userData>/license/activation.key`, `license-state.json`).
4. **Locked** means: the lock screen only. The database is not opened, migrated or
   changed; every data and printing request is refused. Activating opens everything as
   before.
5. **Turned off.** When online, on start the app reads
   `https://raw.githubusercontent.com/arsalsoft/billing-desktop/main/licenses/revoked.json`
   (5 second timeout). If the license id or shop id is listed, it locks with "This license
   was turned off, call ArsalSoft". Offline, unreachable or a broken file: it keeps
   working (and keeps the last good result). See `licenses/README.md`.
6. **Expiry** (optional per key): a banner from 15 days before, locked after the date.
   `expiresAt` null = never.
7. **Clock.** The app remembers the latest time it has seen. If the clock is more than
   2 days earlier, it shows "Check the computer's date", and the expiry is still counted
   from the latest time seen.
8. **Development.** Running from source, `ARSALSOFT_DEV_UNLOCK=1` skips the lock,
   `ARSALSOFT_DEV_MACHINE_CODE` shows a made-up code, `ARSALSOFT_DEV_NO_REVOCATION=1`
   skips the online check. A packaged build ignores all three.

## Making keys (Arslan)

Once, make the real key pair, outside this folder, and keep `private.pem` safe and
backed up (anyone with it can make keys; if it is lost, no new keys can be made for
installed apps):

    npm run license:keygen -- /path/outside/the/repo/arsalsoft-keys

Paste the printed public key into `src/main/license/public-key.ts` (`PUBLIC_KEY_PEM`) and
set `PUBLIC_KEY_IS_TEST = false`. Build and install that version.

For each shop computer, take the machine code from its lock screen:

    npm run license:make -- --private /path/outside/the/repo/arsalsoft-keys/private.pem \
      --shop-id shop01 --shop-name "Shop name" --machine 7F3A-91C2-0B5E-44D8 [--expires 2027-12-31]

Send the printed key to the shop; they paste it into the lock screen.

To see what is in a key and whether it fits a computer:

    npm run license:check -- <key> --machine 7F3A-91C2-0B5E-44D8

To turn a license off: add its license id (or the shop id) to `licenses/revoked.json`,
commit and push.
