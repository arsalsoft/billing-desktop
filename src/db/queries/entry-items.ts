// The items on bills, for lists that show what was bought (Records, a party's record).
import type { EntryItem } from '../../shared/api-types';
import type { Db } from '../open';

const CHUNK = 400;

/** Entry id -> its lines in bill order. A deleted bill keeps the lines it was deleted with. */
export function itemsOf(db: Db, txnIds: string[]): Map<string, EntryItem[]> {
  const out = new Map<string, EntryItem[]>();
  for (let i = 0; i < txnIds.length; i += CHUNK) {
    const ids = txnIds.slice(i, i + CHUNK);
    const rows = db
      .prepare(
        `SELECT l.transaction_id AS txnId, COALESCE(i.name, l.description, '') AS name, l.quantity_milli + l.free_quantity_milli AS quantityMilli,
                u.short_name AS unitShort, l.price_paise AS pricePaise, l.total_paise AS totalPaise
         FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
         LEFT JOIN items i ON i.id = l.item_id LEFT JOIN units u ON u.id = COALESCE(l.unit_id, i.base_unit_id)
         WHERE l.transaction_id IN (${ids.map(() => '?').join(',')})
           AND (l.deleted_at IS NULL OR (t.deleted_at IS NOT NULL AND l.deleted_at >= t.deleted_at))
         ORDER BY l.transaction_id, l.line_no`,
      )
      .all(...ids) as (EntryItem & { txnId: string })[];
    for (const { txnId, ...item } of rows) {
      const list = out.get(txnId);
      if (list) list.push(item);
      else out.set(txnId, [item]);
    }
  }
  return out;
}
