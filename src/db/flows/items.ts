import type { ItemInput, SaveResult, StockAdjustInput } from '../../shared/api-types';
import type { DataService, Row } from '../data-service';
import type { Db } from '../open';
import { FlowError, checkVersion, clean, refreshAll, requireDate } from './common';

/** Creates or edits an item and its opening stock. Stock itself is never typed. */
export function saveItem(db: Db, ds: DataService, input: ItemInput): SaveResult {
  return ds.transaction(() => {
    const existing = ds.get('items', input.id);
    if (existing && input.version === undefined) {
      return { id: existing.id, refNumber: null, duplicate: true, warnings: [] };
    }
    if (existing) checkVersion(existing, input.version, 'item');
    else if (input.version !== undefined) throw new FlowError('This item no longer exists.');

    const name = clean(input.name);
    if (!name) throw new FlowError('Enter the item name.');
    if (input.salePricePaise < 0 || input.purchasePricePaise < 0) throw new FlowError('Prices cannot be negative.');
    if (input.openingStockMilli < 0 || input.minStockMilli < 0) throw new FlowError('Stock numbers cannot be negative.');
    if (input.openingStockMilli > 0) requireDate(input.openingStockDate, 'opening stock date');
    if (input.categoryId && !ds.get('item_categories', input.categoryId)) throw new FlowError('Category not found.');
    if (input.unitId && !ds.get('units', input.unitId)) throw new FlowError('Unit not found.');
    const code = clean(input.code);
    if (code) {
      const clash = db
        .prepare(`SELECT 1 FROM items WHERE code = ? AND id <> ? AND deleted_at IS NULL`)
        .get(code, input.id);
      if (clash) throw new FlowError(`Another item already has code ${code}.`);
    }

    const fields = {
      name,
      code,
      category_id: input.categoryId,
      base_unit_id: input.unitId,
      sale_price_paise: input.salePricePaise,
      purchase_price_paise: input.purchasePricePaise,
      min_stock_qty_milli: input.minStockMilli,
    };
    const item = existing ? ds.update('items', existing.id, fields) : ds.insert('items', { id: input.id, ...fields });

    const openings = db
      .prepare(
        `SELECT * FROM stock_adjustments WHERE item_id = ? AND adjustment_type = 'opening_stock' AND deleted_at IS NULL
         ORDER BY adjustment_date`,
      )
      .all(item.id) as Row[];
    const [first, ...extra] = openings;
    for (const o of extra) ds.softDelete('stock_adjustments', o.id);
    if (input.openingStockMilli === 0) {
      if (first) ds.softDelete('stock_adjustments', first.id);
    } else {
      const values = {
        quantity_milli: input.openingStockMilli,
        adjustment_date: input.openingStockDate,
        price_paise: input.purchasePricePaise,
        unit_id: input.unitId,
      };
      if (!first) ds.insert('stock_adjustments', { item_id: item.id, adjustment_type: 'opening_stock', ...values });
      else if (first.quantity_milli !== values.quantity_milli || first.adjustment_date !== values.adjustment_date) {
        ds.update('stock_adjustments', first.id, values);
      }
    }
    refreshAll(db, ds, [], [item.id]);
    return { id: item.id, refNumber: null, duplicate: false, warnings: [] };
  });
}

export function deleteItem(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    if (!ds.get('items', id)) throw new FlowError('Item not found.');
    ds.softDelete('items', id);
  });
}

export function restoreItem(db: Db, ds: DataService, id: string): void {
  ds.transaction(() => {
    if (!ds.get('items', id)) throw new FlowError('Item not found.');
    ds.restore('items', id);
  });
}

/** Adds or removes stock with a reason. */
export function adjustStock(db: Db, ds: DataService, input: StockAdjustInput): { id: string } {
  return ds.transaction(() => {
    const item = ds.get('items', input.itemId);
    if (!item || item.deleted_at) throw new FlowError('Item not found.');
    if (!(input.quantityMilli > 0)) throw new FlowError('Enter a quantity more than 0.');
    if (input.direction !== 'add' && input.direction !== 'reduce') throw new FlowError('Pick add or remove.');
    requireDate(input.date);
    const row = ds.insert('stock_adjustments', {
      item_id: item.id,
      adjustment_type: input.direction,
      quantity_milli: input.quantityMilli,
      adjustment_date: input.date,
      description: clean(input.reason),
      price_paise: item.purchase_price_paise,
      unit_id: item.base_unit_id,
    });
    refreshAll(db, ds, [], [item.id]);
    return { id: row.id };
  });
}
