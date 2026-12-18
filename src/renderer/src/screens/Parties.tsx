import { useEffect, useRef, useState } from 'react';
import type { ItemOption, PartyDetail, PartyRow, PartyStatement, PartyType } from '../../../shared/api-types';
import { TXN_LABELS } from '../../../shared/api-types';
import { formatAmount, formatDate, isoDate } from '../../../shared/format';
import { api, newId } from '../api';
import { Balance, Money, PageHeader, ShortcutBar, useRowNav } from '../components/common';
import { DateField, MoneyField } from '../components/fields';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { useUi } from '../ui';
import { FORM_KEYS } from '../../../shared/shortcuts';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';
import { presetRange } from '../../../shared/date-presets';
import { useReceipts } from '../printing';

const TYPE_LABEL: Record<PartyType, string> = { customer: 'Customer', supplier: 'Supplier', both: 'Both' };

// ---------------------------------------------------------------- list

export function PartiesScreen() {
  const ui = useUi();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'balance' | 'name'>('balance');
  const [rows, setRows] = useState<PartyRow[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  useEffect(() => {
    let live = true;
    api.listParties(search, sort).then((r) => live && setRows(r));
    return () => {
      live = false;
    };
  }, [search, sort]);

  const nav = useRowNav(rows, (p) => ui.go({ name: 'party', id: p.id }));
  useKeys({
    'ctrl+f': () => searchRef.current?.focus(),
    'ctrl+n': () => ui.go({ name: 'partyForm' }),
    f2: () => nav.selected && ui.go({ name: 'partyForm', id: nav.selected.id }),
    'ctrl+b': () => setSort((s) => (s === 'balance' ? 'name' : 'balance')),
  });

  const toCollect = rows.filter((r) => r.balancePaise > 0).reduce((a, r) => a + r.balancePaise, 0);
  const toPay = rows.filter((r) => r.balancePaise < 0).reduce((a, r) => a - r.balancePaise, 0);

  return (
    <div className="screen list-screen">
      <PageHeader title="Parties" sub={`${rows.length} parties`}>
        <DownloadButton request={() => ({ kind: 'parties', search, sort })} />
        <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'partyForm' })}>
          New party <kbd>Ctrl+N</kbd>
        </button>
      </PageHeader>
      <div className="filters">
        <input
          ref={searchRef}
          autoFocus
          className="search"
          placeholder="Search name or phone"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'Enter') {
              tableRef.current?.focus();
              nav.onKeyDown(e);
            }
          }}
        />
        <label className="check">
          Sort by
          <select value={sort} onChange={(e) => setSort(e.target.value as 'balance' | 'name')}>
            <option value="balance">Balance (most owed first)</option>
            <option value="name">Name</option>
          </select>
        </label>
        <span className="filter-sum">
          To collect <Money paise={toCollect} /> · To pay <Money paise={toPay} />
        </span>
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list" tabIndex={0} ref={tableRef} onKeyDown={nav.onKeyDown}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Phone</th>
                <th>Type</th>
                <th>Last bill</th>
                <th className="c-num">Balance</th>
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((p, i) => (
                <tr key={p.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)} onDoubleClick={() => ui.go({ name: 'party', id: p.id })}>
                  <td>{p.name}</td>
                  <td>{p.phone ?? ''}</td>
                  <td>{TYPE_LABEL[p.partyType]}</td>
                  <td>{formatDate(p.lastBillDate)}</td>
                  <td className="c-num">
                    <Balance paise={p.balancePaise} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <ShortcutBar
        items={[
          { keys: 'Ctrl+F', label: 'search' },
          { keys: '↑ ↓', label: 'select' },
          { keys: 'Enter', label: 'open statement' },
          { keys: 'F2', label: 'edit' },
          { keys: 'Ctrl+N', label: 'new party' },
          { keys: 'Ctrl+B', label: 'sort' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}

// ---------------------------------------------------- party + statement


export function PartyScreen({ id }: { id: string }) {
  const ui = useUi();
  const [range, setRange] = useDateRange('statement', 'this_month');
  // "All dates": from the first day there can be an entry to today
  const from = range.from ?? '2000-01-01';
  const to = range.to ?? isoDate();
  const [st, setSt] = useState<PartyStatement | null>(null);
  const [party, setParty] = useState<PartyDetail | null>(null);

  useEffect(() => {
    api.party(id).then(setParty);
  }, [id]);
  useEffect(() => {
    if (from <= to) api.partyStatement(id, from, to).then(setSt);
  }, [id, from, to]);

  const nav = useRowNav(st?.rows ?? [], (r) => openEntry(r.txnType, r.id));
  const openEntry = (type: string, entryId: string) => {
    if (type === 'sale') ui.go({ name: 'sale', id: entryId });
    else if (type === 'payment_in') ui.go({ name: 'payment', kind: 'in', id: entryId });
    else if (type === 'payment_out') ui.go({ name: 'payment', kind: 'out', id: entryId });
    else if (type === 'party_opening_balance') ui.go({ name: 'partyForm', id });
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
              Delete <kbd>Alt+Del</kbd>
            </button>
            <button type="button" className="btn" onClick={() => ui.go({ name: 'partyForm', id })}>
              Edit <kbd>F2</kbd>
            </button>
            <button type="button" className="btn" onClick={() => ui.go({ name: 'payment', kind: 'out', partyId: id })}>
              Payment out <kbd>Alt+O</kbd>
            </button>
            <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'payment', kind: 'in', partyId: id })}>
              Payment in <kbd>Alt+P</kbd>
            </button>
          </>
        )}
      </PageHeader>
      <div className="filters">
        <DateRange value={range} onChange={setRange} />
        <button type="button" className="btn btn-small" onClick={allDates}>
          All dates <kbd>Ctrl+A</kbd>
        </button>
        <span className="filter-sum">
          Opening <Balance paise={st.openingPaise} /> · Closing <Balance paise={st.closingPaise} />
        </span>
        <span className="statement-actions">
          <DownloadButton request={() => ({ kind: 'statement', partyId: id, from: range.from, to: range.to })} />
          <button type="button" className="btn btn-small" onClick={() => receipts.print(statementReq())}>
            Print statement <kbd>Ctrl+P</kbd>
          </button>
          <button type="button" className="btn btn-small" onClick={() => receipts.pdf(statementReq())}>
            PDF <kbd>Alt+F</kbd>
          </button>
          <button type="button" className="btn btn-small" onClick={() => receipts.share(statementReq())}>
            Share <kbd>Alt+W</kbd>
          </button>
        </span>
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list" tabIndex={0} onKeyDown={nav.onKeyDown} aria-label="Statement">
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th>No.</th>
                <th>Note</th>
                <th className="c-num">Amount</th>
                <th className="c-num">Owes more</th>
                <th className="c-num">Owes less</th>
                <th className="c-num">Balance</th>
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              <tr className="opening-row">
                <td>{formatDate(from)}</td>
                <td colSpan={6}>Opening balance on this date</td>
                <td className="c-num">
                  <Balance paise={st.openingPaise} />
                </td>
              </tr>
              {st.rows.map((r, i) => (
                <tr key={r.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)} onDoubleClick={() => openEntry(r.txnType, r.id)}>
                  <td>{formatDate(r.date)}</td>
                  <td>{TXN_LABELS[r.txnType] ?? r.txnType}</td>
                  <td>{r.refNumber ?? ''}</td>
                  <td className="note-cell">{r.description ?? ''}</td>
                  <td className="c-num">{formatAmount(r.totalPaise)}</td>
                  <td className="c-num">{r.effectPaise > 0 ? formatAmount(r.effectPaise) : ''}</td>
                  <td className="c-num">{r.effectPaise < 0 ? formatAmount(-r.effectPaise) : ''}</td>
                  <td className="c-num">
                    <Balance paise={r.runningPaise} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <ShortcutBar
        items={[
          { keys: '↑ ↓ Enter', label: 'open entry' },
          { keys: 'Alt+D', label: 'dates' },
          { keys: 'Ctrl+A', label: 'all dates' },
          { keys: 'Ctrl+P', label: 'print statement' },
          { keys: 'Alt+F', label: 'PDF' },
          { keys: 'F2', label: 'edit party' },
          { keys: 'Alt+P', label: 'payment in' },
          { keys: 'Alt+O', label: 'payment out' },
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
      <PageHeader title={id ? `Edit party` : 'New party'}>
        <button type="button" className="btn btn-primary" onClick={save}>
          Save <kbd>Ctrl+S</kbd>
        </button>
      </PageHeader>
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
      <ShortcutBar items={[{ keys: 'Tab', label: 'next field' }, { keys: 'Ctrl+S', label: 'save' }, { keys: 'Esc', label: 'back' }]} />
    </div>
  );
}
