import { useEffect, useMemo, useRef, useState } from 'react';
import type { ExportTable } from '../../../db/exports';
import type { ItemOption, PartyOption } from '../../../shared/api-types';
import { formatDate, isoDate } from '../../../shared/format';
import { cellText, numeric } from '../../../shared/receipt/report-render';
import { REPORTS, REPORT_GROUPS, reportDef, searchReports, type BalanceFilter, type ReportDef, type ReportId, type ReportParams } from '../../../shared/report-catalog';
import { api } from '../api';
import { ShortcutBar } from '../components/common';
import { DateRange, useDateRange } from '../components/DateRange';
import { presetRange, type Preset } from '../../../shared/date-presets';
import { DownloadButton } from '../components/Download';
import { DateField } from '../components/fields';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { rowClick, useShowEntry } from '../components/entries';
import { PrivacyButton } from '../privacy';
import { useUi, type Route } from '../ui';
import { billRoute } from '../bill-routes';
import { isBillKind } from '../../../shared/bill-kinds';
import { Kbd } from '../shortcut-labels';
import { CAN, keyHint } from '../platform';

const LAST_KEY = 'reports.last';
const SHOW = 1500;

/** Reports: the list on the left (grouped, with a search box), the chosen report on the right. */
export function ReportsScreen({ tab, dueFilter, itemId, preset }: { tab?: ReportId; dueFilter?: 'overdue' | 'today' | 'both'; itemId?: string; preset?: Preset } = {}) {
  const ui = useUi();
  const [search, setSearch] = useState('');
  const [id, setId] = useState<ReportId>(() => {
    // the report asked for (e.g. from Home), else the last one used on this computer
    const saved = localStorage.getItem(LAST_KEY);
    return tab ?? (REPORTS.some((r) => r.id === saved && !r.opens) ? (saved as ReportId) : 'sale');
  });
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const found = useMemo(() => searchReports(search), [search]);

  const pick = (r: ReportDef) => {
    if (r.opens === 'records') {
      ui.go({ name: 'records' });
      return;
    }
    setId(r.id);
    localStorage.setItem(LAST_KEY, r.id);
  };
  const move = (step: 1 | -1) => {
    const list = found.filter((r) => !r.opens);
    if (list.length === 0) return;
    const i = list.findIndex((r) => r.id === id);
    pick(list[Math.max(0, Math.min(list.length - 1, (i < 0 ? -1 : i) + step))]);
  };

  useKeys({ 'ctrl+f': () => searchRef.current?.focus() });

  return (
    <div className="screen list-screen">
      <div className="panes reports-panes">
        <section className="card pane-left">
          <input
            ref={searchRef}
            className="search"
            placeholder="Find a report"
            value={search}
            autoFocus
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(e.key === 'ArrowDown' ? 1 : -1);
              } else if (e.key === 'Enter' && found[0]) {
                e.preventDefault();
                pick(found.find((r) => r.id === id) ?? found[0]);
                listRef.current?.focus();
              }
            }}
          />
          <ul
            className="report-list"
            ref={listRef}
            tabIndex={0}
            aria-label="Reports"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(e.key === 'ArrowDown' ? 1 : -1);
              }
            }}
          >
            {REPORT_GROUPS.map((g) => {
              const items = found.filter((r) => r.group === g);
              if (items.length === 0) return null;
              return (
                <li key={g}>
                  <div className="report-group">{g}</div>
                  <ul>
                    {items.map((r) => (
                      <li key={r.id} className={r.id === id ? 'active' : ''} onClick={() => pick(r)}>
                        {r.title}
                        {r.opens && <small className="muted"> (opens Records)</small>}
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
            {found.length === 0 && <li className="muted empty">No report found.</li>}
          </ul>
        </section>
        <ReportView key={id} id={id} dueFilter={id === tab ? dueFilter : undefined} itemId={id === tab ? itemId : undefined} preset={id === tab ? preset : undefined} />
      </div>
      <ShortcutBar
        items={[
          { keys: 'Ctrl+F', label: 'find a report' },
          { keys: '↑ ↓', label: 'next report' },
          { keys: 'Alt+D', label: 'dates' },
          { keys: 'Ctrl+Shift+D', label: 'download' },
          { keys: 'Ctrl+Shift+P', label: 'print' },
          { keys: 'double-click', label: 'open the entry' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}

/** One report: its inputs, Download / Print, and the table. */
function ReportView({ id, dueFilter: initialDue, itemId, preset }: { id: ReportId; dueFilter?: 'overdue' | 'today' | 'both'; itemId?: string; preset?: Preset }) {
  const ui = useUi();
  const def = reportDef(id);
  const [savedRange, setRange] = useDateRange('reports', 'this_month');
  // opened for one item from its card: This month (changeable); the range is not saved until changed
  const [startRange, setStartRange] = useState(() => (preset ? presetRange(preset) : null));
  const range = startRange ?? savedRange;
  const changeRange = (v: typeof savedRange) => {
    setStartRange(null);
    setRange(v);
  };
  const [date, setDate] = useState(isoDate);
  const [party, setParty] = useState<PartyOption | null>(null);
  const [partyText, setPartyText] = useState('');
  const [item, setItem] = useState<ItemOption | null>(null);
  const [itemText, setItemText] = useState('');
  const [balanceFilter, setBalanceFilter] = useState<BalanceFilter>('all');
  const [accountId, setAccountId] = useState('');
  const [chequeFilter, setChequeFilter] = useState<'all' | 'open' | 'deposited' | 'cleared'>('all');
  const [dueFilter, setDueFilter] = useState<'overdue' | 'today' | 'both'>(initialDue ?? 'overdue');
  const [bestSort, setBestSort] = useState<'amount' | 'quantity'>('amount');
  const [itemSearch, setItemSearch] = useState('');
  const [profitSort, setProfitSort] = useState<'profit' | 'qty' | 'pct'>('profit');
  // the item asked for (Item profit details from a row or an item card)
  useEffect(() => {
    if (!itemId) return;
    void api.item(itemId).then((i) => {
      if (!i) return;
      setItem(i as unknown as ItemOption);
      setItemText(i.name);
    });
  }, [itemId]);
  const [days, setDays] = useState(60);
  const [accounts, setAccounts] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (def.inputs.includes('account')) api.accounts().then((a) => {
      setAccounts(a);
      setAccountId((cur) => cur || a.find((x) => x.kind === 'bank')?.id || a[0]?.id || '');
    });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [t, setT] = useState<ExportTable | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const needs = (x: string) => def.inputs.includes(x as never);
  const params: ReportParams = {
    from: needs('range') ? range.from : null,
    to: needs('range') ? range.to : null,
    date: needs('date') || needs('asOf') ? date : null,
    partyId: party?.id ?? null,
    itemId: item?.id ?? null,
    balanceFilter,
    accountId: accountId || null,
    chequeFilter,
    dueFilter,
    bestSort,
    days,
    search: itemSearch,
    profitSort,
  };
  const waitingFor =
    needs('party') && !party ? 'Pick a party above.' : needs('item') && !item ? 'Pick an item above.' : needs('account') && !accountId ? 'Pick an account above.' : null;

  useEffect(() => {
    if (waitingFor) {
      setT(null);
      return;
    }
    let live = true;
    setProblem(null);
    api.report(id, params).then(
      (x) => live && setT(x),
      (err: Error) => live && setProblem(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')),
    );
    return () => {
      live = false;
    };
  }, [id, range.from, range.to, date, party?.id, item?.id, balanceFilter, accountId, chequeFilter, dueFilter, bestSort, days, itemSearch, profitSort, waitingFor]); // eslint-disable-line react-hooks/exhaustive-deps

  const request = () => ({ kind: 'report', id, params });
  const print = async () => {
    if (waitingFor || !CAN.print) return;
    const r = await window.shop.download.print(request());
    if (r.error) ui.toast(r.error, 'error');
  };
  useKeys({ 'ctrl+shift+p': () => print(), 'ctrl+p': () => print() });

  const showEntry = useShowEntry();
  const open = (target: unknown) => {
    if (typeof target !== 'string') return;
    const [kind, entryId] = target.split(':');
    if (showEntry(kind, entryId)) return;
    const routes: Record<string, Route> = {
      sale: { name: 'sale', id: entryId },
      purchase: { name: 'purchase', id: entryId },
      expense: { name: 'expense', id: entryId },
      party: { name: 'parties', id: entryId },
      item: { name: 'items', id: entryId },
      // a row of Item wise profit: that item, sale by sale, for the same dates
      itemProfit: { name: 'reports', tab: 'itemProfitDetails', itemId: entryId },
    };
    if (routes[kind]) ui.go(routes[kind]);
    else if (isBillKind(kind)) ui.go(billRoute(kind, entryId));
  };

  const rows = t ? (showAll ? t.rows : t.rows.slice(0, SHOW)) : [];
  return (
    <section className="pane-right">
      <div className="card report-head">
        <div className="report-title">
          <h1>{t?.title ?? def.title}</h1>
          <small className="muted">{t?.rangeText}</small>
        </div>
        <div className="report-inputs">
          <PrivacyButton />
          {needs('range') && <DateRange value={range} onChange={changeRange} />}
          {needs('asOf') && (
            <label className="field inline">
              <span>As of</span>
              <DateField value={date} onValue={setDate} />
            </label>
          )}
          {needs('date') && (
            <label className="field inline">
              <span>Day</span>
              <DateField value={date} onValue={setDate} />
            </label>
          )}
          {needs('party') && (
            <label className="field inline party-filter">
              <span>Party</span>
              <SearchSelect<PartyOption>
                value={partyText}
                onChange={(x) => {
                  setPartyText(x);
                  if (!x.trim()) setParty(null);
                }}
                search={(x) => api.searchParties(x)}
                onPick={(p) => {
                  setParty(p);
                  setPartyText(p.name);
                }}
                optionKey={(p) => p.id}
                renderOption={(p) => <b>{p.name}</b>}
                placeholder="Type a party name"
              />
            </label>
          )}
          {needs('item') && (
            <label className="field inline party-filter">
              <span>Item</span>
              <SearchSelect<ItemOption>
                value={itemText}
                onChange={(x) => {
                  setItemText(x);
                  if (!x.trim()) setItem(null);
                }}
                search={(x) => api.searchItems(x)}
                onPick={(i) => {
                  setItem(i);
                  setItemText(i.name);
                }}
                optionKey={(i) => i.id}
                renderOption={(i) => <b>{i.name}</b>}
                placeholder="Type an item name"
              />
            </label>
          )}
          {needs('account') && (
            <label className="field inline">
              <span>Account</span>
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {needs('bestSort') && (
            <label className="field inline">
              <span>Rank</span>
              <select value={bestSort} onChange={(e) => setBestSort(e.target.value as typeof bestSort)}>
                <option value="amount">By amount</option>
                <option value="quantity">By quantity</option>
              </select>
            </label>
          )}
          {needs('itemSearch') && (
            <label className="field inline">
              <span>Item</span>
              <input className="search" value={itemSearch} placeholder="Find an item" onChange={(e) => setItemSearch(e.target.value)} />
            </label>
          )}
          {needs('profitSort') && (
            <label className="field inline">
              <span>Sort</span>
              <select value={profitSort} onChange={(e) => setProfitSort(e.target.value as typeof profitSort)}>
                <option value="profit">By profit</option>
                <option value="qty">By quantity sold</option>
                <option value="pct">By profit %</option>
              </select>
            </label>
          )}
          {needs('days') && (
            <label className="field inline">
              <span>No sale in (days)</span>
              <input type="number" min={1} max={3650} value={days} onChange={(e) => setDays(Math.max(1, Number(e.target.value) || 60))} style={{ width: 90 }} />
            </label>
          )}
          {needs('dueFilter') && (
            <label className="field inline">
              <span>Show</span>
              <select value={dueFilter} onChange={(e) => setDueFilter(e.target.value as typeof dueFilter)}>
                <option value="overdue">Overdue</option>
                <option value="today">Due today</option>
                <option value="both">Both</option>
              </select>
            </label>
          )}
          {needs('chequeFilter') && (
            <label className="field inline">
              <span>Show</span>
              <select value={chequeFilter} onChange={(e) => setChequeFilter(e.target.value as typeof chequeFilter)}>
                <option value="all">All cheques</option>
                <option value="open">Open</option>
                <option value="deposited">Deposited</option>
                <option value="cleared">Cleared</option>
              </select>
            </label>
          )}
          {needs('balanceFilter') && (
            <label className="field inline">
              <span>Show</span>
              <select value={balanceFilter} onChange={(e) => setBalanceFilter(e.target.value as BalanceFilter)}>
                <option value="all">All parties</option>
                <option value="collect">To collect</option>
                <option value="pay">To pay</option>
              </select>
            </label>
          )}
          <span className="report-actions">
            {!waitingFor && <DownloadButton request={request} />}
            {CAN.print && (
              <button type="button" className="btn" disabled={!!waitingFor} onClick={print} title="Print on A4 (pick the printer)">
                Print <Kbd>Ctrl+P</Kbd>
              </button>
            )}
          </span>
        </div>
      </div>
      <div className="card pane-table">
        {waitingFor && <p className="muted empty">{waitingFor}</p>}
        {problem && <p className="warn-text">{problem}</p>}
        {t && !waitingFor && (
          <>
            <ReportTable t={t} rows={rows} onOpen={open} />
            {t.rows.length > rows.length && (
              <button type="button" className="btn btn-link" onClick={() => setShowAll(true)}>
                Showing {rows.length} of {t.rows.length} rows: show all (the download always has all)
              </button>
            )}
            {(t.notes.length > 0 || t.filters.length > 0) && (
              <div className="report-notes muted small">
                {[...t.filters, ...t.notes].map((n) => (
                  <span key={n}>{n}</span>
                ))}
                {needs('asOf') && <span>As of {formatDate(date)}</span>}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** A report table as on screen: typed cells, section / total rows, totals; double-click opens. */
export function ReportTable({ t, rows, onOpen }: { t: ExportTable; rows?: ExportTable['rows']; onOpen?: (target: unknown) => void }) {
  const shown = rows ?? t.rows;
  const open = onOpen ?? (() => undefined);
  return (
    <div className="table-wrap">
      <table className={`list report-table${t.columns.length > 10 ? ' wide' : ''}${t.columns[0]?.type === 'text' ? ' name-first' : ''}`}>
        <thead>
          <tr>
            {t.columns.map((c) => (
              <th key={c.key} className={numeric(c) ? 'c-num' : ''}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr
              key={i}
              className={`${typeof r._style === 'string' ? `r-${r._style}` : ''} ${r._open ? 'r-open' : ''}`}
              {...rowClick(() => open(r._open))}
            >
              {t.columns.map((c) => (
                <td key={c.key} className={`${numeric(c) ? 'c-num' : ''} ${c.type === 'money' && typeof r[c.key] === 'number' && (r[c.key] as number) < 0 ? 'neg' : ''}`}>
                  {cellText(c, r[c.key] ?? null)}
                </td>
              ))}
            </tr>
          ))}
          {t.rows.length === 0 && (
            <tr>
              <td colSpan={t.columns.length} className="empty">
                Nothing in this period.
              </td>
            </tr>
          )}
        </tbody>
        {t.totals && (
          <tfoot>
            <tr>
              {t.columns.map((c) => (
                <td key={c.key} className={numeric(c) ? 'c-num' : ''}>
                  {cellText(c, t.totals![c.key] ?? null)}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
