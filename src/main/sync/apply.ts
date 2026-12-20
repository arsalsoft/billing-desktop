// Applying changes from other devices. Rules:
// - unknown row: insert as sent;
// - known row: the incoming version wins if its version is higher; tie -> later updated_at;
//   tie -> higher device_id. Deletes are soft deletes: the same rule.
// - the losing version (if it was a real other edit) goes to sync_conflicts.
// - balances, stock and bill status are worked out again here, never taken from the change.
// No outbox rows are written: these changes came from the sync log.
import type { DataService } from '../../db/data-service';
import { refreshBillStatus } from '../../db/flows/common';
import { refreshItemStock, refreshPartyBalance } from '../../db/ledger';
import type { Db } from '../../db/open';
import { isSyncedTable } from '../../db/tables';
import { nowIso } from '../../db/time';
import type { RemoteChange } from './rows';

export interface ApplyResult {
  applied: number;
  skipped: number;
  conflicts: number;
  unknownTables: number;
}

type Stamp = { version: number; updated_at: string; device_id: string };

/** > 0 when a beats b. */
export function compareVersions(a: Stamp, b: Stamp): number {
  if (a.version !== b.version) return a.version - b.version;
  if (a.updated_at !== b.updated_at) return a.updated_at > b.updated_at ? 1 : -1;
  if (a.device_id !== b.device_id) return a.device_id > b.device_id ? 1 : -1;
  return 0;
}

/** `known`: the tables this app version has (an older version skips the rows of newer tables). */
export function applyRemoteChanges(db: Db, ds: DataService, changes: RemoteChange[], known: (table: string) => boolean = isSyncedTable): ApplyResult {
  const result: ApplyResult = { applied: 0, skipped: 0, conflicts: 0, unknownTables: 0 };
  if (changes.length === 0) return result;
  const parties = new Set<string>();
  const items = new Set<string>();
  const bills = new Set<string>();
  const conflict = db.prepare(
    `INSERT INTO sync_conflicts (table_name, row_id, kept_device_id, kept_version, kept_updated_at,
       lost_device_id, lost_version, lost_updated_at, lost_payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const note = (table: string, row: Record<string, unknown> | undefined) => {
    if (!row) return;
    if (table === 'parties') parties.add(row.id as string);
    if (table === 'items') items.add(row.id as string);
    if (table === 'transactions') {
      if (row.party_id) parties.add(row.party_id as string);
      bills.add(row.id as string);
    }
    if (table === 'transaction_lines') {
      if (row.item_id) items.add(row.item_id as string);
      const t = db.prepare(`SELECT party_id FROM transactions WHERE id = ?`).get(row.transaction_id) as { party_id: string | null } | undefined;
      if (t?.party_id) parties.add(t.party_id);
    }
    if (table === 'stock_adjustments' && row.item_id) items.add(row.item_id as string);
    if (table === 'payment_links') {
      if (row.bill_id) bills.add(row.bill_id as string);
    }
  };

  // Rows may arrive before the rows they point at (another device's order): check links later.
  const fk = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      for (const c of changes) {
        if (!known(c.table) || !isSyncedTable(c.table)) {
          result.unknownTables++;
          continue;
        }
        const incoming = c.payload as Record<string, unknown> & Stamp;
        if (typeof incoming.id !== 'string' || incoming.id !== c.rowId) {
          result.skipped++;
          continue;
        }
        const local = db.prepare(`SELECT * FROM ${c.table} WHERE id = ?`).get(c.rowId) as (Record<string, unknown> & Stamp) | undefined;
        if (!local) {
          ds.applyRemote(c.table, incoming);
          note(c.table, incoming);
          result.applied++;
          continue;
        }
        const cmp = compareVersions(incoming, local);
        if (cmp === 0) {
          result.skipped++; // the same version again
          continue;
        }
        const [winner, loser] = cmp > 0 ? [incoming, local] : [local, incoming];
        // A lost edit from another device is a conflict; an older copy from the same device is not.
        if (loser.device_id !== winner.device_id) {
          conflict.run(c.table, c.rowId, winner.device_id, winner.version, winner.updated_at, loser.device_id, loser.version, loser.updated_at, JSON.stringify(loser), nowIso());
          result.conflicts++;
        }
        if (cmp > 0) {
          note(c.table, local); // old links (party, item) need working out again too
          ds.applyRemote(c.table, incoming);
          note(c.table, incoming);
          result.applied++;
        } else result.skipped++;
      }
      for (const b of bills) refreshBillStatus(db, ds, b);
      for (const p of parties) refreshPartyBalance(db, ds, p);
      for (const i of items) refreshItemStock(db, ds, i);
    })();
  } finally {
    db.pragma(`foreign_keys = ${fk ? 'ON' : 'OFF'}`);
  }
  return result;
}
