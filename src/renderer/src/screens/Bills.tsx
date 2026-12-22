import { useEffect, useRef, useState } from 'react';
import type { BillList, BillRow, PartyOption, PayStatus, SalesByDay } from '../../../shared/api-types';
import { TXN_LABELS } from '../../../shared/api-types';
import { formatAmount, formatDate } from '../../../shared/format';
import { api } from '../api';
import { Money, PageHeader, ShortcutBar, StatusTag, useRowNav } from '../components/common';
import { receiptOf, rowClick } from '../components/entries';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { Modal, useUi, type BillsTab, type Route } from '../ui';
import { useReceipts, type ReceiptAction } from '../printing';
import { Kbd } from '../shortcut-labels';
import { useAuth } from '../auth';
import { CAN } from '../platform';

const TABS: { tab: BillsTab; label: string; key: string }[] = [
  { tab: 'sale', label: 'Sales', key: '1' },
  { tab: 'purchase', label: 'Purchases', key: '2' },
  { tab: 'payment_in', label: 'Money received', key: '3' },
  { tab: 'payment_out', label: 'Money paid', key: '4' },
  { tab: 'deleted', label: 'Deleted', key: '5' },
];

const PAGE = 300;

export function BillsScreen({ tab: initial }: { tab?: BillsTab }) {
  const ui = useUi();
  const { isOwner } = useAuth();
  const [tab, setTab] = useState<BillsTab>(initial ?? 'sale');
  const [range, setRange] = useDateRange('bills', 'this_month');
  const [chart, setChart] = useState(false);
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

  // a click shows the receipt; "Open to change" there opens the entry
  const open = (r: BillRow) => {
    const route: Route =
      r.txnType === 'sale' || r.txnType === 'purchase' ? { name: r.txnType, id: r.id } : { name: 'payment', kind: r.txnType === 'payment_in' ? 'in' : 'out', id: r.id };
    ui.showReceipt(receiptOf(r.txnType, r.id)!, route);
  };
  const rows = list?.rows ?? [];
  const nav = useRowNav(rows, open);

  const receipts = useReceipts();
  const act = (action: ReceiptAction, row?: BillRow) => {
    const r = row ?? nav.selected;
    if (!r) return;
    receipts.run(action, r.txnType === 'sale' || r.txnType === 'purchase' ? { kind: 'sale', id: r.id } : { kind: 'payment', id: r.id });
  };
  const listRequest = () => ({
    kind: 'bills',
    filter: { txnType, from: from || undefined, to: to || undefined, partyId: party?.id, status: (tab === 'sale' || tab === 'purchase') && status ? status : undefined, deleted: tab === 'deleted' },
    filterText: [party ? `Party: ${party.name}` : '', status ? `Status: ${status}` : ''].filter(Boolean),
  });
  const printList = async () => {
    if (!CAN.print) return;
    const r = await window.shop.download.print(listRequest());
    if (r.error) ui.toast(r.error, 'error');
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
    'ctrl+g': () => isBill && setChart(true),
    'ctrl+shift+p': () => printList(),
  });

  useEffect(() => {
    tableRef.current?.focus();
  }, [tab]);

  const isPayment = txnType === 'payment_in' || txnType === 'payment_out';
  const isBill = (tab === 'sale' || tab === 'purchase');
  return (
    <div className="screen list-screen">
      <PageHeader title="Bills" sub={list && `${list.count} entries`}>
        {isBill && (
          <button type="button" className="btn" onClick={() => setChart(true)}>
            Chart <Kbd>Ctrl+G</Kbd>
          </button>
        )}
        <DownloadButton request={listRequest} />
        {CAN.print && (
          <button type="button" className="btn" onClick={printList} title="Prints this list on A4 (pick the printer)">
            Print list <Kbd>Ctrl+Shift+P</Kbd>
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'sale' })}>
          New sale <Kbd>Alt+S</Kbd>
        </button>
      </PageHeader>
      <div className="tabs" role="tablist">
        {TABS.filter((t) => isOwner || !['purchase', 'payment_out'].includes(t.tab)).map((t) => (
          <button key={t.tab} type="button" role="tab" aria-selected={tab === t.tab} className={tab === t.tab ? 'active' : ''} onClick={() => setTab(t.tab)}>
            {t.label} <Kbd>Alt+{t.key}</Kbd>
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
              <option value="payment_in">Money received</option>
              <option value="payment_out">Money paid</option>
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
      {isBill && list && (
        <div className="sum-boxes" aria-label="Paid and unpaid">
          <div className="sum-box sum-paid">
            <span>Paid</span>
            <Money paise={list.receivedPaise} />
          </div>
          <b>+</b>
          <div className="sum-box sum-unpaid">
            <span>Unpaid</span>
            <Money paise={list.duePaise} />
          </div>
          <b>=</b>
          <div className="sum-box sum-total">
            <span>Total ({list.count} bills)</span>
            <Money paise={list.totalPaise} />
          </div>
        </div>
      )}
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
                {(CAN.print || CAN.pdfShare) && <th className="c-icons" />}
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((r, i) => (
                <tr key={r.id} className={i === nav.sel ? 'sel' : ''} {...rowClick(() => open(r), () => nav.setSel(i))}>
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
                  {(CAN.print || CAN.pdfShare) && (
                    <td className="c-icons">
                      {CAN.print && (
                        <button type="button" className="icon-btn row-icon" title="Print" tabIndex={-1} onClick={(e) => { e.stopPropagation(); act('print', r); }}>
                          <PrintIcon />
                        </button>
                      )}
                      {CAN.pdfShare && (
                        <button type="button" className="icon-btn row-icon" title="Share (PDF)" tabIndex={-1} onClick={(e) => { e.stopPropagation(); act('share', r); }}>
                          <ShareIcon />
                        </button>
                      )}
                    </td>
                  )}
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
                  {(CAN.print || CAN.pdfShare) && <td />}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
      {chart && isBill && <SalesChart type={tab === 'purchase' ? 'purchase' : 'sale'} from={from || null} to={to || null} onClose={() => setChart(false)} />}
      <ShortcutBar
        items={[
          { keys: 'Alt+1..5', label: 'tabs' },
          { keys: 'Alt+D', label: 'dates' },
          { keys: 'Ctrl+L', label: 'to list' },
          { keys: '↑ ↓', label: 'select' },
          { keys: 'Enter', label: 'receipt' },
          { keys: 'Ctrl+P', label: 'reprint selected' },
          { keys: 'Ctrl+G', label: 'chart' },
          { keys: 'Alt+F', label: 'PDF' },
          { keys: 'Alt+W', label: 'share' },
          { keys: 'Ctrl+Shift+D', label: 'download' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}

/** Sales (or purchases) by day for the period, as bars. */
function SalesChart({ type, from, to, onClose }: { type: 'sale' | 'purchase'; from: string | null; to: string | null; onClose: () => void }) {
  const [data, setData] = useState<SalesByDay | null>(null);
  useEffect(() => {
    (async () => {
      const r = from && to ? { from, to } : await api.dateRange();
      if (r.from && r.to) setData(await api.salesByDay(r.from, r.to, type));
      else setData({ rows: [], totals: { count: 0, totalPaise: 0, receivedPaise: 0, unpaidPaise: 0 } });
    })();
  }, [type, from, to]);
  const rows = data?.rows ?? [];
  const max = Math.max(1, ...rows.map((r) => r.totalPaise));
  return (
    <Modal title={`${type === 'sale' ? 'Sales' : 'Purchases'} by day`} onClose={onClose} wide>
      <div className="modal-body">
        {data && rows.length === 0 && <p className="muted">Nothing in this period.</p>}
        {rows.length > 0 && (
          <>
            <div className="bar-chart" role="img" aria-label="Bars by day">
              {rows.map((r) => (
                <div key={r.date} className="bar" title={`${formatDate(r.date)}: ${formatAmount(r.totalPaise)} (${r.count} bills)`}>
                  <span style={{ height: `${Math.max(2, (r.totalPaise / max) * 100)}%` }} />
                </div>
              ))}
            </div>
            <div className="bar-axis muted small">
              <span>{formatDate(rows[0].date)}</span>
              <span>Highest day {formatAmount(max)}</span>
              <span>{formatDate(rows[rows.length - 1].date)}</span>
            </div>
            <p>
              {data!.totals.count} bills · total <Money paise={data!.totals.totalPaise} />
            </p>
          </>
        )}
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" autoFocus onClick={onClose}>
          Close <Kbd>Esc</Kbd>
        </button>
      </div>
    </Modal>
  );
}

function PrintIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
      <rect x="6" y="14" width="12" height="7" />
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v14" />
    </svg>
  );
}
