import { useEffect, useRef, useState } from 'react';
import type { BillList, BillRow, PartyOption, PayStatus } from '../../../shared/api-types';
import { TXN_LABELS } from '../../../shared/api-types';
import { formatAmount, formatDate } from '../../../shared/format';
import { api } from '../api';
import { Money, PageHeader, ShortcutBar, StatusTag, useRowNav } from '../components/common';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { useUi, type BillsTab } from '../ui';
import { useReceipts, type ReceiptAction } from '../printing';

const TABS: { tab: BillsTab; label: string; key: string }[] = [
  { tab: 'sale', label: 'Sales', key: '1' },
  { tab: 'purchase', label: 'Purchases', key: '2' },
  { tab: 'payment_in', label: 'Payments in', key: '3' },
  { tab: 'payment_out', label: 'Payments out', key: '4' },
  { tab: 'deleted', label: 'Deleted', key: '5' },
];

const PAGE = 300;

export function BillsScreen({ tab: initial }: { tab?: BillsTab }) {
  const ui = useUi();
  const [tab, setTab] = useState<BillsTab>(initial ?? 'sale');
  const [range, setRange] = useDateRange('bills', 'all');
  const from = range.from ?? '';
  const to = range.to ?? '';
  const [party, setParty] = useState<PartyOption | null>(null);
  const [partyText, setPartyText] = useState('');
  const [status, setStatus] = useState<PayStatus | ''>('');
  const [deletedType, setDeletedType] = useState<'sale' | 'purchase' | 'payment_in' | 'payment_out'>('sale');
  const [limit, setLimit] = useState(PAGE);
  const [list, setList] = useState<BillList | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  const txnType = tab === 'deleted' ? deletedType : tab;
  useEffect(() => {
    let live = true;
    api
      .listBills({
        txnType,
        from: from || undefined,
        to: to || undefined,
        partyId: party?.id,
        status: (tab === 'sale' || tab === 'purchase') && status ? status : undefined,
        deleted: tab === 'deleted',
        limit,
      })
      .then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, [txnType, tab, from, to, party, status, limit]);

  const open = (r: BillRow) => {
    if (r.txnType === 'sale') ui.go({ name: 'sale', id: r.id });
    else if (r.txnType === 'purchase') ui.go({ name: 'purchase', id: r.id });
    else ui.go({ name: 'payment', kind: r.txnType === 'payment_in' ? 'in' : 'out', id: r.id });
  };
  const rows = list?.rows ?? [];
  const nav = useRowNav(rows, open);

  const receipts = useReceipts();
  const selectedReq = () => {
    const r = nav.selected;
    if (!r) return null;
    // 'sale' receipts cover sale and purchase bills
    return r.txnType === 'sale' || r.txnType === 'purchase' ? ({ kind: 'sale', id: r.id } as const) : ({ kind: 'payment', id: r.id } as const);
  };
  const act = (action: ReceiptAction) => {
    const req = selectedReq();
    if (req) receipts.run(action, req);
  };

  useKeys({
    'ctrl+p': () => act('print'),
    'alt+f': () => act('pdf'),
    'alt+w': () => act('share'),
    'alt+1': () => setTab('sale'),
    'alt+2': () => setTab('purchase'),
    'alt+3': () => setTab('payment_in'),
    'alt+4': () => setTab('payment_out'),
    'alt+5': () => setTab('deleted'),
    'ctrl+l': () => tableRef.current?.focus(),
  });

  useEffect(() => {
    tableRef.current?.focus();
  }, [tab]);

  const isPayment = txnType === 'payment_in' || txnType === 'payment_out';
  return (
    <div className="screen list-screen">
      <PageHeader title="Bills" sub={list && `${list.count} entries`}>
        <DownloadButton
          request={() => ({
            kind: 'bills',
            filter: { txnType, from: from || undefined, to: to || undefined, partyId: party?.id, status: (tab === 'sale' || tab === 'purchase') && status ? status : undefined, deleted: tab === 'deleted' },
            filterText: [party ? `Party: ${party.name}` : '', status ? `Status: ${status}` : ''].filter(Boolean),
          })}
        />
        <button type="button" className="btn" disabled={!nav.selected} onClick={() => act('share')}>
          Share <kbd>Alt+W</kbd>
        </button>
        <button type="button" className="btn" disabled={!nav.selected} onClick={() => act('pdf')}>
          PDF <kbd>Alt+F</kbd>
        </button>
        <button type="button" className="btn" disabled={!nav.selected} onClick={() => act('print')}>
          Print <kbd>Ctrl+P</kbd>
        </button>
        <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'sale' })}>
          New sale <kbd>Alt+S</kbd>
        </button>
      </PageHeader>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.tab} type="button" role="tab" aria-selected={tab === t.tab} className={tab === t.tab ? 'active' : ''} onClick={() => setTab(t.tab)}>
            {t.label} <kbd>Alt+{t.key}</kbd>
          </button>
        ))}
      </div>
      <div className="filters">
        <DateRange value={range} onChange={(v) => { setRange(v); setLimit(PAGE); }} />
        <label className="field inline party-filter">
          <span>Party</span>
          <SearchSelect<PartyOption>
            value={partyText}
            onChange={(t) => {
              setPartyText(t);
              if (!t.trim()) setParty(null);
            }}
            search={(t) => api.searchParties(t)}
            onPick={(p) => {
              setParty(p);
              setPartyText(p.name);
              setLimit(PAGE);
            }}
            optionKey={(p) => p.id}
            renderOption={(p) => <b>{p.name}</b>}
            placeholder="All parties"
          />
        </label>
        {(tab === 'sale' || tab === 'purchase') && (
          <label className="field inline">
            <span>Status</span>
            <select value={status} onChange={(e) => { setStatus(e.target.value as PayStatus | ''); setLimit(PAGE); }}>
              <option value="">All</option>
              <option value="paid">Paid</option>
              <option value="partial">Part paid</option>
              <option value="unpaid">Unpaid</option>
            </select>
          </label>
        )}
        {tab === 'deleted' && (
          <label className="field inline">
            <span>Kind</span>
            <select value={deletedType} onChange={(e) => setDeletedType(e.target.value as typeof deletedType)}>
              <option value="sale">Sales</option>
              <option value="purchase">Purchases</option>
              <option value="payment_in">Payments in</option>
              <option value="payment_out">Payments out</option>
            </select>
          </label>
        )}
        {(party || status) && (
          <button
            type="button"
            className="btn btn-small"
            onClick={() => {
              setParty(null);
              setPartyText('');
              setStatus('');
            }}
          >
            Clear filters
          </button>
        )}
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list" tabIndex={0} ref={tableRef} onKeyDown={nav.onKeyDown} aria-label="Bills">
            <thead>
              <tr>
                <th>Date</th>
                <th>No.</th>
                <th>{tab === 'deleted' ? 'Kind' : 'Party'}</th>
                {tab === 'deleted' && <th>Party</th>}
                <th className="c-num">{isPayment ? 'Amount' : 'Total'}</th>
                <th className="c-num">{isPayment ? 'Set against bills' : 'Received'}</th>
                <th className="c-num">{isPayment ? 'Advance' : 'Due'}</th>
                {!isPayment && <th>Status</th>}
                {tab === 'deleted' && <th>Deleted on</th>}
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((r, i) => (
                <tr key={r.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)} onDoubleClick={() => open(r)}>
                  <td>{formatDate(r.txnDate)}</td>
                  <td>{r.refNumber ?? ''}</td>
                  {tab === 'deleted' && <td>{TXN_LABELS[r.txnType]}</td>}
                  <td>{r.partyName}</td>
                  <td className="c-num">{formatAmount(r.totalPaise)}</td>
                  <td className="c-num">{formatAmount(isPayment ? r.totalPaise - r.duePaise : r.receivedPaise)}</td>
                  <td className="c-num">{formatAmount(r.duePaise)}</td>
                  {!isPayment && (
                    <td>
                      <StatusTag status={r.status} />
                    </td>
                  )}
                  {tab === 'deleted' && <td>{r.deletedAt ? new Date(r.deletedAt).toLocaleDateString('en-GB') : ''}</td>}
                </tr>
              ))}
            </tbody>
            {list && (
              <tfoot>
                <tr>
                  <td colSpan={tab === 'deleted' ? 4 : 3}>
                    <b>{list.count}</b> {list.count === 1 ? 'entry' : 'entries'}{' '}
                    {list.count > rows.length && (
                      <button type="button" className="btn btn-link" onClick={() => setLimit((l) => l + PAGE)}>
                        Showing {rows.length}, show more
                      </button>
                    )}
                  </td>
                  <td className="c-num">
                    <Money paise={list.totalPaise} />
                  </td>
                  <td className="c-num">
                    <Money paise={isPayment ? list.totalPaise - list.duePaise : list.receivedPaise} />
                  </td>
                  <td className="c-num">
                    <Money paise={list.duePaise} />
                  </td>
                  {!isPayment && <td />}
                  {tab === 'deleted' && <td />}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
      <ShortcutBar
        items={[
          { keys: 'Alt+1..5', label: 'tabs' },
          { keys: 'Alt+D', label: 'dates' },
          { keys: 'Ctrl+L', label: 'to list' },
          { keys: '↑ ↓', label: 'select' },
          { keys: 'Enter', label: 'open' },
          { keys: 'Ctrl+P', label: 'reprint selected' },
          { keys: 'Alt+F', label: 'PDF' },
          { keys: 'Alt+W', label: 'share' },
          { keys: 'Ctrl+Shift+D', label: 'download' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}
