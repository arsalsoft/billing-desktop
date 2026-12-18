# Billing by ArsalSoft

Desktop billing and stock app for the shop (Windows 10).
Electron + React + TypeScript, SQLite through better-sqlite3.

## Setup

    npm install

## Run

    npm run dev          # opens the app window (rebuilds the SQLite module for Electron first)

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

## Bring over old data

    npm run import:legacy -- <old data file> <new database file>
    npm run import:verify -- <old data file> <new database file>

## Windows installer

Settings are in `electron-builder.yml`. The product name is `productName`
in `package.json`; names and colors shown in the app are in
`src/shared/brand.ts`.

See `docs/data-and-sync.md` for how data is stored and synced.
