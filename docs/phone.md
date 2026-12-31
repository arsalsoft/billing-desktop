# Phone app (Android)

The shop's phones run the same screens and the same data code as the desktop, wrapped for
Android with Capacitor. The phone keeps its own copy of the shop data (SQLite, works offline) and
meets the desktop in the shop's Google Drive, through the same sync as the desktop (task 005).

- No login, no PIN (unless the owner turns PINs on in the desktop app), no QR, no Google sign-in.
- One APK per shop. The same APK works on any number of that shop's phones.
- First open: the phone joins the shop ("devices" tab in the Sync sheet) and reads the shop's whole
  history from Drive (progress bar). It needs the internet once for that, then works offline too.
- Each phone numbers its own bills: the first phone `M1-1, M1-2…`, the second `M2-1…`.
- ArsalSoft's shop list (`licenses/shops.json`, see `docs/activation.md`) turns the phones off
  and on with the shop: `"phones": "any"` lets every phone of an active shop in. Its testing mode
  puts the phones on a practice copy too (`src/phone/worker.ts`); nothing entered there is sent.
- Updates: on start and every 4 hours the phone looks at the latest GitHub release. A newer
  update APK is downloaded and checked (SHA-512), then "Update ready: Install" shows. Android asks
  the user to tap Install once. Never while a bill is being typed.
- Not on the phone (the shop computer does these): printing and PDFs, sharing, reminders,
  downloads (Excel), the second backup, the old data import, Google Drive sign-in, phone passes.
  Their buttons are not shown on the phone at all. The one list of these is `CAN` in
  `src/renderer/src/platform.ts`; screens show such a button only when its capability is true.
  Keyboard hints (key labels, the key bar, "(Ctrl+F)" in boxes, "Double-click to open") are in
  the same list (`keyHints`): use `withKeys` / `keyHint` / `<Kbd>`, never write a key into a text.
- Fingers (`src/phone/touch.ts`, the one place for it): one tap on a list row opens it (Bills,
  Records, Documents, statements, report rows). Lists with a card for the selected row (the left
  pane of Parties, Items, Cash and bank): the first tap selects and shows the card, a tap on
  that row again opens it. The end of a swipe never selects or opens. "Opens" is the row's own
  double-click action. No box gets the cursor by itself on the phone (so no keyboard or party
  list pops up when a bill opens); a tapped box does, and the next box after it while typing.
  The back button closes an open dialog first.
- The phone writes no day sheets in Drive. The desktop does it for the phone: when it reads a
  phone's sales, payments, items or parties from the Sync sheet, it writes them to that date's
  day sheet, with its own (local table `sync_day_queue`: each phone change once, never twice
  even when read again). So the day sheets list every bill from the computer and the phones.

## Two kinds of APK

| | Shop APK | Update APK |
|---|---|---|
| Name | `ArsalSoft-Billing-<shop>-<version>.apk` | `ArsalSoft-Billing-android-<version>.apk` |
| Holds | that shop's phone pass | no shop data |
| Made | on ArsalSoft's computer only | by the release workflow |
| Goes | to that shop only (WhatsApp) | GitHub release, with `android-latest.json` |

Both have the package id `com.arsalsoft.billing` and are signed with the same ArsalSoft key, so
the update APK installs over a shop APK and keeps the stored pass and the shop data. On first
open the shop APK copies its pass into the app's private storage. A newer shop APK for the same
shop (a new pass) replaces it. Another shop's APK is refused on a phone that has a shop already.

## The phone pass

The desktop makes it by itself, with no step for the owner, as soon as Google Drive backup is
connected and the first backup has made the shop's Drive folder and Sync sheet. It lives only in
the app's own data folder, readable by that Windows user only:

`%APPDATA%\ArsalSoft Billing\phone-pass\<shop>-phone-pass.json` (e.g. `shop01-phone-pass.json`)

Never in Documents, Drive, GitHub or a log (`src/main/sync/phone-pass-file.ts`). It is written
again only when what is in it would change (Drive connected again, a new refresh token, a new
Drive folder, the shop code or name changed), otherwise left as it is; a computer connected
before this version makes it on its next start. Disconnecting Drive deletes it.
Settings > Phones (owner only) says "Phone pass: ready (made <date>)" or "Phone pass: waiting for
Google Drive"; **Save a copy…** there saves it where the owner picks (the save dialog), for the
rare case it is needed by hand. No request from the screens ever answers with the pass itself;
a salesman gets neither the status nor a copy. It holds:
shop id and name, the Sync spreadsheet id, the Drive folder id, the Google OAuth client id and
secret (from the desktop's `google-client.json`) and the desktop's refresh token (`drive.file`).
The phone uses the same OAuth client, so it sees the files the desktop app made.

It opens the shop's data: keep it private. The desktop and its phones share one Google grant.

How ArsalSoft collects it for the shop APK (after Settings > Phones says "ready"), the same way
as the setup in `docs/install.md`:

    scp "shop01:AppData/Roaming/ArsalSoft Billing/phone-pass/shop01-phone-pass.json" ~/arsalsoft-passes/
    npm run android:shop -- --pass ~/arsalsoft-passes/shop01-phone-pass.json

Without a build, from the update APK of a release (same key; adds the pass and signs again, 2 seconds):

    npm run android:shop -- --pass ~/arsalsoft-passes/shop01-phone-pass.json --from ArsalSoft-Billing-android-<version>.apk


Never by WhatsApp, email or a shared folder; never into the repo.

A lost phone:
1. Shut that phone out of the app at once: in `licenses/shops.json` set the shop's `"phones"` to
   the device ids of the phones it keeps (column A of the "devices" tab in the Sync sheet), sign
   and publish. Other phones keep working. (Or block the whole shop for a moment.)
2. End the old Google access: the owner opens their Google Account > Security > Third-party
   connections and removes BillNest ("ArsalSoft Billing" on Google's page). Getting a new token alone does not end the old one.
3. Desktop: Settings > Backup > Connect again. The phone pass is made again by itself (a new
   token); collect it as above.
4. Build a new shop APK from the new pass and install it over the app on the kept phones (their
   data stays). Put `"phones"` back to `"any"` if wanted.

## Commands (ArsalSoft's computer)

Needs JDK 21 and the Android SDK (platform 36). On the Mac:
`brew install openjdk@21 && brew install --cask android-commandlinetools`, then
`sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0"`. The build script finds
the Homebrew paths itself; elsewhere set `JAVA_HOME` and `ANDROID_HOME`.

```sh
# the shop APK (keystore variables set, see below)
npm run android:shop -- --pass "<path>/shop01-phone-pass.json"
#   -> dist-android/ArsalSoft-Billing-shop01-<version>.apk

# the update APK + android-latest.json (CI does this on a release)
npm run android:generic
```

Signing: `ARSALSOFT_ANDROID_KEYSTORE` (path), `ARSALSOFT_ANDROID_STORE_PASSWORD`,
`ARSALSOFT_ANDROID_KEY_ALIAS`, `ARSALSOFT_ANDROID_KEY_PASSWORD`. Without them the APK is signed
with the throwaway debug key and the build says so: such an APK is for tests only, it cannot be
updated by the real update APK. The build prints the signing certificate's SHA-256: the shop APK
and the update APK must show the same one.

The script puts the pass into the Android project only for the build and removes it (and Gradle's
build folder) right after. `dist-android/`, `*.apk`, `*-phone-pass.json`, keystores and
`android/app/src/main/assets/shop-pass.json` are git-ignored.

## How it is built

- `src/phone/`: the phone's start (`main.tsx`), its `window.shop` (`bridge.ts`), the data worker
  (`worker.ts`: SQLite WebAssembly kept in the app's private storage, with the shared
  `src/db` code and the shared sync engine), the turn-off switch (`license.ts`), the updater
  (`updater.ts`), the phone layout (`phone.css`, lists as cards `cards.ts`).
- `src/db/core.ts`: schema, migrations and set-up for both drivers; `src/db/wasm-sqlite.ts`
  makes SQLite WebAssembly look like better-sqlite3 to the shared code. The data tests run on
  both drivers (`vitest` project `phone-db`).
- `android/`: the Capacitor project. `ShopAppPlugin.java`: the built-in pass, the update
  download (SHA-512 worked out on the phone) and Android's installer.
- Phone screens (made-up shop, fake Google, test key):
  `npm run native:node && npx tsx scripts/phone-screens.ts <folder>` (`PHONE_SCREENS_SMALL=1`
  for a small shop). It runs the whole phone flow: join, first read, a sale, turn-off, connect once,
  and every screen at 360 and 412 wide (`<folder>/360`, `<folder>/412`), checked for anything
  cut off, off the edge or overlapping (`scripts/phone-layout.ts`; it exits with an error if
  there is any).
- The phone pass made by itself, Save a copy…, next start, Disconnect, in the built desktop
  (made-up shop, fake Google):
  `npx electron-vite build && npm run native:electron && node scripts/phone-pass-check.mjs <folder>`.
- Android 8.0 (API 26) or newer; arm64 and armv7. The phone needs an up-to-date
  "Android System WebView" (Play Store) for the app's storage.
