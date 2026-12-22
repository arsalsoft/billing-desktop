# Data and sync

This explains how Billing by ArsalSoft stores its data and how every change is
recorded so it can be sent to other places later (backup and other devices).

## Where the data lives

One SQLite file, `shop-billing.db`, in the app's user data folder. The
schema is created by the migrations in `src/db/migrations/`. The number of
migrations applied is kept in SQLite's `user_version`.

## Rules for every business table

Every business table ("synced table") has these columns:

| Column | Meaning |
|---|---|
| `id` | A random UUID (text). Never an auto number, so two devices can create rows without clashing. |
| `created_at` | When the row was first saved, UTC, ISO-8601 text (`2026-12-18T10:15:00.000Z`). |
| `updated_at` | When the row was last changed, UTC. |
| `deleted_at` | Empty while the row is live. Set when the row is deleted. Rows are never really removed. |
| `device_id` | The device that made the last change. |
| `version` | Starts at 1 and goes up by 1 on every change, including delete. |
| `legacy_id` | For rows brought over from the previous software: the row's number there, so every row can be traced. Empty for new rows. |

Other rules:

- **Money** is stored as whole paise (`_paise` columns, 1 rupee = 100 paise). No floating point money anywhere.
- **Quantities** are stored as whole thousandths (`_milli` columns, 1.5 kg = 1500).
- **Percentages** are stored as whole thousandths of a percent (`_pct_milli` columns, 6.666% = 6666).
  Where both a percent and an amount are stored, the amount in paise is the true value.
- **Business dates** (bill date, due date) are `YYYY-MM-DD` in shop local time.
  The time of a bill is `txn_time_seconds`, seconds after local midnight.

## The tables

| Table | What it holds |
|---|---|
| `business_profile` | The shop: name, address, phone, tax numbers, invoice prefix and next number, bank and UPI details. |
| `units` | Units of measure (Kg, Pcs, ...). |
| `unit_conversions` | Pairs of units and the rate between them (1 base unit = `rate` secondary units). |
| `item_categories` | Item categories. |
| `items` | Products: prices (sale, purchase, wholesale, MRP), stock, minimum stock, units, HSN/SAC code, tax, category. |
| `party_groups` | Groups of parties. |
| `parties` | Customers and suppliers (`party_type`: customer, supplier, both), contact details, opening balance and current balance. |
| `party_addresses` | Extra addresses of a party. |
| `expense_categories` | Names used to group expenses. |
| `payment_types` | How money moves: cash, cheque, bank accounts. |
| `payment_terms` | Due-day terms (e.g. 15 days). |
| `custom_fields` | Extra fields that can be shown on bills. |
| `extra_charges` | Names of extra charges on bills (up to three per bill). |
| `transactions` | Every entry: sale, purchase, payment in, payment out, party opening balance (and sale return, purchase return, expense, estimate, orders, delivery challan for later). |
| `transaction_lines` | The item lines of a bill. |
| `stock_adjustments` | Opening stock and manual stock added or reduced. |
| `party_item_rates` | Special sale or purchase price of an item for one party. |
| `payment_links` | Part of a payment set against one bill (see below). |
| `number_series` | Bill number series of one device and entry type (see below). |
| `settings` | Shop-wide settings as key / value (default round off, default payment type). |
| `item_price_history` | Each item's purchase price with the shop day it holds from (migration 011; see "Cost and profit"). |

Local-only tables (not synced): `device`, `sync_outbox`, `legacy_settings`
(settings copied from the previous software for reference), `images` (image
bytes such as the business logo; too big for the outbox, so they will be
backed up as files in a later task; `business_profile.logo_image_id` points
at one).

## Amounts on a transaction

- `total_paise` = `paid_paise` + `balance_paise`.
- `paid_paise` is what was paid at the time of the entry; `balance_paise` is what was left unpaid.
- `payment_status` is `paid` (nothing left), `unpaid` (nothing paid) or `partial`.
- Bill total = sum of line totals - discount + round off + extra charges + tax.

## Payments set against bills

A payment counts in full in the party balance as soon as it is saved. It can
also be set against one or more bills (`payment_links`): this only changes
what those bills show as still due, never the balance.

- Due on a bill = total - paid on the bill - live links to it.
- `transactions.payment_status` (paid / partial / unpaid) is kept in line with that.
- If a bill is edited below what was set against it, the newest links are cut
  back; the rest of the payment stays with the party as advance.
- If a bill is deleted, its links are removed; the payment stays as advance.
  Restoring the bill does not bring the links back.

### Old payments and old bills

Imported data has no links. A one-time step (`linkOldPayments`, run by the
import, once at start-up per rule version, and from Settings > Data) sets
each party's imported payments against its imported debts: the party's
opening balance first, then its sale bills oldest first, oldest payment
first. Only rows with a `legacy_id` take part. Balances do not change. The
wanted links are worked out from scratch and only differences are written,
so running it again changes nothing and links made by an older rule are
corrected. Settings `data.old_payments_linked_at` and `data.old_payments_rule`
record when and under which rule it ran.

## Counter sales

New sales start with the counter party: the setting `sale.counter_party_id`,
or else the party named "Cash Sale" (any case). For it, "Received now"
defaults to the full total; a balance is allowed with a warning. A customer
name typed on such a bill is stored in `transactions.party_display_name`;
the bill still belongs to the counter party.

## Bill numbers

Each device has its own series per entry type in `number_series`
(owner device, type, prefix, next number). The first time, a series starts
after the highest number already used for that type (deleted entries
included), with the business invoice prefix for sales. `next_number` only
goes up, and a number already present is skipped, so numbers never repeat.
A phone can have its own series, for example prefix `M-`.

## Party balance

Positive means the party owes the shop. It is worked out from the party's
live (not deleted) transactions:

| Type | Effect |
|---|---|
| sale | + amount left unpaid |
| purchase | - amount left unpaid |
| payment in | - amount received |
| payment out | + amount paid |
| party opening balance | + the opening balance (negative if the shop owes) |
| sale return | - amount left unpaid |
| purchase return | + amount left unpaid |

`parties.current_balance_paise` keeps the result so lists are fast; it must
always equal the formula (`src/db/ledger.ts`). `parties.opening_balance_paise`
is a copy of the party's opening balance entry, for display.

## Item stock

Stock is in the item's base unit:

- opening stock and "add" adjustments: +, "reduce" adjustments: -
- purchase and sale return lines: +, sale and purchase return lines: -
- free quantity counts the same as quantity.

`items.stock_qty_milli` keeps the result and must equal the formula.

## Cost and profit

Cost of a sold line = quantity (item's base unit) x the purchase price on the bill date:

1. the last purchase bill price for the item on or before that date, else
2. the item's purchase price as it was that day: the last `item_price_history` row with
   `effective_from` on or before the date (before the first row: the first price it had), else
3. its current purchase price.

So changing an item's purchase price today never changes the profit of earlier days. The data
service writes a history row whenever an item gets a purchase price or a new one (new item,
edit, a purchase that updates prices, the old-data import; `src/db/price-history.ts`): from
today; a second change the same day on the same device updates that day's row; when the days
before today have no row yet, the old price is kept for them from the item's first use. At start
the desktop gives every item without a row one with its current price, from its first use (the
phones get these rows by sync). The table is synced; an older app version skips its rows
(`unknownTables`) and keeps working.

Bill wise, Party wise and Item wise profit and Item profit details all use this. Item wise profit
takes sale returns in the range back off each item (quantity, amount, and quantity x the cost on
the return date), so its totals = Bill wise profit - returns (shown in its notes).

Profit and loss (opening stock the day before the start, closing stock on the end date, and the
opening stock of items added in the period on each one's date) and the Balance sheet for a date
value stock at each item's purchase price as it was that day: steps 2 and 3 above, without
purchase bills. So a price changed later does not move them, and for today they equal Stock
summary and Home. Stock summary, Home, Low stock and Reorder list show today's stock at the
current purchase price.

An app version that skipped the rows of a table it did not know reads them once it knows the
table: the sync store keeps the tables it last read with (`tables_read_with`; none kept = the
tables before `item_price_history`). When the app knows more, the next pull reads the Sync sheet
again from the first row up to `last_read_row` and applies only the newly known tables' changes,
without moving `last_read_row` or queuing anything for the day sheets; then it saves the list.
If it stops half way it runs again on the next pull. A device that has read nothing yet only
saves the list.

## All writes go through the data service

`src/db/data-service.ts` is the only code that writes business data. The
screens never run SQL; they ask the main process, which calls the data
service. The data service:

1. Checks the table is a synced table and every column exists.
2. Refuses any attempt to set `id` (except on insert), `created_at`,
   `updated_at`, `deleted_at`, `device_id` or `version` directly.
3. Fills those columns itself.
4. Writes the change and one `sync_outbox` row **in the same SQL
   transaction**. If either fails, neither is saved.

Deleting is `softDelete`: it sets `deleted_at` and bumps `version`. The row
stays in the table. `restore` clears `deleted_at` (an `update` in the outbox).

On top of the data service sit:

- `src/db/queries/`: read functions (lists, statement, reports).
- `src/db/flows/`: business writes (sale, payment, party, item, stock
  adjustment, settings). Each runs in one SQL transaction and recomputes
  the cached balance and stock with the formulas above.
- `src/db/api.ts`: the list of requests the screen may make over IPC.

Saving a new bill or payment uses an id made by the screen when the form
opens. Saving the same id again (double click, second press) changes nothing.
Editing must send the version that was opened; if the row changed since, the
save is refused.

## The outbox

`sync_outbox` has one row per change:

| Column | Meaning |
|---|---|
| `id` | Order of the changes (auto number, local only). |
| `table_name`, `row_id` | Which row changed. |
| `operation` | `insert`, `update` or `delete` (soft delete). |
| `payload` | The whole row after the change, as JSON. |
| `is_initial_load` | 1 for rows written by the data import, so the first upload can send the full history. |
| `created_at` | When the change was made (UTC). |
| `sent_at` | Empty until the change has been sent. |
| `attempts`, `last_error` | How many times sending was tried, and the last error. |

A sender (next task) reads rows where `sent_at` is empty, in `id` order,
sends them, and sets `sent_at`. If the internet is off, the rows simply wait.

Because every row carries `id`, `version`, `updated_at` and `device_id`,
another device receiving a change can tell whether it is new, and which
copy is newer.

## Device id

On first start the app creates a random UUID for this install and keeps it
in the `device` table. Every change it makes is stamped with it.

## Bringing over old data

`npm run import:legacy -- <old data file> <new database>` reads the
previous software's data file **read only** and writes a new database:

- every row keeps its old number in `legacy_id`
- the business logo goes to the local `images` table
- every row gets an outbox row marked `is_initial_load = 1`
- rows that cannot be mapped are listed and not imported
- search index tables and deleted records are not imported
- imported rows get `created_at` / `updated_at` of the import time; the
  original bill dates are kept in `txn_date` and `txn_time_seconds`

`npm run import:verify -- <old data file> <new database>` compares the two:
count and amounts of each transaction type, line items, each party's
balance and each item's stock. It prints every difference it finds.

## Receipts and printing

- `src/db/queries/receipt.ts` builds what a receipt shows from the database
  (sale, payment in / out, party statement). Old bills reprint with the shop's
  details as they are now and the bill's own numbers as saved. "Previous
  balance" is the party balance just before the bill (by date, time and save
  order); counter-party and walk-in bills show no balance block. A deleted bill
  prints as CANCELLED.
- `src/shared/receipt/render.ts` turns it into HTML with print CSS for thermal
  80 mm (48 characters), thermal 58 mm (32 characters), A4 and A5. It shows only
  the shop (logo, name, phone, address), never the software maker.
- Receipt settings are one JSON value in `settings` (key `receipt.settings`):
  paper, copies, print right after save, printers, which blocks show, titles,
  header line, terms, footer.
- `src/main/printing.ts` prints silently with Electron (`webContents.print`) or
  makes a PDF (`printToPDF`) from a hidden window. Thermal pages get the exact
  paper width and the measured content height. Urdu names use the bundled Noto
  Naskh Arabic font (`resources/fonts`, SIL Open Font License).

## Google Drive backup and sync

Every change reaches the shop owner's own Google Drive within seconds when online:
a sync log that other devices read and apply, and readable day sheets as a backup.
Offline, changes wait in `sync_outbox` and go later. Nothing is lost: an outbox row is
marked sent only after Google confirms.

### Access

- Sign-in for installed apps: the system browser opens, Google sends the answer back to
  `http://127.0.0.1:<random port>`, with PKCE (S256).
- Scopes: only `https://www.googleapis.com/auth/drive.file` (files this app made) plus
  `openid email` (to show which account is linked).
- The Google client file is not in the repo: `<app data folder>/google-client.json`
  (Google's "installed" format) or the path in `ARSALSOFT_GOOGLE_CLIENT`. Without it the
  Backup screen says "Backup not set up on this computer, call ArsalSoft" and the rest of
  the app works as usual.
- The refresh token is stored encrypted (Electron `safeStorage`) in
  `<app data folder>/google-token.bin`. Tokens are never logged.
- Plain `fetch` to Drive v3 and Sheets v4. 401: the token is refreshed once. 429 and
  rate-limit 403: exponential backoff with jitter. 5xx on reads: retried. Network down:
  the app waits and tries again (every 15 seconds, on wake and when back online).
- An append (writing to the log) is never repeated blindly. If its answer was lost, the
  app first reads the log to see which of its changes arrived, then sends only the rest.

### Drive layout (made by the app)

    BillNest - <shop name>/   ("ArsalSoft Billing - <shop name>" when made before 0.3.0; found by its id, so it may be renamed)
      _sync/Sync                     tabs: changes, devices
      2026/
        12 December/
          18/<shop> 2026-12-18       tabs: Sales, Payments, Items, Parties, Other

Year, month and day folders are made the first time an entry for that date is sent.
Month folders are "01 January" ... "12 December" so they sort. Every file id is kept in
`sync_files`, so the app never searches Drive by name.

### Sync log (tab "changes")

Columns: `change_id | device_id | table | row_id | op | version | updated_at | payload_json`.

- **Push:** unsent outbox rows in order, up to 500 sheet rows per `values.append` call.
  `change_id` is the outbox id; with `device_id` it is unique, so a retry never makes a
  duplicate. A payload longer than 40,000 characters is split into numbered parts
  (`@part 1/3@...`) with the same change_id; the reader joins them.
- **Pull:** every 15 seconds (and at start, on wake, when back online) the app reads the
  rows after the last one it read (`sync_state.last_read_row`), skips its own device, and
  applies the rest without writing outbox rows.
- **Rules for a row that exists here:** the incoming version wins if its `version` is
  higher; a tie goes to the later `updated_at`; a tie again to the higher `device_id`.
  Deletes are soft deletes, the same rule. The losing version of a real edit from
  another device is kept in `sync_conflicts` and shown on the Backup screen. An unknown
  row is inserted as sent.
- **Stock, balances and bill status are never taken from another device.** They are
  "derived" columns (`parties.current_balance_paise`, `items.stock_qty_milli`,
  `transactions.payment_status`), worked out on each device from the rows. Updating them
  does not change `version` or `updated_at` and writes no outbox row
  (`DataService.setDerived`).
- Rows may arrive before the rows they point at, so links are checked later, not on apply.

### Devices (tab "devices")

Each device adds one row on its first connect: device_id, name, type, bill number series,
first seen, last seen. Last seen is updated after each push. For phones later.

### Day sheets

After a change is pushed, it is written to the day sheet for the entry's own date (bill
date, not today; items and parties: the day they were saved). One row per bill, payment,
item or party change, plus stock adjustments and other entries on "Other". Edits add a row
marked "edited", deletes a row marked "deleted"; old rows are never rewritten. Each
computer writes its own day sheets, so the row counts kept locally are exact. Day sheets
are never read back.

Phones write no day sheets. A computer that reads a phone's change from the Sync sheet
(the "devices" tab says the device is a phone) keeps it in `sync_day_queue` (migration 010;
unique per device and change id, so a change read again is never kept twice) and writes it
to its day sheet like its own. A computer updated from a version without this reads the
phone changes already in the Sync sheet once more, once (`phone_days_from_start`). A new
Drive (connect with no folder yet) gets them again with the computer's own history.

### Local tables (migration 003, not synced)

`sync_files` (Drive file ids), `sync_state` (last row read, linked e-mail, day sheet row
counts, ...), `sync_conflicts`, `sync_parts` (parts of a big change still waiting),
`sync_outbox.day_sheet_at`, and `sync_day_queue` (phone changes for the day sheets, migration 010).

Disconnect stops syncing and forgets the Drive link; shop data and the outbox stay.
Connecting to a Drive this computer has not written to sends the whole history again.

## Purchases, expenses and Records

- **Purchase bill** (`transactions.txn_type = 'purchase'`, saved by the same flow as sales
  with `kind: 'purchase'`): supplier party (required), the supplier's own bill number in
  `ref_number`, lines at purchase price. Lines raise stock; the unpaid part lowers the
  supplier's balance (the shop owes them). Edit, delete and restore work like sales. When a
  line's price differs from the item's purchase price, the screen asks whether to update it.
- **Expense** (`txn_type = 'expense'`): `expense_category_id` (migration 004), amount in
  `total_paise` and `paid_paise`, payment type, date, note. No party, no stock.
- Payments out are set against purchase bills, oldest first, the same way payments in are
  set against sales.
- **Records** (`src/db/queries/records.ts`) lists every transaction and stock adjustment in
  a date range with filters. Totals: sales and purchases at bill total; money in = received
  on sales + payments in; money out = paid on purchases + payments out; expenses apart;
  net = money in - money out - expenses. Deleted entries can be shown but never count.

## Downloads

`src/db/exports.ts` turns every list and report into one table (columns, rows, totals).
The main process writes it as Excel (`exceljs`: money and quantities as numbers, dates as
dates), PDF (A4 through the receipt print engine: the shop's name and logo, range,
filters, page numbers, no software branding) or CSV (Records only, with a byte-order mark so
Excel keeps Urdu). Files go to the download folder (default `Documents/BillNest/Downloads`,
changeable; kept in `<app data folder>/downloads.json`) with names like
`Sales 2026-12-01 to 2026-12-18.xlsx`.

"Download from Google Drive" exports the day sheets this computer made for a date range
(Drive `files.export`) and joins them into one workbook.
