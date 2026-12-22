import { useEffect, useRef, useState } from 'react';
import type { ItemOption, PartyOption } from '../../../shared/api-types';
import { rangeText } from '../../../shared/date-presets';
import { formatAmount, formatDate, formatTime } from '../../../shared/format';
import type { RecordFilter, RecordKind, RecordList, RecordRow } from '../../../db/queries/records';
import { api } from '../api';
import { Money, PageHeader, ShortcutBar, StatusTag, useRowNav } from '../components/common';
import { EntryItems, receiptOf, rowClick } from '../components/entries';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { withKeys } from '../platform';
import { useUi, type Route } from '../ui';
import { Kbd } from '../shortcut-labels';
import { billRoute } from '../bill-routes';
import type { BillKind } from '../../../shared/bill-kinds';

const KINDS: { kind: RecordKind; label: string }[] = [
  { kind: 'sale', label: 'Sales' },
  { kind: 'purchase', label: 'Purchases' },
  { kind: 'payment_in', label: 'Money received' },
  { kind: 'payment_out', label: 'Money paid' },
  { kind: 'expense', label: 'Expenses' },
  { kind: 'stock', label: 'Stock' },
  { kind: 'opening', label: 'Openings' },
  { kind: 'sale_return', label: 'Sale returns' },
  { kind: 'purchase_return', label: 'Purchase returns' },
  { kind: 'document', label: 'Estimates / orders' },
  { kind: 'money', label: 'Cash / bank' },
];
const KIND_LABEL: Record<string, string> = {
  sale: 'Sale', purchase: 'Purchase', payment_in: 'Money received', payment_out: 'Money paid', expense: 'Expense',
  stock: 'Stock adjustment', opening: 'Opening balance', sale_return: 'Sale return', purchase_return: 'Purchase return',
  money: 'Cash / bank', document: 'Estimates / orders / challans', estimate: 'Estimate', sale_order: 'Sale order', purchase_order: 'Purchase order', delivery_challan: 'Delivery challan',
};
const PAGE = 500;

/** The screen where a record is changed. */
export function routeForRecord(r: RecordRow): Route | null {
  if (r.source === 'adjustment') return r.itemId ? { name: 'item', id: r.itemId } : null;
  if (r.source === 'move') return { name: 'cashbank' };
  if (r.kind === 'document' || r.kind === 'sale_return' || r.kind === 'purchase_return') return billRoute(r.type as BillKind, r.id);
  if (r.kind === 'sale') return { name: 'sale', id: r.id };
  if (r.kind === 'purchase') return { name: 'purchase', id: r.id };
  if (r.kind === 'payment_in') return { name: 'payment', kind: 'in', id: r.id };
  if (r.kind === 'payment_out') return { name: 'payment', kind: 'out', id: r.id };
  if (r.kind === 'expense') return { name: 'expense', id: r.id };
  if (r.kind === 'opening' && r.partyId) return { name: 'partyForm', id: r.partyId };
  return null;
}

/** A record was clicked: its receipt on the screen; without one (expense, stock, cash) the entry itself. */
export function useOpenRecord(): (r: RecordRow) => void {
  const ui = useUi();
  return (r) => {
    const route = routeForRecord(r);
    const receipt = r.source === 'txn' ? receiptOf(r.type, r.id) : null;
    if (receipt) ui.showReceipt(receipt, route ?? undefined);
    else if (route) ui.go(route);
  };
}

export function RecordsScreen({ kinds: initialKinds }: { kinds?: RecordKind[] } = {}) {
  const ui = useUi();
  const [range, setRange] = useDateRange('records', 'this_month');
  const [kinds, setKinds] = useState<RecordKind[]>(initialKinds ?? []);
  const [party, setParty] = useState<PartyOption | null>(null);
  const [partyText, setPartyText] = useState('');
  const [item, setItem] = useState<ItemOption | null>(null);
  const [itemText, setItemText] = useState('');
  const [payType, setPayType] = useState('');
  const [status, setStatus] = useState<'' | 'paid' | 'partial' | 'unpaid'>('');
  const [deleted, setDeleted] = useState(false);
  const [search, setSearch] = useState('');
  const [oldest, setOldest] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [list, setList] = useState<RecordList | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const filter = (): RecordFilter => ({
    from: range.from,
    to: range.to,
    kinds,
    partyId: party?.id ?? null,
    itemId: item?.id ?? null,
    paymentTypeId: payType || null,
    status: status || null,
    includeDeleted: deleted,
    search,
    oldestFirst: oldest,
  });

  useEffect(() => {
    let live = true;
    api.records({ ...filter(), limit }).then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, [range, kinds, party, item, payType, status, deleted, search, oldest, limit]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = list?.rows ?? [];
  const open = useOpenRecord();
  const nav = useRowNav(rows, open);
  useKeys({
    'ctrl+f': () => searchRef.current?.focus(),
    'ctrl+l': () => tableRef.current?.focus(),
    'ctrl+o': () => setOldest((o) => !o),
  });

  const filterText = () =>
    [
      kinds.length ? `Types: ${kinds.map((k) => KIND_LABEL[k]).join(', ')}` : '',
      party ? `Party: ${party.name}` : '',
      item ? `Item: ${item.name}` : '',
      payType ? `Payment type: ${ui.lookups!.paymentTypes.find((p) => p.id === payType)?.name ?? ''}` : '',
      status ? `Status: ${status}` : '',
      deleted ? 'Deleted entries shown' : '',
      search ? `Search: ${search}` : '',
    ].filter(Boolean);

  const toggleKind = (k: RecordKind) => {
    setLimit(PAGE);
    setKinds((ks) => (ks.includes(k) ? ks.filter((x) => x !== k) : [...ks, k]));
  };
  const t = list?.totals;

  return (
    <div className="screen list-screen">
      <PageHeader title="Records" sub={list && `${t!.count.toLocaleString('en-US')} entries · ${rangeText(range)}`}>
        <DownloadButton request={() => ({ kind: 'records', filter: filter(), filterText: filterText() })} formats={['xlsx', 'pdf', 'csv']} />
      </PageHeader>
      <div className="filters records-filters">
        <DateRange value={range} onChange={(v) => { setRange(v); setLimit(PAGE); }} />
        <input ref={searchRef} className="search" placeholder={withKeys('Search bill, party, item, note', 'Ctrl+F')} value={search} onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} />
        <label className="field inline party-filter">
          <SearchSelect<PartyOption>
            value={partyText}
            onChange={(v) => { setPartyText(v); if (!v.trim()) setParty(null); }}
            search={(v) => api.searchParties(v)}
            onPick={(p) => { setParty(p); setPartyText(p.name); }}
            optionKey={(p) => p.id}
            renderOption={(p) => <b>{p.name}</b>}
            placeholder="All parties"
          />
        </label>
        <label className="field inline party-filter">
          <SearchSelect<ItemOption>
            value={itemText}
            onChange={(v) => { setItemText(v); if (!v.trim()) setItem(null); }}
            search={(v) => api.searchItems(v)}
            onPick={(i) => { setItem(i); setItemText(i.name); }}
            optionKey={(i) => i.id}
            renderOption={(i) => <b>{i.name}</b>}
            placeholder="All items"
          />
        </label>
        <label className="field inline">
          <span>Paid by</span>
          <select value={payType} onChange={(e) => setPayType(e.target.value)}>
            <option value="">All</option>
            {ui.lookups!.paymentTypes.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
        <label className="field inline">
          <span>Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="">All</option>
            <option value="paid">Paid</option>
            <option value="partial">Part paid</option>
            <option value="unpaid">Unpaid</option>
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={deleted} onChange={(e) => setDeleted(e.target.checked)} /> Deleted
        </label>
        <button type="button" className="btn btn-small" onClick={() => setOldest((o) => !o)}>
          {oldest ? 'Oldest first' : 'Newest first'} <Kbd>Ctrl+O</Kbd>
        </button>
      </div>
      <div className="chips" role="group" aria-label="Types">
        {KINDS.map((k) => (
          <button key={k.kind} type="button" className={`chip ${kinds.includes(k.kind) ? 'on' : ''}`} aria-pressed={kinds.includes(k.kind)} onClick={() => toggleKind(k.kind)}>
            {k.label}
          </button>
        ))}
        {kinds.length > 0 && (
          <button type="button" className="btn btn-link" onClick={() => setKinds([])}>
            All types
          </button>
        )}
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list" tabIndex={0} ref={tableRef} onKeyDown={nav.onKeyDown} aria-label="Records">
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>No.</th>
                <th>Party</th>
                <th>Items</th>
                <th className="c-num">Amount</th>
                <th className="c-num">Received / paid</th>
                <th className="c-num">Balance</th>
                <th>Paid by</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((r, i) => (
                <tr
                  key={`${r.source}-${r.id}`}
                  className={`${i === nav.sel ? 'sel' : ''} ${r.deleted ? 'deleted-row' : ''}`}
                  {...rowClick(() => open(r), () => nav.setSel(i))}
                >
                  <td className="when">
                    {formatDate(r.date)} <small>{formatTime(r.timeSeconds)}</small>
                  </td>
                  <td>
                    {r.type === 'opening_stock' ? 'Opening stock' : r.kind === 'document' ? KIND_LABEL[r.type] : KIND_LABEL[r.kind]} {r.status && r.status !== 'paid' && <StatusTag status={r.status} />}
                  </td>
                  <td>{r.number ?? ''}</td>
                  <td className="party-cell"><span dir="auto">{r.source === 'adjustment' ? '' : (r.party ?? '')}</span></td>
                  <td className="items-cell">{r.source === 'adjustment' ? <span dir="auto">{r.party ?? ''}</span> : <EntryItems items={r.items} />}</td>
                  <td className="c-num">{r.amountPaise ? formatAmount(r.amountPaise) : ''}</td>
                  <td className="c-num">{r.paidPaise ? formatAmount(r.paidPaise) : ''}</td>
                  <td className="c-num">{r.balancePaise ? formatAmount(r.balancePaise) : ''}</td>
                  <td>{r.paymentType ?? ''}</td>
                  <td className="note-cell">{r.note ?? ''}</td>
                </tr>
              ))}
              {list && rows.length === 0 && (
                <tr>
                  <td colSpan={10} className="empty">Nothing in {rangeText(range)} with these filters.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {t && (
          <div className="totals-bar">
            <span>Sales<b><Money paise={t.salesPaise} /></b></span>
            <span>Purchases<b><Money paise={t.purchasesPaise} /></b></span>
            <span>Money in<b><Money paise={t.moneyInPaise} /></b></span>
            <span>Money out<b><Money paise={t.moneyOutPaise} /></b></span>
            <span>Expenses<b><Money paise={t.expensesPaise} /></b></span>
            <span>Net<b><Money paise={t.netPaise} sign /></b></span>
            {t.count > rows.length && (
              <button type="button" className="btn btn-link" onClick={() => setLimit((l) => l + PAGE)}>
                Showing {rows.length.toLocaleString('en-US')} of {t.count.toLocaleString('en-US')}: show more
              </button>
            )}
          </div>
        )}
      </div>
      <ShortcutBar
        items={[
          { keys: 'Alt+D', label: 'dates' },
          { keys: 'Ctrl+F', label: 'search' },
          { keys: 'Ctrl+L', label: 'to list' },
          { keys: '↑ ↓ Enter', label: 'receipt' },
          { keys: 'Ctrl+O', label: 'oldest / newest' },
          { keys: 'Ctrl+Shift+D', label: 'download' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}
