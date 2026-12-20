// The dated history of each item's purchase price (table item_price_history, synced).
//
// A row says: from this shop day on, the item's purchase price was this. Written by the data
// service whenever an item's purchase price is set or changed (new item, edit, a purchase that
// updates prices, the old-data import), and once at start for items that have no row yet.
// Profit uses it (reports/business.ts, CostBook), so changing a purchase price today never
// changes the profit of earlier days.
import type { DataService, Row, WriteOptions } from './data-service';
import type { Db } from './open';

export interface PriceHistoryRow {
  effectiveFrom: string;
  purchasePricePaise: number;
}

/** The first day the item was used: its first bill line or stock adjustment. */
export function firstUseDate(db: Db, itemId: string): string | null {
  const r = db
    .prepare(
      `SELECT MIN(d) AS d FROM (
         SELECT MIN(t.txn_date) AS d FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
         WHERE l.item_id = @id AND l.deleted_at IS NULL AND t.deleted_at IS NULL
         UNION ALL
         SELECT MIN(adjustment_date) FROM stock_adjustments WHERE item_id = @id AND deleted_at IS NULL)`,
    )
    .get({ id: itemId }) as { d: string | null };
  return r.d;
}

const earlier = (a: string | null, b: string): string => (a && a < b ? a : b);

/**
 * Called by the data service after an item is saved with a purchase price. `before`: the old
 * price on an edit (null for a new item). Same shop day, same device: the day's row is updated.
 */
export function notePurchasePrice(db: Db, ds: DataService, item: Row, before: number | null, today: string, opts: WriteOptions): void {
  const price = item.purchase_price_paise as number;
  const rows = () =>
    db
      .prepare(
        `SELECT id, effective_from AS d, device_id AS device FROM item_price_history
         WHERE item_id = ? AND deleted_at IS NULL ORDER BY effective_from DESC, created_at DESC`,
      )
      .all(item.id) as { id: string; d: string; device: string }[];
  const first = earlier(firstUseDate(db, item.id), today);
  if (before === null) {
    ds.insert('item_price_history', { item_id: item.id, purchase_price_paise: price, effective_from: first }, opts);
    return;
  }
  // the days before today keep the old price: an item from before the history (no row yet), or
  // one whose only row is from today while it was already used earlier (a back-dated bill)
  if (first < today && !rows().some((r) => r.d < today)) {
    ds.insert('item_price_history', { item_id: item.id, purchase_price_paise: before, effective_from: first }, opts);
  }
  const last = rows()[0];
  if (last && last.d === today && last.device === ds.deviceId) ds.update('item_price_history', last.id, { purchase_price_paise: price }, opts);
  else ds.insert('item_price_history', { item_id: item.id, purchase_price_paise: price, effective_from: today }, opts);
}

/**
 * Once at start (the desktop): every item without a history row gets one with its current
 * purchase price, from its first use (or the day it was made). Nothing to do the next time.
 */
export function ensurePriceHistory(db: Db, ds: DataService, today: string): number {
  const missing = db
    .prepare(
      `SELECT i.id, i.purchase_price_paise AS price, substr(i.created_at, 1, 10) AS made FROM items i
       WHERE NOT EXISTS (SELECT 1 FROM item_price_history h WHERE h.item_id = i.id AND h.deleted_at IS NULL)`,
    )
    .all() as { id: string; price: number; made: string }[];
  if (missing.length === 0) return 0;
  ds.transaction(() => {
    for (const m of missing) {
      ds.insert('item_price_history', { item_id: m.id, purchase_price_paise: m.price, effective_from: earlier(firstUseDate(db, m.id), earlier(m.made, today)) });
    }
  });
  return missing.length;
}

/** Settings and the item card: the item's purchase price history, newest first. */
export function priceHistory(db: Db, itemId: string): PriceHistoryRow[] {
  return db
    .prepare(
      `SELECT effective_from AS effectiveFrom, purchase_price_paise AS purchasePricePaise FROM item_price_history
       WHERE item_id = ? AND deleted_at IS NULL ORDER BY effective_from DESC, created_at DESC`,
    )
    .all(itemId) as PriceHistoryRow[];
}
