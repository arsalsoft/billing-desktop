import type { BillKind } from '../../shared/bill-kinds';
import type { Route } from './ui';

/** The screen of a bill of any kind (new when id is left out). */
export function billRoute(kind: BillKind, id?: string): Route {
  if (kind === 'sale') return { name: 'sale', id };
  if (kind === 'purchase') return { name: 'purchase', id };
  return { name: 'doc', kind, id };
}
