import type { DataService } from '../data-service';
import type { Db } from '../open';
import { devicePrefix } from '../core';

/**
 * Takes the next number of this device's series for an entry type.
 * Must run inside the caller's transaction.
 *
 * The first time, the series starts after the highest number already used for
 * that type (imported bills included), with the business invoice prefix for sales.
 * next_number only goes up, so a number is never given out twice, deletes included.
 * If a number is somehow taken already (another device), it is skipped.
 */
export function takeNumber(db: Db, ds: DataService, txnType: string): string {
  let series = db
    .prepare(
      `SELECT * FROM number_series WHERE owner_device_id = ? AND txn_type = ? AND deleted_at IS NULL
       ORDER BY created_at LIMIT 1`,
    )
    .get(ds.deviceId, txnType) as { id: string; prefix: string; next_number: number } | undefined;
  if (!series) {
    // A phone has its own series ("M1-1", "M1-2"…) so two devices never give the same number.
    const own = devicePrefix(db);
    const prefix = own
      ? own
      : txnType === 'sale'
        ? ((db.prepare(`SELECT invoice_prefix FROM business_profile WHERE deleted_at IS NULL LIMIT 1`).get() as
            | { invoice_prefix: string | null }
            | undefined)?.invoice_prefix ?? '')
        : '';
    const start = highestNumber(db, txnType, prefix) + 1;
    series = ds.insert('number_series', {
      owner_device_id: ds.deviceId,
      txn_type: txnType,
      prefix,
      next_number: start,
    }) as unknown as { id: string; prefix: string; next_number: number };
  }
  const taken = db.prepare(`SELECT 1 FROM transactions WHERE txn_type = ? AND ref_number = ? LIMIT 1`);
  let n = series.next_number;
  while (taken.get(txnType, series.prefix + n)) n++;
  ds.update('number_series', series.id, { next_number: n + 1 });
  return series.prefix + n;
}

/** Highest plain number used with this prefix for the type, deleted entries included. */
export function highestNumber(db: Db, txnType: string, prefix: string): number {
  const refs = db
    .prepare(`SELECT ref_number FROM transactions WHERE txn_type = ? AND ref_number IS NOT NULL`)
    .all(txnType) as { ref_number: string }[];
  let max = 0;
  for (const { ref_number } of refs) {
    if (!ref_number.startsWith(prefix)) continue;
    const rest = ref_number.slice(prefix.length);
    if (/^\d+$/.test(rest)) max = Math.max(max, Number(rest));
  }
  return max;
}
