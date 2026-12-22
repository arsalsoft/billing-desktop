// Shared by every list of entries (Records, Bills, a party's record): what was on a bill, and
// what a click on a row does.
import { isBillKind } from '../../../shared/bill-kinds';
import { itemText, qtyText } from '../../../shared/entry-items';
import type { EntryItem } from '../../../shared/api-types';
import type { ReceiptRequest } from '../../../shared/receipt/types';
import { billRoute } from '../bill-routes';
import { CAN } from '../platform';
import { useUi } from '../ui';

/** The receipt of an entry: bills, returns, documents and payments have one; null for the rest. */
export function receiptOf(txnType: string, id: string): ReceiptRequest | null {
  if (isBillKind(txnType)) return { kind: 'sale', id };
  if (txnType === 'payment_in' || txnType === 'payment_out') return { kind: 'payment', id };
  return null;
}

/** Shows the receipt of a bill, document, return or payment ("Open to change" there opens it). False: it has none. */
export function useShowEntry(): (txnType: string, id: string) => boolean {
  const ui = useUi();
  return (txnType, id) => {
    const receipt = receiptOf(txnType, id);
    if (!receipt) return false;
    ui.showReceipt(receipt, isBillKind(txnType) ? billRoute(txnType, id) : { name: 'payment', kind: txnType === 'payment_in' ? 'in' : 'out', id });
    return true;
  };
}

/** One click on a row (one tap on the phone, where src/phone/touch.ts turns the tap into the row's opening). */
export const rowClick = (open: () => void, select?: () => void) =>
  CAN.mouse
    ? {
        onClick: () => {
          select?.();
          open();
        },
      }
    : { onClick: select, onDoubleClick: open };

/** The items of a bill, one under the other: name and quantity. */
export function EntryItems({ items, max = 4 }: { items: EntryItem[]; max?: number }) {
  if (items.length === 0) return null;
  const shown = items.length > max ? items.slice(0, max - 1) : items;
  return (
    <ul className="entry-items" title={items.map(itemText).join('\n')}>
      {shown.map((i, n) => (
        <li key={n} data-no-translate>
          <span dir="auto">{i.name}</span> <b>× {qtyText(i)}</b>
        </li>
      ))}
      {items.length > shown.length && <li className="muted">{`+ ${items.length - shown.length} more`}</li>}
    </ul>
  );
}
