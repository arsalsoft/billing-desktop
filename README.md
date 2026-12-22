# BillNest

Desktop billing and stock app for the shop (Windows 10).
Electron + React + TypeScript, SQLite through better-sqlite3.

## Setup

    npm install

## Run

    ARSALSOFT_DEV_UNLOCK=1 npm run dev   # opens the app window from source, lock skipped

Set `SHOP_BILLING_DB=/path/to/copy.db` to open another database file
(for checks on a copy). Otherwise the app uses its own file in the user
data folder.

## Test

    npm test             # Vitest (rebuilds the SQLite module for Node if needed)
    npm run typecheck

Optional check on a copy of real imported data (the file is copied to a
temp folder first):

    SHOP_IMPORTED_DB=/path/to/imported.db npm test

Hand check with the keyboard and screenshots (build first, use a copy):

    npx electron-vite build
    node scripts/hand-check.mjs <database copy> <screenshot folder>

Sample receipt PDFs for every paper size from a made-up shop (build first):

    node scripts/sample-receipts.mjs <output folder>

## Activation

The app opens only on activated computers. See `docs/activation.md` for how it works and
how to make keys (`npm run license:keygen`, `license:make`, `license:check`).
From source, `ARSALSOFT_DEV_UNLOCK=1 npm run dev` skips the lock (a packaged build ignores it).

Lock check with screenshots (made-up shop; needs the private key that matches the
public key in the repo, kept outside the repo):

    node scripts/lock-check.mjs <screenshot folder> <private.pem>

## Google Drive backup

Put Google's client file (installed app) at `<app data folder>/google-client.json` or set
`ARSALSOFT_GOOGLE_CLIENT` to its path. Then Settings > Backup > Connect Google Drive.
See `docs/data-and-sync.md`. Screenshots against a fake Google server (never real Google):

    node scripts/backup-check.mjs <screenshot folder> [copy of an imported database]

## Records, purchases, expenses, downloads

Records (Alt+E), Purchase (Alt+U), Expenses (Alt+X), Payments (Alt+P received, Alt+O paid). One click
on a bill or payment in any list shows its receipt on the screen (`src/renderer/src/components/ReceiptView.tsx`),
also right after saving (Settings > Receipt); "Open to change" there opens the entry. Privacy
(Ctrl+H, `src/renderer/src/privacy.tsx`) blurs names, items and amounts on every screen. Items keep
batches (number, issue and expiry date; table `item_batches`). Every main screen at the shop
laptop's size, on a copy of a database:

    node scripts/screens-tour.mjs <copy .db> <screenshot folder>

Every list and report has Download
(Ctrl+Shift+D): Excel or PDF, CSV on Records. Samples and screenshots with a made-up shop:

    node scripts/records-check.mjs <samples folder> <screenshot folder>

## Bring over old data

    npm run import:legacy -- <old data file> <new database file>
    npm run import:verify -- <old data file> <new database file>

## Install and release

See `docs/install.md`: the one-command install for a shop laptop, where data lives,
setup day over SSH, updates, and how to make a release (`npm run release -- patch`,
then push main and the tag; GitHub Actions builds and publishes).

## Windows installer

Settings are in `electron-builder.yml`. The product name is `productName`
in `package.json`; names and colors shown in the app are in
`src/shared/brand.ts`.

See `docs/data-and-sync.md` for how data is stored and synced.
