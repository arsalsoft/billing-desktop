import { useEffect, useState } from 'react';
import type { DayBook, PartyBalances, SalesByDay, StockSummary } from '../../../shared/api-types';
import { TXN_LABELS } from '../../../shared/api-types';
import { formatAmount, formatDate, formatQty, formatTime, isoDate } from '../../../shared/format';
import { api } from '../api';
import { Balance, Money, PageHeader, ShortcutBar } from '../components/common';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';
import { DateField } from '../components/fields';
import { useKeys } from '../keys';
import { useUi } from '../ui';

type Tab = 'sales' | 'purchases' | 'expenses' | 'parties' | 'stock' | 'day';
const TABS: { tab: Tab; label: string; key: string }[] = [
  { tab: 'sales', label: 'Sales by day', key: '1' },
  { tab: 'purchases', label: 'Purchases by day', key: '2' },
  { tab: 'expenses', label: 'Expenses by category', key: '3' },
  { tab: 'parties', label: 'Party balances', key: '4' },
  { tab: 'stock', label: 'Stock summary', key: '5' },
  { tab: 'day', label: 'Day book', key: '6' },
];

export function ReportsScreen({ tab: initial }: { tab?: Tab } = {}) {
  const [tab, setTab] = useState<Tab>(initial ?? 'sales');
  useKeys(Object.fromEntries(TABS.map((t) => [`alt+${t.key}`, () => setTab(t.tab)])));
  return (
    <div className="screen list-screen">
      <PageHeader title="Reports" sub="Download any report as Excel or PDF (Ctrl+Shift+D)." />
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.tab} type="button" role="tab" aria-selected={tab === t.tab} className={tab === t.tab ? 'active' : ''} onClick={() => setTab(t.tab)}>
            {t.label} <kbd>Alt+{t.key}</kbd>
          </button>
        ))}
      </div>
      {tab === 'sales' && <ByDayReport type="sale" />}
      {tab === 'purchases' && <ByDayReport type="purchase" />}
      {tab === 'expenses' && <ExpensesReport />}
      {tab === 'parties' && <PartyReport />}
      {tab === 'stock' && <StockReport />}
      {tab === 'day' && <DayBookReport />}
      <ShortcutBar items={[{ keys: 'Alt+1..6', label: 'reports' }, { keys: 'Alt+D', label: 'dates' }, { keys: 'Ctrl+Shift+D', label: 'download' }, { keys: 'Esc', label: 'back' }]} />
    </div>
  );
}

/** A range for reports that need real dates: "All dates" = first entry to today. */
async function realRange(from: string | null, to: string | null): Promise<{ from: string; to: string }> {
  if (from && to) return { from, to };
  const r = await api.dateRange();
  const today = isoDate();
  return { from: from ?? r.from ?? today, to: to ?? (r.to && r.to > today ? r.to : today) };
}

function ByDayReport({ type }: { type: 'sale' | 'purchase' }) {
  const [range, setRange] = useDateRange(type === 'sale' ? 'report-sales' : 'report-purchases', 'this_month');
  const [r, setR] = useState<SalesByDay | null>(null);
  useEffect(() => {
    let live = true;
    realRange(range.from, range.to).then(({ from, to }) => api.salesByDay(from, to, type).then((x) => live && setR(x)));
    return () => {
      live = false;
    };
  }, [range, type]);
  const word = type === 'sale' ? 'Received' : 'Paid';
  return (
    <>
      <div className="filters">
        <DateRange value={range} onChange={setRange} />
        <DownloadButton request={() => ({ kind: 'salesByDay', from: range.from, to: range.to, type })} />
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>Date</th>
                <th className="c-num">Bills</th>
                <th className="c-num">Total</th>
                <th className="c-num">{word}</th>
                <th className="c-num">Unpaid</th>
              </tr>
            </thead>
            <tbody>
              {r?.rows.map((d) => (
                <tr key={d.date}>
                  <td>{formatDate(d.date)}</td>
                  <td className="c-num">{d.count}</td>
                  <td className="c-num">{formatAmount(d.totalPaise)}</td>
                  <td className="c-num">{formatAmount(d.receivedPaise)}</td>
                  <td className="c-num">{formatAmount(d.unpaidPaise)}</td>
                </tr>
              ))}
              {r && r.rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">No {type === 'sale' ? 'sales' : 'purchases'} in this range.</td>
                </tr>
              )}
            </tbody>
            {r && (
              <tfoot>
                <tr>
                  <td>{r.rows.length} days</td>
                  <td className="c-num">{r.totals.count}</td>
                  <td className="c-num"><Money paise={r.totals.totalPaise} /></td>
                  <td className="c-num"><Money paise={r.totals.receivedPaise} /></td>
                  <td className="c-num"><Money paise={r.totals.unpaidPaise} /></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </>
  );
}

function ExpensesReport() {
  const [range, setRange] = useDateRange('report-expenses', 'this_month');
  const [r, setR] = useState<{ rows: { category: string; count: number; totalPaise: number }[]; totalPaise: number; count: number } | null>(null);
  useEffect(() => {
    api.expensesByCategory(range.from, range.to).then(setR);
  }, [range]);
  return (
    <>
      <div className="filters">
        <DateRange value={range} onChange={setRange} />
        <DownloadButton request={() => ({ kind: 'expensesByCategory', from: range.from, to: range.to })} />
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>Category</th>
                <th className="c-num">Entries</th>
                <th className="c-num">Total</th>
              </tr>
            </thead>
            <tbody>
              {r?.rows.map((x) => (
                <tr key={x.category}>
                  <td>{x.category}</td>
                  <td className="c-num">{x.count}</td>
                  <td className="c-num">{formatAmount(x.totalPaise)}</td>
                </tr>
              ))}
              {r && r.rows.length === 0 && (
                <tr>
                  <td colSpan={3} className="empty">No expenses in this range.</td>
                </tr>
              )}
            </tbody>
            {r && (
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="c-num">{r.count}</td>
                  <td className="c-num"><Money paise={r.totalPaise} /></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </>
  );
}

function PartyReport() {
  const ui = useUi();
  const [r, setR] = useState<PartyBalances | null>(null);
  useEffect(() => {
    api.partyBalances().then(setR);
  }, []);
  return (
    <>
      <div className="filters">
        {r && (
          <span className="filter-sum big">
            To collect <Money paise={r.toCollectPaise} /> · To pay <Money paise={r.toPayPaise} /> · Net <Money paise={r.netPaise} />
          </span>
        )}
        <DownloadButton request={() => ({ kind: 'partyBalances' })} />
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>Party</th>
                <th>Phone</th>
                <th>Last bill</th>
                <th className="c-num">Balance</th>
              </tr>
            </thead>
            <tbody>
              {r?.rows.map((p) => (
                <tr key={p.id} onDoubleClick={() => ui.go({ name: 'party', id: p.id })}>
                  <td>{p.name}</td>
                  <td>{p.phone ?? ''}</td>
                  <td>{formatDate(p.lastBillDate)}</td>
                  <td className="c-num"><Balance paise={p.balancePaise} /></td>
                </tr>
              ))}
            </tbody>
            {r && (
              <tfoot>
                <tr>
                  <td colSpan={3}>{r.rows.length} parties with a balance</td>
                  <td className="c-num"><Money paise={r.netPaise} /></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </>
  );
}

function StockReport() {
  const [r, setR] = useState<StockSummary | null>(null);
  useEffect(() => {
    api.stockSummary().then(setR);
  }, []);
  return (
    <>
      <div className="filters">
        <DownloadButton request={() => ({ kind: 'stock' })} />
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>Item</th>
                <th className="c-num">Stock</th>
                <th>Unit</th>
                <th className="c-num">Purchase price</th>
                <th className="c-num">Value</th>
              </tr>
            </thead>
            <tbody>
              {r?.rows.map((i) => (
                <tr key={i.id}>
                  <td>{i.name}</td>
                  <td className={`c-num ${i.stockMilli < 0 ? 'low' : ''}`}>{formatQty(i.stockMilli)}</td>
                  <td>{i.unitShort ?? ''}</td>
                  <td className="c-num">{formatAmount(i.purchasePricePaise)}</td>
                  <td className="c-num">{formatAmount(i.valuePaise)}</td>
                </tr>
              ))}
            </tbody>
            {r && (
              <tfoot>
                <tr>
                  <td>{r.rows.length} items</td>
                  <td className="c-num">{formatQty(r.totalQtyMilli)}</td>
                  <td colSpan={2} />
                  <td className="c-num"><Money paise={r.totalValuePaise} /></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </>
  );
}

const ADJ: Record<string, string> = { opening_stock: 'Opening stock', add: 'Stock added', reduce: 'Stock removed' };

function DayBookReport() {
  const ui = useUi();
  const [date, setDate] = useState(isoDate);
  const [r, setR] = useState<DayBook | null>(null);
  useEffect(() => {
    api.dayBook(date).then(setR);
  }, [date]);
  const open = (type: string, id: string) => {
    if (type === 'sale') ui.go({ name: 'sale', id });
    else if (type === 'purchase') ui.go({ name: 'purchase', id });
    else if (type === 'expense') ui.go({ name: 'expense', id });
    else if (type === 'payment_in' || type === 'payment_out') ui.go({ name: 'payment', kind: type === 'payment_in' ? 'in' : 'out', id });
  };
  return (
    <>
      <div className="filters">
        <label className="field inline">
          <span>Date</span>
          <DateField value={date} onValue={setDate} />
        </label>
        {r &&
          Object.entries(r.totalsByType).map(([type, t]) => (
            <span key={type} className="filter-sum">
              {TXN_LABELS[type] ?? type}: {t.count} · <Money paise={t.totalPaise} />
            </span>
          ))}
        <DownloadButton request={() => ({ kind: 'dayBook', date })} />
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>Time</th>
                <th>Entry</th>
                <th>No.</th>
                <th>Party</th>
                <th className="c-num">Total</th>
                <th className="c-num">Paid</th>
                <th className="c-num">Unpaid</th>
              </tr>
            </thead>
            <tbody>
              {r?.rows.map((x) => (
                <tr key={x.id} onDoubleClick={() => open(x.txnType, x.id)}>
                  <td>{formatTime(x.timeSeconds)}</td>
                  <td>{TXN_LABELS[x.txnType] ?? x.txnType}</td>
                  <td>{x.refNumber ?? ''}</td>
                  <td>{x.partyName}</td>
                  <td className="c-num">{formatAmount(x.totalPaise)}</td>
                  <td className="c-num">{formatAmount(x.paidPaise)}</td>
                  <td className="c-num">{formatAmount(x.balancePaise)}</td>
                </tr>
              ))}
              {r?.adjustments.map((a) => (
                <tr key={a.id}>
                  <td />
                  <td>{ADJ[a.type] ?? a.type}</td>
                  <td />
                  <td>
                    {a.itemName} · {formatQty(a.quantityMilli)} {a.description ? `· ${a.description}` : ''}
                  </td>
                  <td colSpan={3} />
                </tr>
              ))}
              {r && r.rows.length + r.adjustments.length === 0 && (
                <tr>
                  <td colSpan={7} className="empty">Nothing on {formatDate(date)}.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
