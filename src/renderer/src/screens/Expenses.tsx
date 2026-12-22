import { useEffect, useMemo, useRef, useState } from 'react';
import { presetRange, QUICK_PRESETS, rangeText } from '../../../shared/date-presets';
import { formatAmount, formatDate, formatTime } from '../../../shared/format';
import type { RecordFilter, RecordList, RecordRow } from '../../../db/queries/records';
import { api } from '../api';
import { Money, PageHeader, ShortcutBar, useRowNav } from '../components/common';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';
import { rowClick } from '../components/entries';
import { useKeys } from '../keys';
import { withKeys } from '../platform';
import { Kbd } from '../shortcut-labels';
import { useUi } from '../ui';

const PAGE = 1000;

/** All expenses, their total, and where the money went; for a day, a week, months or any dates. */
export function ExpensesScreen() {
  const ui = useUi();
  const [range, setRange] = useDateRange('expenses', 'last_1_month');
  const [category, setCategory] = useState('');
  const [cats, setCats] = useState<{ id: string; name: string }[]>([]);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [list, setList] = useState<RecordList | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  useEffect(() => {
    api.expenseCategories().then(setCats);
  }, []);

  const filter = (): RecordFilter => ({ kinds: ['expense'], from: range.from, to: range.to, expenseCategoryId: category || null, search });
  useEffect(() => {
    let live = true;
    api.records({ ...filter(), limit }).then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, [range, category, search, limit]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = list?.rows ?? [];
  const open = (r: RecordRow) => ui.go({ name: 'expense', id: r.id });
  const nav = useRowNav(rows, open);
  useKeys({
    'ctrl+n': () => ui.go({ name: 'expense' }),
    'ctrl+f': () => searchRef.current?.focus(),
    'ctrl+l': () => tableRef.current?.focus(),
  });

  // where the money went, biggest first (only when every row is here)
  const byName = useMemo(() => {
    if (!list || list.totals.count > list.rows.length) return [];
    const sums = new Map<string, number>();
    for (const r of list.rows) sums.set(r.party ?? '', (sums.get(r.party ?? '') ?? 0) + r.amountPaise);
    return [...sums].sort((a, b) => b[1] - a[1]);
  }, [list]);

  return (
    <div className="screen list-screen">
      <PageHeader title="Expenses" sub={list && `${list.totals.count.toLocaleString('en-US')} entries · ${rangeText(range)}`}>
        <DownloadButton
          request={() => ({
            kind: 'records',
            filter: filter(),
            filterText: ['Types: Expense', category ? `Expense: ${cats.find((c) => c.id === category)?.name ?? ''}` : '', search ? `Search: ${search}` : ''].filter(Boolean),
          })}
        />
        <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'expense' })}>
          Add expense <Kbd>Ctrl+N</Kbd>
        </button>
      </PageHeader>
      <div className="chips" role="group" aria-label="Dates">
        {QUICK_PRESETS.map((p) => (
          <button key={p.preset} type="button" className={`chip ${range.preset === p.preset ? 'on' : ''}`} aria-pressed={range.preset === p.preset} onClick={() => setRange(presetRange(p.preset))}>
            {p.label}
          </button>
        ))}
        <DateRange value={range} onChange={setRange} />
      </div>
      <div className="filters">
        <label className="field inline">
          <span>Expense</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All expenses</option>
            {cats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <input ref={searchRef} className="search" placeholder={withKeys('Search name or note', 'Ctrl+F')} value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="expense-sum card">
        <div>
          <small>Total expenses</small>
          <b>
            <Money paise={list?.totals.expensesPaise ?? 0} />
          </b>
        </div>
        <ul>
          {byName.slice(0, 6).map(([name, paise]) => (
            <li key={name}>
              <span dir="auto">{name || 'No name'}</span> <b>{formatAmount(paise)}</b>
            </li>
          ))}
          {byName.length > 6 && <li className="muted">{`+ ${byName.length - 6} more`}</li>}
        </ul>
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list" tabIndex={0} ref={tableRef} onKeyDown={nav.onKeyDown} aria-label="Expenses">
            <thead>
              <tr>
                <th>Date</th>
                <th>Expense</th>
                <th className="c-num">Amount</th>
                <th>Paid by</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((r, i) => (
                <tr key={r.id} className={i === nav.sel ? 'sel' : ''} {...rowClick(() => open(r), () => nav.setSel(i))}>
                  <td>
                    {formatDate(r.date)} <small className="muted">{formatTime(r.timeSeconds)}</small>
                  </td>
                  <td>
                    <b dir="auto">{r.party ?? ''}</b>
                  </td>
                  <td className="c-num">{formatAmount(r.amountPaise)}</td>
                  <td>{r.paymentType ?? ''}</td>
                  <td className="note-cell">{r.note ?? ''}</td>
                </tr>
              ))}
              {list && rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">
                    No expenses in these dates.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {list && list.totals.count > rows.length && (
          <div className="totals-bar">
            <button type="button" className="btn btn-link" onClick={() => setLimit((l) => l + PAGE)}>
              Showing {rows.length.toLocaleString('en-US')} of {list.totals.count.toLocaleString('en-US')}: show more
            </button>
          </div>
        )}
      </div>
      <ShortcutBar
        items={[
          { keys: 'Ctrl+N', label: 'new expense' },
          { keys: 'Alt+D', label: 'dates' },
          { keys: 'Ctrl+F', label: 'search' },
          { keys: '↑ ↓ Enter', label: 'open' },
          { keys: 'Esc', label: 'back' },
        ]}
      />
    </div>
  );
}
