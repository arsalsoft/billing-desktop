import type { DataService, WriteOptions } from './data-service';
import type { Db } from './open';

/**
 * How each transaction type moves a party's balance.
 * Positive balance = the party owes the shop.
 *   sale                  + amount left unpaid on the bill
 *   purchase              - amount left unpaid on the bill
 *   payment_in            - amount received
 *   payment_out           + amount paid to the party
 *   party_opening_balance + opening balance (negative if the shop owes)
 *   sale_return           - amount left unpaid on the return
 *   purchase_return       + amount left unpaid on the return
 * Other types do not change a party's balance.
 * balanceEffectSql gives this as an SQL expression for one row (alias t).
 */
export const balanceEffectSql = (t = 't') => `CASE ${t}.txn_type
    WHEN 'sale' THEN ${t}.balance_paise
    WHEN 'purchase' THEN -${t}.balance_paise
    WHEN 'payment_in' THEN -${t}.paid_paise
    WHEN 'payment_out' THEN ${t}.paid_paise
    WHEN 'party_opening_balance' THEN ${t}.balance_paise
    WHEN 'sale_return' THEN -${t}.balance_paise
    WHEN 'purchase_return' THEN ${t}.balance_paise
    ELSE 0 END`;

export const PARTY_BALANCE_SQL = `
  SELECT COALESCE(SUM(${balanceEffectSql('t')}), 0) AS balance
  FROM transactions t
  WHERE t.party_id = ? AND t.deleted_at IS NULL`;

/** SQL expression: how one line (alias l, of transaction t) moves its item's stock. */
export const stockEffectSql = (l = 'l', t = 't') => `(CASE ${t}.txn_type
    WHEN 'purchase' THEN 1 WHEN 'sale_return' THEN 1
    WHEN 'sale' THEN -1 WHEN 'purchase_return' THEN -1 ELSE 0 END
    * ${baseQtySql(l)})`;

/**
 * A line's quantity in the item's base unit. A line in another unit (e.g. Gm of an item kept in
 * Kg) has unit_conversion_id: 1 base unit = rate of that unit, so base = quantity / rate.
 */
export const baseQtySql = (l = 'l') => `(CASE WHEN ${l}.unit_conversion_id IS NULL THEN (${l}.quantity_milli + ${l}.free_quantity_milli)
    ELSE CAST(ROUND((${l}.quantity_milli + ${l}.free_quantity_milli)
      / COALESCE((SELECT uc.rate FROM unit_conversions uc WHERE uc.id = ${l}.unit_conversion_id), 1.0)) AS INTEGER) END)`;

/**
 * How stock moves. Line quantities count in the item's base unit (converted when the line
 * is in another unit, see baseQtySql).
 *   stock adjustments: opening_stock and add +, reduce -
 *   purchase, sale_return lines +  ;  sale, purchase_return lines -
 * Free quantity counts the same as quantity.
 */
export const ITEM_STOCK_SQL = `
  SELECT
    COALESCE((SELECT SUM(CASE adjustment_type WHEN 'reduce' THEN -quantity_milli ELSE quantity_milli END)
              FROM stock_adjustments WHERE item_id = @item AND deleted_at IS NULL), 0)
  + COALESCE((SELECT SUM(${stockEffectSql('l', 't')})
              FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
              WHERE l.item_id = @item AND l.deleted_at IS NULL AND t.deleted_at IS NULL), 0)
  AS stock`;

export function computePartyBalance(db: Db, partyId: string): number {
  return (db.prepare(PARTY_BALANCE_SQL).get(partyId) as { balance: number }).balance;
}

export function computeItemStock(db: Db, itemId: string): number {
  return (db.prepare(ITEM_STOCK_SQL).get({ item: itemId }) as { stock: number }).stock;
}

/** Brings parties.current_balance_paise in line with the formula (writes only if changed). */
export function refreshPartyBalance(db: Db, ds: DataService, partyId: string, opts?: WriteOptions): void {
  const balance = computePartyBalance(db, partyId);
  const row = ds.get('parties', partyId);
  if (row && row.current_balance_paise !== balance) ds.setDerived('parties', partyId, { current_balance_paise: balance });
}

/** Brings items.stock_qty_milli in line with the formula (writes only if changed). */
export function refreshItemStock(db: Db, ds: DataService, itemId: string, opts?: WriteOptions): void {
  const stock = computeItemStock(db, itemId);
  const row = ds.get('items', itemId);
  if (row && row.stock_qty_milli !== stock) ds.setDerived('items', itemId, { stock_qty_milli: stock });
}
