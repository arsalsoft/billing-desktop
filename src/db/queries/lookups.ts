import type { Lookups } from '../../shared/api-types';
import type { Db } from '../open';

export function getLookups(db: Db): Lookups {
  return {
    paymentTypes: db
      .prepare(`SELECT id, name, kind FROM payment_types WHERE deleted_at IS NULL ORDER BY legacy_id IS NULL, legacy_id, name`)
      .all() as Lookups['paymentTypes'],
    units: db
      .prepare(`SELECT id, name, short_name AS shortName FROM units WHERE deleted_at IS NULL ORDER BY short_name`)
      .all() as Lookups['units'],
    categories: db
      .prepare(`SELECT id, name FROM item_categories WHERE deleted_at IS NULL ORDER BY name`)
      .all() as Lookups['categories'],
    paymentTerms: (
      db
        .prepare(`SELECT id, name, days, is_default AS isDefault FROM payment_terms WHERE deleted_at IS NULL ORDER BY days`)
        .all() as { id: string; name: string; days: number; isDefault: number }[]
    ).map((t) => ({ ...t, isDefault: t.isDefault === 1 })),
  };
}
