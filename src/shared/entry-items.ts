// How the items of a bill are written in lists: "Soap × 10 Pcs, Rice × 2.50 Kg".
import type { EntryItem } from './api-types';
import { formatQty } from './format';

/** "10 Pcs", "2.50 Kg": no ".00" on whole numbers. */
export const qtyText = (i: { quantityMilli: number; unitShort: string | null }): string =>
  `${formatQty(i.quantityMilli).replace(/\.00$/, '')}${i.unitShort ? ` ${i.unitShort}` : ''}`;

export const itemText = (i: EntryItem): string => `${i.name} × ${qtyText(i)}`;
