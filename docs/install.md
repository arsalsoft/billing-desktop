# Installing BillNest

Windows 10 version 1909 (build 18363) or newer, 64-bit. No admin rights needed: the app
installs for the signed-in Windows user.

## One command (recommended)

Open **PowerShell** (Start, type `powershell`, Enter) and paste:

    powershell -ExecutionPolicy Bypass -NoProfile -Command "irm https://arsalsoft.github.io/install.ps1 | iex"

What it does (`install/install.ps1` in this repo):

1. Asks GitHub for the latest release of `arsalsoft/billing-desktop` (TLS 1.2).
2. Downloads `latest.yml` and the setup file to `%TEMP%`.
3. Checks the setup file's SHA-512 against `latest.yml`; a wrong file is deleted and the
   install stops.
4. Runs the setup silently (`/S`), waits, deletes the setup file, and starts the app. It finds
   the installed app from the desktop or start menu shortcut, else from the uninstall entry in
   the registry, else in the usual folder (see below), so it does not depend on a fixed path.
5. Never touches the shop's data in `%APPDATA%\ArsalSoft Billing\`.

Any problem (no internet, download failed, checksum wrong, setup failed) gives a plain
message and exit code 1. Running the command again on an installed computer updates it.

## Installing from the .exe by hand

Download `ArsalSoft-Billing-Setup-<version>.exe` from the GitHub release and double-click it.
The app is not code-signed yet (no certificate), so Windows SmartScreen may show
**"Windows protected your PC"**. Click **More info**, then **Run anyway**. The one-command
install does not show this: files downloaded by PowerShell are not marked as "from the
internet", so SmartScreen does not stop them.

## Where things are

| What | Where |
|---|---|
| The app | `%LOCALAPPDATA%\Programs\shop-billing\BillNest.exe` |
| Shortcuts | Desktop and Start menu: "BillNest" |
| Shop data (database) | `%APPDATA%\ArsalSoft Billing\shop-billing.db` (the app's first name; the folder keeps it so no data ever moves) |
| Shop code / last verified shop list | `%APPDATA%\ArsalSoft Billing\shop.json`, `license\license-state.json` |
| Google Drive sign-in (encrypted) | `%APPDATA%\ArsalSoft Billing\google-token.bin` |
| Google client file (setup day) | `%APPDATA%\ArsalSoft Billing\google-client.json` |
| Safety copies (before updates) | `%APPDATA%\ArsalSoft Billing\safety\` (last 5 kept) |
| Receipt PDFs | `Documents\BillNest\Receipts\` |
| Downloads | `Documents\BillNest\Downloads\` (changeable; a folder chosen before stays) |

The program folder is named `shop-billing` (the package name the first version was built
with). It stays that way: changing it would make updates install a second copy.

`%APPDATA%` is `C:\Users\<user>\AppData\Roaming`. Installing, updating or uninstalling the
app never deletes this folder.

## Setup day over SSH

From the Mac, with the laptop reachable as `shop01` (Windows OpenSSH; paths for the
Windows user the shop uses):

1. Install the app with the one command above (run it in a PowerShell on the laptop, or
   over SSH: `ssh shop01 "powershell -ExecutionPolicy Bypass -NoProfile -Command \"irm https://arsalsoft.github.io/install.ps1 | iex\""`).
2. Start the app once (with internet) and read the **machine code** from the lock screen.
   On the Mac: `npm run shop:allow -- <shop code> <machine code>`, `npm run shop:sign --
   --private <private.pem>`, commit `licenses/shops.json` + `.sig` and push. The app opens
   by itself within 5 minutes (or press "Check again"). Nothing is typed on the laptop. If
   the computer is new to the shop list, also write its shop code once:

       ssh shop01 "echo {\"shopId\": \"shop01\"} > \"AppData/Roaming/ArsalSoft Billing/shop.json\""

   (or type it in "Shop code" on the lock screen; a listed computer is found by its machine
   code anyway).
3. Google Drive backup: copy the Google client file (never in the repo or the installer):

       scp google-client.json "shop01:AppData/Roaming/ArsalSoft Billing/google-client.json"

   Then in the app: Settings > Backup > Connect Google Drive.
4. Old data: copy a copy of the old program's data file to the laptop, for example to the
   Desktop:

       scp shop-data-copy.vyp "shop01:Desktop/shop-data-copy.vyp"

   In the app: Settings > Data > **Import old data**, pick the file. The app imports it into
   a new database, checks it, and switches to it only if the check finds no differences
   (and only if no sales were made in the app yet). The database it replaced is kept in
   `%APPDATA%\ArsalSoft Billing\safety\`.

   Alternatively, a database already imported and checked on the Mac can be copied in
   while the app is **closed**:

       scp imported.db "shop01:AppData/Roaming/ArsalSoft Billing/shop-billing.db"

5. Phones (after the first Google Drive backup has finished): the desktop makes the phone
   pass by itself (Settings > Phones says "Phone pass: ready"), in
   `%APPDATA%\ArsalSoft Billing\phone-pass\shop01-phone-pass.json`. Copy it to the Mac (keep
   it private, never in the repo), then build the shop's phone app and send the APK to the
   shop (see `docs/phone.md`):

       scp "shop01:AppData/Roaming/ArsalSoft Billing/phone-pass/shop01-phone-pass.json" ~/arsalsoft-passes/
       npm run android:shop -- --pass ~/arsalsoft-passes/shop01-phone-pass.json

## Updates

The installed app checks GitHub for a new version at start and every 4 hours (only when
online; no messages when offline), downloads it in the background and shows
"Update ready: restart to finish". If nobody restarts, it installs when the app is closed.
Before installing, it saves a safety copy of the database. If a new version cannot update
the data, the app shows "Update problem, call ArsalSoft", leaves the data as it was and
does not start syncing.

## Making a release (ArsalSoft)

1. `npm run release -- patch` (or `minor`): bumps the version, writes the CHANGELOG entry,
   commits "Release vX.Y.Z" and tags `vX.Y.Z`. Nothing is pushed. Make the CHANGELOG
   entry plain words for shop owners if needed.
2. `git push origin main --follow-tags`.
3. GitHub Actions (`.github/workflows/release.yml`) tests and builds on Windows
   (electron-builder never publishes by itself), then makes ONE GitHub release for the tag
   with `gh` and checks it has exactly the installer, its blockmap and `latest.yml`; the
   run fails if there is more than one release for the tag or any file is missing or extra. Installed apps update
   within 4 hours (or at their next start).

To try the build without releasing: Actions > Release > Run workflow, keep **dry_run** on;
the installer is attached to the run as an artifact.
