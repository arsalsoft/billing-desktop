// A party's whole record in numbers: how many bills, what they came to, what was received, and
// every item the party bought (or sold to the shop) with its quantity.
import type { PartyItemTotal, PartyStatement } from '../../../shared/api-types';
import { qtyText } from '../../../shared/entry-items';
import { formatAmount, formatDate } from '../../../shared/format';
import { Money } from './common';

function Sum({ label, paise, sub, cls = '' }: { label: string; paise: number; sub?: string; cls?: string }) {
  return (
    <div className={`record-sum ${cls}`}>
      <span>{label}</span>
      <b>
        <Money paise={paise} />
      </b>
      {sub && <small>{sub}</small>}
    </div>
  );
}

const bills = (n: number) => (n === 1 ? '1 bill' : `${n.toLocaleString('en-US')} bills`);

/** Totals of the record; the purchase side only when there is something in it. */
export function PartySums({ st }: { st: PartyStatement }) {
  const t = st.totals;
  const buys = t.purchases.count > 0 || t.purchaseReturns.count > 0 || t.paidPaise > 0;
  return (
    <div className="record-sums">
      <Sum label="Bought from the shop" paise={t.sales.totalPaise} sub={bills(t.sales.count)} />
      {t.saleReturns.count > 0 && <Sum label="Sale returns" paise={t.saleReturns.totalPaise} sub={`${t.saleReturns.count}`} />}
      <Sum label="Money received" paise={t.receivedPaise} cls="in" />
      {buys && <Sum label="Sold to the shop" paise={t.purchases.totalPaise} sub={bills(t.purchases.count)} />}
      {t.purchaseReturns.count > 0 && <Sum label="Purchase returns" paise={t.purchaseReturns.totalPaise} sub={`${t.purchaseReturns.count}`} />}
      {buys && <Sum label="Money paid" paise={t.paidPaise} cls="out" />}
      <Sum label={st.closingPaise < 0 ? 'To pay' : 'To collect'} paise={Math.abs(st.closingPaise)} cls={st.closingPaise < 0 ? 'out' : 'due'} />
    </div>
  );
}

/** Every item of the party's bills: how much in all, on how many bills, and when last. */
export function PartyItemsTable({ st }: { st: PartyStatement | null }) {
  const items: PartyItemTotal[] = st?.items ?? [];
  const sold = items.filter((i) => i.side === 'sold').reduce((a, i) => a + i.totalPaise, 0);
  const billed = st ? st.totals.sales.totalPaise - st.totals.saleReturns.totalPaise : 0;
  const both = items.some((i) => i.side === 'bought') && items.some((i) => i.side === 'sold');
  return (
    <table className="list" aria-label="Items bought">
      <thead>
        <tr>
          <th>Item</th>
          <th className="c-num">Quantity</th>
          <th className="c-num">Amount</th>
          <th className="c-num">Bills</th>
          <th>Last date</th>
        </tr>
      </thead>
      <tbody>
        {items.map((i, n) => (
          <tr key={n}>
            <td>
              <span dir="auto">{i.name}</span> {both && i.side === 'bought' && <small className="muted">Sold to the shop</small>}
            </td>
            <td className="c-num">{qtyText(i)}</td>
            <td className="c-num">{formatAmount(i.totalPaise)}</td>
            <td className="c-num">{i.bills}</td>
            <td>{formatDate(i.lastDate)}</td>
          </tr>
        ))}
        {items.length === 0 && (
          <tr>
            <td colSpan={5} className="empty">
              No items in these dates.
            </td>
          </tr>
        )}
      </tbody>
      {/* discounts given on a whole bill are not in any item's amount */}
      {items.some((i) => i.side === 'sold') && sold !== billed && (
        <tfoot>
          <tr>
            <td colSpan={2}>Discounts on whole bills</td>
            <td className="c-num">{formatAmount(billed - sold)}</td>
            <td colSpan={2} />
          </tr>
          <tr>
            <td colSpan={2}>Bought from the shop</td>
            <td className="c-num">{formatAmount(billed)}</td>
            <td colSpan={2} />
          </tr>
        </tfoot>
      )}
    </table>
  );
}
