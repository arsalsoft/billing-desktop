import { useEffect, useRef, useState } from 'react';
import type { BillList, BillRow } from '../../../shared/api-types';
import { BILL_KINDS, DOCUMENT_KINDS, type BillKind } from '../../../shared/bill-kinds';
import { formatAmount, formatDate } from '../../../shared/format';
import { api } from '../api';
import { billRoute } from '../bill-routes';
import { Money, PageHeader, ShortcutBar, StatusTag, useRowNav } from '../components/common';
import { rowClick } from '../components/entries';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';
import { useKeys } from '../keys';
import { CAN } from '../platform';
import { useReceipts } from '../printing';
import { Kbd } from '../shortcut-labels';
import { useAuth } from '../auth';
import { useUi } from '../ui';

/** Every paper the shop makes: sale and purchase bills, estimates, orders, challans and returns. */
const TABS: BillKind[] = ['sale', 'purchase', ...DOCUMENT_KINDS];
const TAB_LABEL: Partial<Record<BillKind, string>> = { sale: 'Sale bills', purchase: 'Purchase bills' };

export function DocumentsScreen({ tab: initial }: { tab?: BillKind }) {
  const ui = useUi();
  const { isOwner } = useAuth();
  const [tab, setTab] = useState<BillKind>(initial && TABS.includes(initial) ? initial : 'sale');
  const [range, setRange] = useDateRange('documents', 'this_month');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [list, setList] = useState<BillList | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const info = BILL_KINDS[tab];

  useEffect(() => {
    let live = true;
    api.listBills({ txnType: tab, from: range.from ?? undefined, to: range.to ?? undefined, limit: 1000 }).then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, [tab, range.from, range.to]);

  const rows = (list?.rows ?? []).filter((r) => !onlyOpen || r.docStatus !== 'converted');
  const open = (r: BillRow) => ui.showReceipt({ kind: 'sale', id: r.id }, billRoute(tab, r.id));
  const nav = useRowNav(rows, open);
  const receipts = useReceipts();

  useKeys({
    ...Object.fromEntries(TABS.map((k, i) => [`alt+${i + 1}`, () => setTab(k)])),
    'ctrl+n': () => ui.go(billRoute(tab)),
    'ctrl+l': () => tableRef.current?.focus(),
    'ctrl+p': () => nav.selected && receipts.print({ kind: 'sale', id: nav.selected.id }),
  });
  useEffect(() => tableRef.current?.focus(), [tab]);

  return (
    <div className="screen list-screen">
      <PageHeader title="Documents" sub={list && `${rows.length} ${info.plural.toLowerCase()}`}>
        <DownloadButton request={() => ({ kind: 'bills', filter: { txnType: tab, from: range.from ?? undefined, to: range.to ?? undefined }, filterText: [info.plural] })} />
        <button type="button" className="btn btn-primary" onClick={() => ui.go(billRoute(tab))}>
          New {info.label.toLowerCase()} <Kbd>Ctrl+N</Kbd>
        </button>
      </PageHeader>
      <div className="tabs" role="tablist">
        {TABS.map((k, i) => (isOwner || BILL_KINDS[k].side === 'customer') && (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
            {TAB_LABEL[k] ?? BILL_KINDS[k].plural} <Kbd>Alt+{i + 1}</Kbd>
          </button>
        ))}
      </div>
      <div className="filters">
        <DateRange value={range} onChange={setRange} />
        {info.document && (
          <label className="check">
            <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Open only
          </label>
        )}
        <span className="muted small">
          {info.document
            ? `No stock or balance change. Convert to a ${info.convertsTo} from the ${info.label.toLowerCase()}.`
            : !info.returnOf
              ? 'Click a bill to see its receipt.'
              : info.side === 'customer'
              ? 'Credit note: stock comes back, the customer owes less (or is paid back).'
              : 'Debit note: stock goes back, the shop owes the supplier less (or gets money back).'}
        </span>
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list" tabIndex={0} ref={tableRef} onKeyDown={nav.onKeyDown} aria-label={info.plural}>
            <thead>
              <tr>
                <th>Date</th>
                <th>No.</th>
                <th>Party</th>
                <th className="c-num">Total</th>
                {!info.document && <th className="c-num">{!info.returnOf ? (tab === 'sale' ? 'Received' : 'Paid') : info.side === 'customer' ? 'Paid back' : 'Received back'}</th>}
                <th>Status</th>
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((r, i) => (
                <tr key={r.id} className={i === nav.sel ? 'sel' : ''} {...rowClick(() => open(r), () => nav.setSel(i))}>
                  <td>{formatDate(r.txnDate)}</td>
                  <td>{r.refNumber ?? ''}</td>
                  <td>{r.partyName}</td>
                  <td className="c-num">{formatAmount(r.totalPaise)}</td>
                  {!info.document && <td className="c-num">{formatAmount(r.receivedPaise)}</td>}
                  <td>
                    {info.document ? (
                      <span className={`tag ${r.docStatus === 'converted' ? 'tag-paid' : 'tag-partial'}`}>{r.docStatus === 'converted' ? 'Converted' : 'Open'}</span>
                    ) : (
                      <StatusTag status={r.status} />
                    )}
                  </td>
                </tr>
              ))}
              {list && rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty">
                    No {info.plural.toLowerCase()}{CAN.keyHints ? ' in this period. New one: Ctrl+N.' : ' in this period.'}
                  </td>
                </tr>
              )}
            </tbody>
            {list && rows.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={3}>{rows.length} entries</td>
                  <td className="c-num">
                    <Money paise={rows.reduce((a, r) => a + r.totalPaise, 0)} />
                  </td>
                  {!info.document && <td />}
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
      <ShortcutBar
        items={[
          { keys: 'Alt+1..8', label: 'kinds' },
          { keys: 'Ctrl+N', label: 'new' },
          { keys: '↑ ↓ Enter', label: 'receipt' },
          { keys: 'Ctrl+P', label: 'print selected' },
          { keys: 'Alt+D', label: 'dates' },
        ]}
      />
    </div>
  );
}
