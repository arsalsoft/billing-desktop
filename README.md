# Shop Billing

Desktop billing and stock app for the shop (Windows 10).
Electron + React + TypeScript, SQLite through better-sqlite3.

## Setup

    npm install

## Run

    npm run dev          # opens the app window (rebuilds the SQLite module for Electron first)

## Test

    npm test             # Vitest (rebuilds the SQLite module for Node if needed)
    npm run typecheck

## Bring over old data

    npm run import:legacy -- <old data file> <new database file>
    npm run import:verify -- <old data file> <new database file>

## Windows installer

Settings are in `electron-builder.yml`. The product name is `productName`
in `package.json`.

See `docs/data-and-sync.md` for how data is stored and synced.
