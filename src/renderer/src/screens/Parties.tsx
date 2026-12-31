import { useEffect, useRef, useState } from 'react';
import type { ItemOption, PartyDetail, PartyRow, PartyStatement, PartyType } from '../../../shared/api-types';
import { TXN_LABELS } from '../../../shared/api-types';
import { formatAmount, formatDate, formatTime, isoDate } from '../../../shared/format';
import { api, newId } from '../api';
import { Balance, FormActions, Money, PageHeader, ShortcutBar, useRowNav } from '../components/common';
import { DateField, MoneyField } from '../components/fields';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { Modal, useUi } from '../ui';
import { FORM_KEYS } from '../../../shared/shortcuts';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';
import { presetRange } from '../../../shared/date-presets';
import { useReceipts } from '../printing';
import type { RecordKind, RecordList, RecordRow } from '../../../db/queries/records';
import { useOpenRecord } from './Records';
import { EntryItems, rowClick, useShowEntry } from '../components/entries';
import { PartyItemsTable, PartySums } from '../components/PartyRecord';
import { Kbd } from '../shortcut-labels';
import { CAN } from '../platform';
import { useAuth } from '../auth';

const TYPE_LABEL: Record<PartyType, string> = { customer: 'Customer', supplier: 'Supplier', both: 'Both' };

// --------------------------------------------------- list + selected party

const TXN_FILTERS: { value: string; label: string; kinds: RecordKind[] }[] = [
  { value: '', label: 'All entries', kinds: ['sale', 'purchase', 'payment_in', 'payment_out', 'opening', 'sale_return', 'purchase_return'] },
  { value: 'sale', label: 'Sales', kinds: ['sale'] },
  { value: 'purchase', label: 'Purchases', kinds: ['purchase'] },
  { value: 'payment_in', label: 'Money received', kinds: ['payment_in'] },
  { value: 'payment_out', label: 'Money paid', kinds: ['payment_out'] },
  { value: 'opening', label: 'Opening balance', kinds: ['opening'] },
];

/** Two panes: parties on the left; the selected party and its entries on the right. */
export function PartiesScreen({ id: initialId }: { id?: string } = {}) {
  const ui = useUi();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'balance' | 'name'>('name');
  const [rows, setRows] = useState<PartyRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  useEffect(() => {
    let live = true;
    api.listParties(search, sort).then((r) => {
      if (!live) return;
      setRows(r);
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [search, sort]);

  const nav = useRowNav(rows, (p) => ui.go({ name: 'party', id: p.id }));
  // Opened for one party (e.g. from Home): select it once the list is there.
  const picked = useRef(false);
  useEffect(() => {
    if (!loaded || picked.current || !initialId) return;
    picked.current = true;
    const i = rows.findIndex((r) => r.id === initialId);
    if (i >= 0) {
      nav.setSel(i);
      requestAnimationFrame(() => tableRef.current?.focus());
    }
  }, [loaded, rows, initialId]); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = nav.selected ?? null;
  useKeys({
    'ctrl+f': () => searchRef.current?.focus(),
    'ctrl+n': () => ui.go({ name: 'partyForm' }),
    'ctrl+b': () => setSort((s) => (s === 'balance' ? 'name' : 'balance')),
    'ctrl+l': () => tableRef.current?.focus(),
  });

  const toCollect = rows.filter((r) => r.balancePaise > 0).reduce((a, r) => a + r.balancePaise, 0);
  const toPay = rows.filter((r) => r.balancePaise < 0).reduce((a, r) => a - r.balancePaise, 0);
  const [reminding, setReminding] = useState(false);

  return (
    <div className="screen list-screen">
      <PageHeader title="Parties" sub={`${rows.length} parties`}>
        <DownloadButton request={() => ({ kind: 'parties', search, sort })} />
        {CAN.reminders && (
          <button type="button" className="btn" onClick={() => setReminding(true)} title="Statement PDFs and a message for WhatsApp, for the parties you pick">
            Reminders…
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'partyForm' })}>
          New party <Kbd>Ctrl+N</Kbd>
        </button>
      </PageHeader>
      <div className="panes">
        <section className="card pane-left">
          <input
            ref={searchRef}
            autoFocus={!initialId}
            className="search"
            placeholder="Search name or phone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                tableRef.current?.focus();
                nav.onKeyDown(e);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                tableRef.current?.focus();
              }
            }}
          />
          <div className="pane-sub">
            <select value={sort} onChange={(e) => setSort(e.target.value as 'balance' | 'name')} aria-label="Sort">
              <option value="name">By name</option>
              <option value="balance">Most owed first</option>
            </select>
            <span className="small">
              <span className="collect">
                <Money paise={toCollect} />
              </span>{' '}
              ·{' '}
              <span className="pay">
                <Money paise={toPay} />
              </span>
            </span>
          </div>
          <div className="table-wrap">
            <table className="list pane-list" tabIndex={0} ref={tableRef} onKeyDown={nav.onKeyDown} aria-label="Parties">
              <thead>
                <tr>
                  <th>Party</th>
                  <th className="c-num">Balance</th>
                </tr>
              </thead>
              <tbody ref={nav.tableRef}>
                {rows.map((p, i) => (
                  <tr key={p.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)} onDoubleClick={() => ui.go({ name: 'party', id: p.id })}>
                    <td className="ellipsis">{p.name}</td>
                    <td className={`c-num ${p.balancePaise > 0 ? 'collect' : p.balancePaise < 0 ? 'pay' : 'muted'}`}>{formatAmount(Math.abs(p.balancePaise))}</td>
                  </tr>
                ))}
                {loaded && rows.length === 0 && (
                  <tr>
                    <td colSpan={2} className="empty">
                      No party found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
        {selected ? <PartyPane key={selected.id} partyId={selected.id} onChanged={() => setSearch((s) => s)} /> : <section className="card pane-right empty">Pick a party on the left.</section>}
      </div>
      {reminding && <RemindersDialog onClose={() => setReminding(false)} />}
      <ShortcutBar
        items={[
          { keys: 'Ctrl+F', label: 'search' },
          { keys: '↑ ↓', label: 'next party' },
          { keys: 'Enter', label: 'full statement' },
          { keys: 'F2', label: 'edit' },
          { keys: 'Alt+P / Alt+O', label: 'money received / paid' },
          { keys: 'Alt+W', label: 'share statement' },
          { keys: 'Ctrl+N', label: 'new party' },
          { keys: 'Ctrl+B', label: 'sort' },
        ]}
      />
    </div>
  );
}

/** The right pane: the party's card and its entries. */
function PartyPane({ partyId }: { partyId: string; onChanged: () => void }) {
  const ui = useUi();
  const { isOwner } = useAuth();
  const [party, setParty] = useState<PartyDetail | null>(null);
  const [list, setList] = useState<RecordList | null>(null);
  const [filter, setFilter] = useState('');
  const [text, setText] = useState('');
  const [view, setView] = useState<'entries' | 'items'>('entries');
  const [st, setSt] = useState<PartyStatement | null>(null);

  useEffect(() => {
    let live = true;
    api.party(partyId).then((p) => live && setParty(p));
    api.partyStatement(partyId, '2000-01-01', isoDate()).then((r) => live && setSt(r));
    return () => {
      live = false;
    };
  }, [partyId]);
  useEffect(() => {
    if (!isOwner) return; // a salesman sees the entries of the statement (below)
    let live = true;
    const kinds = TXN_FILTERS.find((f) => f.value === filter)!.kinds;
    api.records({ partyId, kinds, search: text, limit: 300 }).then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, [partyId, filter, text, isOwner]);

  const receipts = useReceipts();
  const statement = () => ({ kind: 'statement', partyId, from: '2000-01-01', to: isoDate() }) as const;
  useKeys({
    f2: () => ui.go({ name: 'partyForm', id: partyId }),
    'alt+p': () => ui.go({ name: 'payment', kind: 'in', partyId }),
    'alt+o': () => ui.go({ name: 'payment', kind: 'out', partyId }),
    'alt+w': () => receipts.share(statement()),
    'alt+m': () => CAN.reminders && party && party.balancePaise > 0 && remind([partyId]),
  });
  const remind = useReminders();

  const open = useOpenRecord();
  const entries = isOwner ? list?.rows : st && salesmanEntries(st, TXN_FILTERS.find((f) => f.value === filter)!.kinds, text);

  if (!party) return <section className="card pane-right" />;
  return (
    <section className="pane-right">
      <div className="card party-card">
        <div className="pc-main">
          <h2>{party.name}</h2>
          <div className="pc-lines muted">
            <span>{party.phone ?? 'No phone'}</span>
            {party.address && <span>{party.address}</span>}
            <span>{TYPE_LABEL[party.partyType]}</span>
          </div>
        </div>
        <div className="pc-balance">
          <small>{party.balancePaise > 0 ? 'To collect' : party.balancePaise < 0 ? 'To pay' : 'Balance'}</small>
          <b className={party.balancePaise > 0 ? 'collect' : party.balancePaise < 0 ? 'pay' : 'muted'}>
            <Money paise={Math.abs(party.balancePaise)} />
          </b>
        </div>
        <div className="pc-actions">
          <button type="button" className="btn btn-small" onClick={() => ui.showReceipt(statement())} title="The whole record as a receipt on the screen">
            Show receipt
          </button>
          {CAN.pdfShare && (
            <button type="button" className="btn btn-small" onClick={() => receipts.share(statement())} title="Saves the statement as a PDF and opens its folder, to send on WhatsApp">
              Share statement <Kbd>Alt+W</Kbd>
            </button>
          )}
          {CAN.reminders && party.balancePaise > 0 && (
            <button type="button" className="btn btn-small" onClick={() => remind([partyId])} title="Statement PDF and the reminder message (copied) for WhatsApp">
              Reminder <Kbd>Alt+M</Kbd>
            </button>
          )}
          <button type="button" className="btn btn-small" onClick={() => ui.go({ name: 'party', id: partyId })}>
            Full record <Kbd>Enter</Kbd>
          </button>
          <button type="button" className="btn btn-small" onClick={() => ui.go({ name: 'partyForm', id: partyId })}>
            Edit <Kbd>F2</Kbd>
          </button>
          {isOwner && (
            <button type="button" className="btn btn-small" onClick={() => ui.go({ name: 'payment', kind: 'out', partyId })}>
              Money paid <Kbd>Alt+O</Kbd>
            </button>
          )}
          <button type="button" className="btn btn-small btn-primary" onClick={() => ui.go({ name: 'payment', kind: 'in', partyId })}>
            Money received <Kbd>Alt+P</Kbd>
          </button>
        </div>
      </div>
      {st && <PartySums st={st} />}
      <div className="card pane-table">
        <div className="pane-sub">
          <ViewSwitch view={view} setView={setView} items={st?.items.length} />
          {view === 'entries' && (
          <>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Kind of entry">
            {TXN_FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <input className="search small-search" placeholder="Search number, item or note" value={text} onChange={(e) => setText(e.target.value)} />
          </>
          )}
        </div>
        <div className="table-wrap">
          {view === 'items' ? (
            <PartyItemsTable st={st} />
          ) : (
          <table className="list">
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th>Items</th>
                <th className="c-num">Amount</th>
                <th className="c-num">Received / paid</th>
                <th className="c-num">Unpaid</th>
              </tr>
            </thead>
            <tbody>
              {entries?.map((r) => (
                <tr key={r.id} className="r-click" {...rowClick(() => open(r))}>
                  <td className="when">
                    {formatDate(r.date)} <small>{formatTime(r.timeSeconds)}</small>
                  </td>
                  <td>
                    {r.kind === 'opening' ? 'Opening balance' : (TXN_LABELS[r.type] ?? r.type)} <small className="muted">{r.number ?? ''}</small>
                  </td>
                  <td className="items-cell">
                    <EntryItems items={r.items} />
                  </td>
                  <td className="c-num">{r.kind === 'payment_in' || r.kind === 'payment_out' ? '' : formatAmount(r.amountPaise)}</td>
                  <td className="c-num">{r.paidPaise ? formatAmount(r.paidPaise) : ''}</td>
                  <td className={`c-num ${r.balancePaise > 0 ? 'low' : ''}`}>{r.kind === 'sale' || r.kind === 'purchase' || r.kind === 'opening' ? formatAmount(r.balancePaise) : ''}</td>
                </tr>
              ))}
              {entries && entries.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty">
                    No entries.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          )}
        </div>
      </div>
    </section>
  );
}

/** The Records list is the owner's; a salesman gets a party's entries from its statement (no unpaid amount per bill). */
function salesmanEntries(st: PartyStatement, kinds: RecordKind[], search: string): RecordRow[] {
  const q = search.trim().toLowerCase();
  return st.rows
    .map((r): RecordRow => ({
      id: r.id, source: 'txn', kind: r.txnType === 'party_opening_balance' ? 'opening' : (r.txnType as RecordKind), type: r.txnType, date: r.date,
      timeSeconds: r.timeSeconds, number: r.refNumber, party: st.party.name, amountPaise: r.totalPaise, paidPaise: r.paidPaise, balancePaise: 0,
      paymentType: r.paymentType, status: null, note: r.description, deleted: false, partyId: st.party.id, itemId: null, items: r.items,
    }))
    .filter((r) => kinds.includes(r.kind) && (!q || [r.number, r.note, ...r.items.map((i) => i.name)].some((t) => t?.toLowerCase().includes(q))))
    .reverse();
}

/** Entries one by one, or everything bought added up per item. */
function ViewSwitch({ view, setView, items }: { view: 'entries' | 'items'; setView: (v: 'entries' | 'items') => void; items?: number }) {
  return (
    <span className="mode-switch" role="radiogroup" aria-label="Show">
      <button type="button" role="radio" aria-checked={view === 'entries'} className={view === 'entries' ? 'on' : ''} onClick={() => setView('entries')}>
        Entries
      </button>
      <button type="button" role="radio" aria-checked={view === 'items'} className={view === 'items' ? 'on' : ''} onClick={() => setView('items')}>
        Items bought{items ? ` (${items})` : ''}
      </button>
    </span>
  );
}

// ---------------------------------------------------- party + full record

export function PartyScreen({ id }: { id: string }) {
  const ui = useUi();
  const [range, setRange] = useDateRange('partyRecord', 'all');
  // "All dates": from the first day there can be an entry to today
  const from = range.from ?? '2000-01-01';
  const to = range.to ?? isoDate();
  const [st, setSt] = useState<PartyStatement | null>(null);
  const [party, setParty] = useState<PartyDetail | null>(null);
  const [view, setView] = useState<'entries' | 'items'>('entries');

  useEffect(() => {
    api.party(id).then(setParty);
  }, [id]);
  useEffect(() => {
    if (from <= to) api.partyStatement(id, from, to).then(setSt);
  }, [id, from, to]);

  const showEntry = useShowEntry();
  const nav = useRowNav(st?.rows ?? [], (r) => openEntry(r.txnType, r.id));
  const openEntry = (type: string, entryId: string) => {
    if (type === 'party_opening_balance') return ui.go({ name: 'partyForm', id });
    showEntry(type, entryId);
  };

  const remove = async () => {
    if (!party || party.deleted) return;
    const ok = await ui.confirm(`Delete party ${party.name}?`, {
      danger: true,
      yes: 'Delete',
      body: (
        <>
          <p>The party is hidden from lists and searches. Old bills keep showing the name.</p>
          {party.balancePaise !== 0 && (
            <p className="warn-text">
              This party still has a balance of Rs {formatAmount(Math.abs(party.balancePaise))} {party.balancePaise > 0 ? 'to collect' : 'to pay'}.
            </p>
          )}
        </>
      ),
    });
    if (!ok) return;
    if ((await ui.run(api.deleteParty(id).then(() => true))) === true) {
      ui.toast('Party deleted');
      ui.back();
    }
  };
  const restore = async () => {
    if (party?.deleted && (await ui.run(api.restoreParty(id).then(() => true))) === true) {
      ui.toast('Party restored');
      setParty(await api.party(id));
    }
  };

  const receipts = useReceipts();
  const statementReq = () => ({ kind: 'statement', partyId: id, from, to }) as const;
  const allDates = () => setRange(presetRange('all'));

  useKeys({
    'ctrl+p': () => receipts.print(statementReq()),
    'alt+f': () => receipts.pdf(statementReq()),
    'alt+w': () => receipts.share(statementReq()),
    f2: () => ui.go({ name: 'partyForm', id }),
    'alt+p': () => ui.go({ name: 'payment', kind: 'in', partyId: id }),
    'alt+o': () => ui.go({ name: 'payment', kind: 'out', partyId: id }),
    [FORM_KEYS.delete]: () => remove(),
    'ctrl+a': () => allDates(),
  });

  if (!party || !st) return <div className="loading">Loading…</div>;
  return (
    <div className="screen list-screen">
      <PageHeader
        title={party.name}
        personal
        sub={
          <>
            {party.phone && <span>{party.phone} · </span>}
            {TYPE_LABEL[party.partyType]} · <Balance paise={party.balancePaise} />
            {party.deleted && <span className="tag tag-deleted">Deleted</span>}
          </>
        }
      >
        {party.deleted ? (
          <button type="button" className="btn btn-primary" onClick={restore}>
            Restore
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-danger-outline" onClick={remove}>
              Delete <Kbd>Alt+Del</Kbd>
            </button>
            <button type="button" className="btn" onClick={() => ui.go({ name: 'partyForm', id })}>
              Edit <Kbd>F2</Kbd>
            </button>
            <button type="button" className="btn" onClick={() => ui.go({ name: 'payment', kind: 'out', partyId: id })}>
              Money paid <Kbd>Alt+O</Kbd>
            </button>
            <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'payment', kind: 'in', partyId: id })}>
              Money received <Kbd>Alt+P</Kbd>
            </button>
          </>
        )}
      </PageHeader>
      <div className="filters">
        <DateRange value={range} onChange={setRange} />
        {range.preset !== 'all' && (
          <button type="button" className="btn btn-small" onClick={allDates}>
            All dates <Kbd>Ctrl+A</Kbd>
          </button>
        )}
        <ViewSwitch view={view} setView={setView} items={st.items.length} />
        <span className="statement-actions">
          <button type="button" className="btn btn-small btn-primary" onClick={() => ui.showReceipt(statementReq())} title="The whole record as a receipt on the screen">
            Show receipt
          </button>
          <DownloadButton request={() => ({ kind: 'statement', partyId: id, from: range.from, to: range.to })} />
          {CAN.print && (
            <button type="button" className="btn btn-small" onClick={() => receipts.print(statementReq())}>
              Print <Kbd>Ctrl+P</Kbd>
            </button>
          )}
          {CAN.pdfShare && (
            <>
              <button type="button" className="btn btn-small" onClick={() => receipts.pdf(statementReq())}>
                PDF <Kbd>Alt+F</Kbd>
              </button>
              <button type="button" className="btn btn-small" onClick={() => receipts.share(statementReq())}>
                Share <Kbd>Alt+W</Kbd>
              </button>
            </>
          )}
        </span>
      </div>
      <PartySums st={st} />
      <div className="card table-card record-table">
        <div className="table-wrap">
          {view === 'items' ? (
            <PartyItemsTable st={st} />
          ) : (
          <table className="list" tabIndex={0} onKeyDown={nav.onKeyDown} aria-label="Statement">
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th>No.</th>
                <th>Items</th>
                <th className="c-num">Amount</th>
                <th className="c-num">Received / paid</th>
                <th className="c-num">Balance</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {st.openingPaise !== 0 && (
                <tr className="opening-row">
                  <td>{formatDate(from)}</td>
                  <td colSpan={5}>Balance before this date</td>
                  <td className="c-num">
                    <Balance paise={st.openingPaise} />
                  </td>
                  <td />
                </tr>
              )}
              {st.rows.map((r, i) => (
                <tr key={r.id} className={i === nav.sel ? 'sel' : ''} {...rowClick(() => openEntry(r.txnType, r.id), () => nav.setSel(i))}>
                  <td className="when">
                    {formatDate(r.date)} <small>{formatTime(r.timeSeconds)}</small>
                  </td>
                  <td>{TXN_LABELS[r.txnType] ?? r.txnType}</td>
                  <td>{r.refNumber ?? ''}</td>
                  <td className="items-cell">
                    <EntryItems items={r.items} max={8} />
                  </td>
                  <td className="c-num">{r.txnType === 'payment_in' || r.txnType === 'payment_out' ? '' : formatAmount(r.totalPaise)}</td>
                  <td className="c-num">
                    {r.paidPaise ? formatAmount(r.paidPaise) : ''} {r.paidPaise > 0 && <small className="muted">{r.paymentType ?? ''}</small>}
                  </td>
                  <td className="c-num">
                    <Balance paise={r.runningPaise} />
                  </td>
                  <td className="note-cell">{r.description ?? ''}</td>
                </tr>
              ))}
              {st.rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="empty">
                    No entries.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          )}
        </div>
      </div>
      <ShortcutBar
        items={[
          { keys: '↑ ↓ Enter', label: 'receipt' },
          { keys: 'Alt+D', label: 'dates' },
          { keys: 'Ctrl+A', label: 'all dates' },
          { keys: 'Ctrl+P', label: 'print statement' },
          { keys: 'Alt+F', label: 'PDF' },
          { keys: 'F2', label: 'edit party' },
          { keys: 'Alt+P', label: 'money received' },
          { keys: 'Alt+O', label: 'money paid' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}

// ---------------------------------------------------------------- form

interface RateRow {
  key: string;
  itemId: string;
  itemName: string;
  salePricePaise: number;
}

export function PartyForm({ id }: { id?: string }) {
  const ui = useUi();
  const [version, setVersion] = useState<number | undefined>();
  const [partyId] = useState(() => id ?? newId());
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [partyType, setPartyType] = useState<PartyType>('customer');
  const [termId, setTermId] = useState<string>('');
  const [opening, setOpening] = useState(0);
  const [openingDate, setOpeningDate] = useState(isoDate);
  /** null = no credit limit */
  const [limit, setLimit] = useState<number | null>(null);
  const [rates, setRates] = useState<RateRow[]>([]);
  const [rateText, setRateText] = useState('');
  const [loading, setLoading] = useState(!!id);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const nameRef = useRef<HTMLInputElement>(null);
  const saving = useRef(false);

  useEffect(() => {
    ui.setLeaveGuard(() => dirtyRef.current);
    return () => ui.setLeaveGuard(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!id) {
      nameRef.current?.focus();
      return;
    }
    api.party(id).then((p) => {
      if (p) {
        setVersion(p.version);
        setName(p.name);
        setPhone(p.phone ?? '');
        setAddress(p.address ?? '');
        setPartyType(p.partyType);
        setTermId(p.paymentTermId ?? '');
        setOpening(p.openingBalancePaise);
        setOpeningDate(p.openingBalanceDate ?? isoDate());
        setLimit(p.creditLimitPaise);
        setRates(p.rates.map((r) => ({ key: newId(), ...r })));
      }
      setLoading(false);
      requestAnimationFrame(() => nameRef.current?.focus());
    });
  }, [id]);

  const touch = <T,>(set: (v: T) => void) => (v: T) => {
    setDirty(true);
    set(v);
  };

  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    const r = await ui.run(
      api.saveParty({
        id: partyId,
        version,
        name,
        phone,
        address,
        partyType,
        paymentTermId: termId || null,
        openingBalancePaise: opening,
        openingBalanceDate: openingDate,
        rates: rates.map((r) => ({ itemId: r.itemId, salePricePaise: r.salePricePaise })),
        creditLimitPaise: limit,
      }),
    );
    saving.current = false;
    if (!r) return;
    ui.toast(`Party ${name} saved`);
    setDirty(false);
    dirtyRef.current = false;
    if (id) ui.back();
    else ui.replace({ name: 'party', id: r.id });
  };

  useKeys({ 'ctrl+s': () => save() });

  if (loading) return <div className="loading">Loading…</div>;
  return (
    <div className="screen form-screen">
      <PageHeader title={id ? `Edit party` : 'New party'} />
      <div className="form-grid">
        <section className="card">
          <label className="field">
            <span>Name *</span>
            <input ref={nameRef} value={name} onChange={(e) => touch(setName)(e.target.value)} />
          </label>
          <label className="field">
            <span>Phone</span>
            <input value={phone} onChange={(e) => touch(setPhone)(e.target.value)} />
          </label>
          <label className="field">
            <span>Address</span>
            <textarea rows={2} value={address} onChange={(e) => touch(setAddress)(e.target.value)} />
          </label>
          <div className="row">
            <label className="field">
              <span>Type</span>
              <select value={partyType} onChange={(e) => touch(setPartyType)(e.target.value as PartyType)}>
                <option value="customer">Customer</option>
                <option value="supplier">Supplier</option>
                <option value="both">Both</option>
              </select>
            </label>
            <label className="field">
              <span>Payment term (due date of new bills)</span>
              <select value={termId} onChange={(e) => touch(setTermId)(e.target.value)}>
                <option value="">Same day</option>
                {ui.lookups!.paymentTerms.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.days} days)
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>Opening balance (minus if the shop owes)</span>
              <MoneyField value={opening} allowNegative blankZero onValue={touch(setOpening)} />
            </label>
            <label className="field">
              <span>As of date</span>
              <DateField value={openingDate} onValue={touch(setOpeningDate)} />
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>Credit limit (optional)</span>
              <MoneyField value={limit ?? 0} blankZero onValue={(v) => touch(setLimit)(v > 0 ? v : null)} aria-label="Credit limit" />
            </label>
            <p className="muted small grow">The sale screen warns when a bill takes this party above the limit. It never stops the sale. Empty = no limit.</p>
          </div>
        </section>
        <section className="card">
          <h2>Special item rates</h2>
          <p className="muted small">These prices are used on this party's sale bills instead of the item's sale price.</p>
          <SearchSelect<ItemOption>
            value={rateText}
            onChange={setRateText}
            search={(t) => api.searchItems(t)}
            optionKey={(i) => i.id}
            placeholder="Add an item…"
            renderOption={(i) => (
              <div className="opt">
                <b>{i.name}</b> <Money paise={i.salePricePaise} />
              </div>
            )}
            onPick={(i) => {
              setRateText('');
              if (rates.some((r) => r.itemId === i.id)) return;
              setDirty(true);
              setRates((rs) => [...rs, { key: newId(), itemId: i.id, itemName: i.name, salePricePaise: i.salePricePaise }]);
            }}
          />
          <table className="list rates">
            <thead>
              <tr>
                <th>Item</th>
                <th className="c-num">Special price</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rates.map((r) => (
                <tr key={r.key}>
                  <td>{r.itemName}</td>
                  <td className="c-num">
                    <MoneyField
                      value={r.salePricePaise}
                      onValue={(v) => {
                        setDirty(true);
                        setRates((rs) => rs.map((x) => (x.key === r.key ? { ...x, salePricePaise: v } : x)));
                      }}
                      aria-label={`Special price for ${r.itemName}`}
                    />
                  </td>
                  <td className="c-x">
                    <button
                      type="button"
                      className="icon-btn"
                      title="Remove"
                      onClick={() => {
                        setDirty(true);
                        setRates((rs) => rs.filter((x) => x.key !== r.key));
                      }}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
              {rates.length === 0 && (
                <tr>
                  <td colSpan={3} className="empty">
                    No special rates.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>
      <FormActions>
        <button type="button" className="btn btn-primary" onClick={save}>
          Save <Kbd>Ctrl+S</Kbd>
        </button>
      </FormActions>
      <ShortcutBar items={[{ keys: 'Tab', label: 'next field' }, { keys: 'Ctrl+S', label: 'save' }, { keys: 'Esc', label: 'back' }]} />
    </div>
  );
}

/** Makes the reminder PDFs and copies the message(s); says what happened. */
function useReminders() {
  const ui = useUi();
  return async (ids: string[]): Promise<boolean> => {
    const r = await window.shop.makeReminders(ids);
    if (!r.ok) {
      ui.toast(r.error, 'error');
      return false;
    }
    ui.toast(
      r.count === 1
        ? 'Reminder ready: the message is copied (paste it in WhatsApp) and the statement PDF folder is open.'
        : `${r.count} reminders ready: the messages are copied and the PDFs are in the folder that opened.`,
    );
    return true;
  };
}

/** Pick the parties to remind (those who owe, most owed first). */
function RemindersDialog({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<PartyRow[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const remind = useReminders();
  useEffect(() => {
    api.listParties('', 'balance').then((r) => setRows(r.filter((p) => p.balancePaise > 0)));
  }, []);
  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const make = async () => {
    if (picked.size === 0 || busy) return;
    setBusy(true);
    const ok = await remind([...picked]);
    setBusy(false);
    if (ok) onClose();
  };
  const total = rows.filter((r) => picked.has(r.id)).reduce((a, r) => a + r.balancePaise, 0);
  return (
    <Modal title="WhatsApp reminders" onClose={onClose} wide>
      <div className="modal-body">
        <p className="muted small">
          For each party picked: its statement as a PDF and the reminder message (Settings &gt; General). The messages are copied; paste them in
          WhatsApp and attach the PDFs from the folder that opens.
        </p>
        <div className="row">
          <button type="button" className="btn btn-small" autoFocus onClick={() => setPicked(new Set(rows.slice(0, 20).map((r) => r.id)))}>
            Pick the 20 who owe most
          </button>
          <button type="button" className="btn btn-small" onClick={() => setPicked(new Set())}>
            Pick none
          </button>
          <span className="muted small grow">
            {picked.size} picked · <Money paise={total} />
          </span>
        </div>
        <div className="table-wrap reminder-list">
          <table className="list">
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} onClick={() => toggle(p.id)} className={picked.has(p.id) ? 'sel' : ''}>
                  <td className="c-x">
                    <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} onClick={(e) => e.stopPropagation()} aria-label={`Remind ${p.name}`} />
                  </td>
                  <td>{p.name}</td>
                  <td>{p.phone ?? ''}</td>
                  <td className="c-num collect">{formatAmount(p.balancePaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel <Kbd>Esc</Kbd>
        </button>
        <button type="button" className="btn btn-primary" disabled={picked.size === 0 || busy} onClick={make}>
          {busy ? 'Making…' : `Make ${picked.size} reminder${picked.size === 1 ? '' : 's'}`}
        </button>
      </div>
    </Modal>
  );
}
