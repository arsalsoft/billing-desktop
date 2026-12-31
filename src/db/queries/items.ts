import type { ItemBatch, ItemDetail, ItemHistoryRow, ItemOption, ItemRow } from '../../shared/api-types';
import { TXN_LABELS } from '../../shared/api-types';
import { stockEffectSql } from '../ledger';
import type { Db } from '../open';
import { likeArg, partyNameSql } from './common';

const OPTION_COLS = `i.id, i.name, i.code, i.base_unit_id AS unitId, u.short_name AS unitShort,
  i.sale_price_paise AS salePricePaise, i.purchase_price_paise AS purchasePricePaise,
  i.stock_qty_milli AS stockMilli, i.min_stock_qty_milli AS minStockMilli`;

/** Low stock: at or below the minimum (the rule the shop knows; minimum 0 and stock 0 is low). */
const LOW = `(i.stock_qty_milli <= i.min_stock_qty_milli)`;

/** The item has a live batch with this number. */
const BATCH_LIKE = `EXISTS (SELECT 1 FROM item_batches b WHERE b.item_id = i.id AND b.deleted_at IS NULL AND b.batch_no LIKE @like ESCAPE '\\')`;

/** Item search for the bill screens: name, code or batch number, best matches first. Every match, so the whole list can be scrolled. */
export function searchItems(db: Db, text: string, limit = 2000): ItemOption[] {
  const t = text.trim();
  return db
    .prepare(
      `SELECT ${OPTION_COLS} FROM items i LEFT JOIN units u ON u.id = i.base_unit_id
       WHERE i.deleted_at IS NULL AND (i.name LIKE @like ESCAPE '\\' OR i.code LIKE @like ESCAPE '\\' OR ${BATCH_LIKE})
       ORDER BY (i.code = @exact) DESC, (i.name LIKE @prefix ESCAPE '\\') DESC, i.name COLLATE NOCASE
       LIMIT @limit`,
    )
    .all({ like: likeArg(t), prefix: likeArg(t).slice(1), exact: t, limit }) as ItemOption[];
}

export function listItems(db: Db, opts: { search?: string; lowOnly?: boolean } = {}): ItemRow[] {
  const rows = db
    .prepare(
      `SELECT ${OPTION_COLS}, c.name AS categoryName, ${LOW} AS lowStock,
         (SELECT MIN(b.expiry_date) FROM item_batches b WHERE b.item_id = i.id AND b.deleted_at IS NULL) AS expiryDate,
         (SELECT GROUP_CONCAT(b.batch_no, ', ') FROM item_batches b WHERE b.item_id = i.id AND b.deleted_at IS NULL AND b.batch_no IS NOT NULL) AS batchNos
       FROM items i LEFT JOIN units u ON u.id = i.base_unit_id LEFT JOIN item_categories c ON c.id = i.category_id
       WHERE i.deleted_at IS NULL
         AND (@like IS NULL OR i.name LIKE @like ESCAPE '\\' OR i.code LIKE @like ESCAPE '\\' OR c.name LIKE @like ESCAPE '\\' OR ${BATCH_LIKE})
         AND (@low = 0 OR ${LOW})
       ORDER BY i.name COLLATE NOCASE`,
    )
    .all({ like: opts.search?.trim() ? likeArg(opts.search.trim()) : null, low: opts.lowOnly ? 1 : 0 }) as (Omit<ItemRow, 'lowStock'> & {
    lowStock: number;
  })[];
  return rows.map((r) => ({ ...r, lowStock: r.lowStock === 1 }));
}

export function getItem(db: Db, id: string): ItemDetail | undefined {
  const i = db.prepare(`SELECT * FROM items WHERE id = ?`).get(id) as Record<string, any> | undefined;
  if (!i) return undefined;
  const opening = db
    .prepare(
      `SELECT COALESCE(SUM(quantity_milli), 0) AS q, MIN(adjustment_date) AS d FROM stock_adjustments
       WHERE item_id = ? AND adjustment_type = 'opening_stock' AND deleted_at IS NULL`,
    )
    .get(id) as { q: number; d: string | null };
  return {
    id: i.id,
    version: i.version,
    name: i.name,
    code: i.code,
    categoryId: i.category_id,
    unitId: i.base_unit_id,
    salePricePaise: i.sale_price_paise,
    purchasePricePaise: i.purchase_price_paise,
    openingStockMilli: opening.q,
    openingStockDate: opening.d,
    minStockMilli: i.min_stock_qty_milli,
    stockMilli: i.stock_qty_milli,
    deleted: i.deleted_at !== null,
    batches: itemBatches(db, id),
  };
}

/** The item's batches, nearest expiry first (no expiry last). */
export function itemBatches(db: Db, itemId: string): ItemBatch[] {
  return db
    .prepare(
      `SELECT id, batch_no AS batchNo, issue_date AS issueDate, expiry_date AS expiryDate FROM item_batches
       WHERE item_id = ? AND deleted_at IS NULL ORDER BY expiry_date IS NULL, expiry_date, created_at`,
    )
    .all(itemId) as ItemBatch[];
}

const ADJ_LABELS: Record<string, string> = {
  opening_stock: 'Opening stock',
  add: 'Stock added',
  reduce: 'Stock reduced',
};

/** Every adjustment and bill line that moved an item's stock, oldest first, with running stock. */
export function itemHistory(db: Db, itemId: string): ItemHistoryRow[] {
  const raw = db
    .prepare(
      `SELECT * FROM (
         SELECT a.id, 'adjustment' AS kind, a.adjustment_date AS date, a.adjustment_type AS sub,
                NULL AS refNumber, a.description AS partyName,
                CASE a.adjustment_type WHEN 'reduce' THEN -a.quantity_milli ELSE a.quantity_milli END AS changeMilli,
                0 AS secs, a.created_at AS created, NULL AS txnId, a.quantity_milli AS qtyMilli, NULL AS unitShort,
                a.price_paise AS pricePaise, NULL AS status
         FROM stock_adjustments a WHERE a.item_id = @item AND a.deleted_at IS NULL
         UNION ALL
         SELECT l.id, 'line', t.txn_date, t.txn_type, t.ref_number, ${partyNameSql('t', 'p')},
                ${stockEffectSql('l', 't')}, COALESCE(t.txn_time_seconds, 0), t.created_at, t.id, l.quantity_milli, lu.short_name,
                l.price_paise, t.payment_status
         FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
         LEFT JOIN parties p ON p.id = t.party_id LEFT JOIN units lu ON lu.id = l.unit_id
         WHERE l.item_id = @item AND l.deleted_at IS NULL AND t.deleted_at IS NULL
       ) ORDER BY date, secs, created`,
    )
    .all({ item: itemId }) as {
    id: string;
    kind: 'adjustment' | 'line';
    date: string;
    sub: string;
    refNumber: string | null;
    partyName: string | null;
    changeMilli: number;
    txnId: string | null;
    qtyMilli: number;
    unitShort: string | null;
    pricePaise: number | null;
    status: string | null;
  }[];
  let running = 0;
  return raw.map((r) => {
    running += r.changeMilli;
    return {
      id: r.id,
      kind: r.kind,
      date: r.date,
      label: r.kind === 'adjustment' ? (ADJ_LABELS[r.sub] ?? r.sub) : (TXN_LABELS[r.sub] ?? r.sub),
      refNumber: r.refNumber,
      partyName: r.partyName,
      changeMilli: r.changeMilli,
      runningMilli: running,
      txnId: r.txnId,
      txnType: r.kind === 'line' ? r.sub : null,
      qtyMilli: r.qtyMilli,
      unitShort: r.unitShort,
      pricePaise: r.pricePaise,
      status: r.status,
    };
  });
}
