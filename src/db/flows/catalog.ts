import type { CatalogRow } from '../../shared/api-types';
import type { DataService } from '../data-service';
import type { Db } from '../open';
import { FlowError, clean } from './common';

/** Adds a category (id empty) or renames one. Names are unique (case ignored). */
export function saveCategory(db: Db, ds: DataService, input: { id?: string | null; name: string }): { id: string } {
  return ds.transaction(() => {
    const name = clean(input.name);
    if (!name) throw new FlowError('Enter the category name.');
    const clash = db
      .prepare(`SELECT id FROM item_categories WHERE lower(name) = lower(?) AND deleted_at IS NULL AND id IS NOT ?`)
      .get(name, input.id ?? null) as { id: string } | undefined;
    if (clash) throw new FlowError(`There is already a category ${name}.`);
    if (input.id) {
      if (!ds.get('item_categories', input.id)) throw new FlowError('Category not found.');
      ds.update('item_categories', input.id, { name });
      return { id: input.id };
    }
    return { id: ds.insert('item_categories', { name }).id };
  });
}

/** Adds a unit (id empty) or renames one. The short name is what bills show (Kg, Pcs). */
export function saveUnit(db: Db, ds: DataService, input: { id?: string | null; name: string; shortName: string }): { id: string } {
  return ds.transaction(() => {
    const name = clean(input.name);
    const short = clean(input.shortName);
    if (!name || !short) throw new FlowError('Enter the unit name and its short name.');
    const clash = db
      .prepare(`SELECT id FROM units WHERE lower(short_name) = lower(?) AND deleted_at IS NULL AND id IS NOT ?`)
      .get(short, input.id ?? null) as { id: string } | undefined;
    if (clash) throw new FlowError(`There is already a unit ${short}.`);
    if (input.id) {
      if (!ds.get('units', input.id)) throw new FlowError('Unit not found.');
      ds.update('units', input.id, { name, short_name: short });
      return { id: input.id };
    }
    return { id: ds.insert('units', { name, short_name: short }).id };
  });
}

export function listCategories(db: Db): CatalogRow[] {
  return db
    .prepare(
      `SELECT c.id, c.name, (SELECT COUNT(*) FROM items i WHERE i.category_id = c.id AND i.deleted_at IS NULL) AS items
       FROM item_categories c WHERE c.deleted_at IS NULL ORDER BY c.name COLLATE NOCASE`,
    )
    .all() as CatalogRow[];
}

export function listUnits(db: Db): CatalogRow[] {
  return db
    .prepare(
      `SELECT u.id, u.name, u.short_name AS shortName, (SELECT COUNT(*) FROM items i WHERE i.base_unit_id = u.id AND i.deleted_at IS NULL) AS items
       FROM units u WHERE u.deleted_at IS NULL ORDER BY u.short_name COLLATE NOCASE`,
    )
    .all() as CatalogRow[];
}
