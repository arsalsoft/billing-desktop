import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { HomeParties, HomeSummary } from '../../../shared/api-types';
import { previousRange, rangeText, type DateRangeValue } from '../../../shared/date-presets';
import { formatAmount, formatDate, formatQty } from '../../../shared/format';
import { MoneyField } from '../components/fields';
import type { DaySummary } from '../../../db/flows/day-closing';
import { api } from '../api';
import { Money, ShortcutBar } from '../components/common';
import { DateRange, useDateRange } from '../components/DateRange';
import { fillSeries, Spark } from '../components/Spark';
import { useKeys } from '../keys';
import { Modal, useUi, type Route } from '../ui';
import { useAuth } from '../auth';
import { Kbd } from '../shortcut-labels';
import { CAN } from '../platform';

const PRIVACY_KEY = 'home.privacy';

/** Gives another screen the same dates before opening it (its own remembered range). */
function shareRange(screen: string, v: DateRangeValue) {
  try {
    localStorage.setItem(`range:${screen}`, JSON.stringify(v));
  } catch {
    /* fine */
  }
}

export function HomeScreen() {
  const ui = useUi();
  const { isOwner } = useAuth();
  const [range, setRange] = useDateRange('home', 'this_month');
  const [h, setH] = useState<HomeSummary | null>(null);
  const [privacy, setPrivacy] = useState(() => localStorage.getItem(PRIVACY_KEY) === '1');
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    let live = true;
    const prev = previousRange(range);
    api.home(range.from, range.to, prev?.from ?? null, prev?.to ?? null).then((x) => live && setH(x));
    return () => {
      live = false;
    };
  }, [range]);

  const togglePrivacy = () =>
    setPrivacy((p) => {
      localStorage.setItem(PRIVACY_KEY, p ? '0' : '1');
      return !p;
    });

  const open = (r: Route, rangeFor?: string) => {
    if (rangeFor) shareRange(rangeFor, range);
    ui.go(r);
  };

  useKeys({ 'ctrl+h': togglePrivacy });

  const period = rangeText(range);
  const fill = (s: HomeSummary['sales']['series'], byMonth: boolean) => fillSeries(s, range.from, range.to, byMonth);
  const change = h?.sales.changePct;

  return (
    <div className={`screen home-screen ${privacy ? 'privacy-on' : ''}`}>
      <header className="home-head">
        <h1>Home</h1>
        <div className="today-strip" aria-label="Today">
          <span>Today {h && formatDate(h.today.date)}</span>
          <span>
            Sales <Money paise={h?.today.salesPaise ?? 0} />
          </span>
          <span>{h?.today.bills ?? 0} bills</span>
          <span>
            Received <Money paise={h?.today.receivedPaise ?? 0} />
          </span>
        </div>
        <div className="home-actions">
          <DateRange value={range} onChange={setRange} />
          <button type="button" className={`btn privacy-btn ${privacy ? 'on' : ''}`} onClick={togglePrivacy} aria-pressed={privacy} title="Hide amounts (customers at the counter)">
            <EyeIcon off={privacy} /> <span className="privacy-label">{privacy ? 'Hidden' : 'Privacy'}</span> <Kbd>Ctrl+H</Kbd>
          </button>
          <button type="button" className="btn" onClick={() => setClosing(true)} title="Count the cash drawer against what the day should have left">
            Close the day
          </button>
          <button type="button" className="btn btn-primary" onClick={() => ui.go({ name: 'sale' })}>
            New sale <Kbd>Alt+S</Kbd>
          </button>
        </div>
      </header>
      {closing && <CloseDayDialog onClose={() => setClosing(false)} />}

      <div className="home-cards">
        <Card className="hc-sales" title="Sales" note={period} onOpen={() => open({ name: 'bills', tab: 'sale' }, 'bills')}>
          <div className="hc-split">
            <div>
              <div className="hc-big">
                <Money paise={h?.sales.totalPaise ?? 0} />
              </div>
              <div className="muted">{h?.sales.count ?? 0} bills</div>
              <div className={`hc-change ${change == null ? '' : change >= 0 ? 'up' : 'down'}`}>
                {change == null ? 'No earlier period to compare' : `${change >= 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(1)}% vs the period before`}
              </div>
            </div>
            <Spark points={h ? fill(h.sales.series, h.sales.byMonth) : []} label="Sales by day" />
          </div>
        </Card>

{isOwner && (<>
        <Card title="Expenses" note={period} onOpen={() => open({ name: 'records', kinds: ['expense'] }, 'records')}>
          <div className="hc-big">
            <Money paise={h?.expenses.totalPaise ?? 0} />
          </div>
          <Spark points={h ? fill(h.expenses.series, h.expenses.byMonth) : []} label="Expenses by day" color="var(--amber)" />
        </Card>

        <Card title="Purchases" note={period} onOpen={() => open({ name: 'bills', tab: 'purchase' }, 'bills')}>
          {h && h.purchases.count === 0 ? (
            <p className="muted hc-empty">No purchases in this period</p>
          ) : (
            <>
              <div className="hc-big">
                <Money paise={h?.purchases.totalPaise ?? 0} />
              </div>
              <div className="muted">{h?.purchases.count ?? 0} bills</div>
            </>
          )}
        </Card>

</>)}
        <PartiesCard title="You'll receive" side="receive" data={h?.receive} onOpen={(r) => open(r)} due={h?.due} />
        <PartiesCard title="You'll pay" side="pay" data={h?.pay} onOpen={(r) => open(r)} />

        <Card title="Low stock" note="at or below minimum" onOpen={() => open({ name: 'items', low: true })}>
          <div className="hc-big">{h?.lowStock.count ?? 0} items</div>
          <ul className="hc-list">
            {h?.lowStock.top.map((i) => (
              <li key={i.id}>
                <span>{i.name}</span>
                <b className="low">
                  {formatQty(i.stockMilli)} {i.unitShort ?? ''}
                </b>
              </li>
            ))}
          </ul>
          {h && h.lowStock.count > h.lowStock.top.length && <span className="hc-more">{h.lowStock.count - h.lowStock.top.length} more</span>}
        </Card>

{isOwner && (
        <div className="hc-stack">
          <Card title="Stock value" note="at purchase price" onOpen={() => open({ name: 'reports', tab: 'stock' })}>
            <div className="hc-big">
              <Money paise={h?.stockValuePaise ?? 0} />
            </div>
          </Card>
          <Card title="Cash in hand" note="all dates" onOpen={() => {
              shareRange('records', { preset: 'all', from: null, to: null });
              ui.go({ name: 'records' });
            }}>
            <div className="hc-big">
              <Money paise={h?.cashInHandPaise ?? 0} className={(h?.cashInHandPaise ?? 0) < 0 ? 'neg' : ''} />
            </div>
            <ul className="hc-list">
              {h?.money
                .filter((m) => m.kind !== 'cash')
                .map((m) => (
                  <li key={m.id}>
                    <span>{m.name}</span>
                    <Money paise={m.amountPaise} />
                  </li>
                ))}
            </ul>
          </Card>
        </div>
)}
      </div>

      <ShortcutBar
        items={[
          { keys: 'Alt+D', label: 'period' },
          { keys: 'Ctrl+H', label: 'hide amounts' },
          { keys: 'Alt+S', label: 'new sale' },
          { keys: 'Alt+P', label: 'payment in' },
          { keys: 'Alt+B', label: 'bills' },
          { keys: 'Alt+N', label: 'parties' },
          { keys: 'Alt+I', label: 'items' },
        ]}
      />
    </div>
  );
}

function Card({
  title,
  note,
  className,
  onOpen,
  children,
}: {
  title: string;
  note?: string;
  className?: string;
  onOpen: () => void;
  children: ReactNode;
}) {
  const go = onOpen;
  return (
    <section
      className={`card home-card ${className ?? ''}`}
      role="button"
      tabIndex={0}
      onClick={go}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) {
          e.preventDefault();
          go();
        }
      }}
    >
      <div className="hc-title">
        <h2>{title}</h2>
        {note && <small>{note}</small>}
      </div>
      {children}
    </section>
  );
}

function PartiesCard({ title, side, data, onOpen, due }: { title: string; side: 'receive' | 'pay'; data?: HomeParties; onOpen: (r: Route) => void; due?: HomeSummary['due'] }) {
  const toBalances: Route = { name: 'reports', tab: 'allParties' };
  return (
    <Card title={title} note={side === 'receive' ? 'parties owe the shop' : 'the shop owes'} onOpen={() => onOpen(toBalances)}>
      <div className={`hc-big ${side === 'receive' ? 'collect' : 'pay'}`}>
        <Money paise={data?.totalPaise ?? 0} />
      </div>
      {due && (
        <div className="hc-due">
          <span
            className="hc-link"
            onClick={(e) => {
              e.stopPropagation();
              onOpen({ name: 'reports', tab: 'dueList', dueFilter: 'overdue' });
            }}
            title="Bills whose due date has passed"
          >
            Overdue <b className="pay"><Money paise={due.overdue.amountPaise} /></b> · {due.overdue.count} bills
          </span>
          <span
            className="hc-link"
            onClick={(e) => {
              e.stopPropagation();
              onOpen({ name: 'reports', tab: 'dueList', dueFilter: 'today' });
            }}
          >
            Due today <b><Money paise={due.dueToday.amountPaise} /></b> · {due.dueToday.count}
          </span>
        </div>
      )}
      <ul className="hc-list">
        {data?.top.map((p) => (
          <li
            key={p.id}
            className="hc-link"
            onClick={(e) => {
              e.stopPropagation();
              onOpen({ name: 'parties', id: p.id });
            }}
          >
            <span>{p.name}</span>
            <Money paise={p.amountPaise} className={side === 'receive' ? 'collect' : 'pay'} />
          </li>
        ))}
        {data && data.count === 0 && <li className="muted">Nobody</li>}
      </ul>
      {data && data.more > 0 && <span className="hc-more">{data.more} more</span>}
    </Card>
  );
}

function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {off && <line x1="3" y1="3" x2="21" y2="21" />}
    </svg>
  );
}

/** Close the day: cash expected (today's cash in - cash out - cash expenses) against cash counted. */
function CloseDayDialog({ onClose }: { onClose: () => void }) {
  const ui = useUi();
  const [d, setD] = useState<DaySummary | null>(null);
  const [counted, setCounted] = useState(0);
  const [opening, setOpening] = useState(0);
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState(false);
  const doneRef = useRef<HTMLButtonElement>(null);
  // after saving the Save button goes: keep the keyboard in the dialog (Esc / Enter close it)
  useEffect(() => {
    if (saved) doneRef.current?.focus();
  }, [saved]);
  useEffect(() => {
    api.daySummary().then((x) => {
      setD(x);
      if (x.closing) {
        setOpening(x.closing.openingPaise);
        setCounted(x.closing.countedPaise);
        setNote(x.closing.note ?? '');
      }
    });
  }, []);
  // expected = opening cash + today's cash in - cash out (cash expenses included)
  const expected = d ? opening + d.cashInPaise - d.cashOutPaise : 0;
  const diff = d ? counted - expected : 0;
  const save = async () => {
    const r = await ui.run(api.closeDay({ countedPaise: counted, openingPaise: opening, note }));
    if (!r) return;
    setD(r);
    setSaved(true);
    ui.toast(diff === 0 ? 'Day closed: the cash matches.' : `Day closed: cash is ${diff < 0 ? 'short' : 'over'} by Rs ${formatAmount(Math.abs(diff))}.`);
  };
  const print = async () => {
    if (!d) return;
    const r = await window.shop.download.print({ kind: 'report', id: 'daySummary', params: { from: null, to: null, date: d.date } });
    if (r.error) ui.toast(r.error, 'error');
  };
  const line = (label: string, paise: number, cls = '') => (
    <div className={`t-row ${cls}`}>
      <span>{label}</span>
      <Money paise={paise} />
    </div>
  );
  return (
    <Modal title={`Close the day · ${d ? formatDate(d.date) : ''}`} onClose={onClose}>
      {d && (
        <div className="modal-body close-day" onKeyDown={(e) => e.key === 'Enter' && !saved && (e.preventDefault(), save())}>
          <div className="close-day-grid">
            <div>
              {line(`Sales (${d.sales.count} bills)`, d.sales.totalPaise)}
              {line('Credit given', d.sales.creditPaise, 'muted')}
              {line(`Payments in (${d.paymentsIn.count})`, d.paymentsIn.totalPaise)}
              {line(`Expenses (${d.expenses.count})`, d.expenses.totalPaise)}
            </div>
            <div>
              {line('Opening cash in drawer', opening)}
              {line('Cash in', d.cashInPaise)}
              {line('Cash out (with cash expenses)', d.cashOutPaise)}
              {line('Cash expected', expected, 'total-row')}
            </div>
          </div>
          <div className="row">
            <label className="field">
              <span>Opening cash in drawer (optional)</span>
              <MoneyField value={opening} blankZero onValue={setOpening} aria-label="Opening cash in drawer" />
            </label>
            {d.lastCountedPaise !== null && d.lastCountedPaise !== opening && (
              <button type="button" className="btn btn-link" onClick={() => setOpening(d.lastCountedPaise!)}>
                Use the last count: Rs {formatAmount(d.lastCountedPaise)}
              </button>
            )}
          </div>
          <div className="row">
            <label className="field">
              <span>Cash counted in the drawer</span>
              <MoneyField value={counted} onValue={setCounted} autoFocus aria-label="Cash counted" />
            </label>
            <div className={`close-diff ${diff < 0 ? 'pay' : diff > 0 ? 'collect' : ''}`}>
              {diff === 0 ? 'Matches' : `${diff < 0 ? 'Short' : 'Extra'} Rs ${formatAmount(Math.abs(diff))}`}
            </div>
          </div>
          <label className="field">
            <span>Note {diff !== 0 && '(needed when the count differs)'}</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Rs 500 given as change from my pocket" />
          </label>
          <p className="muted small">Expected = opening cash in the drawer + today's cash taken in, minus cash paid out and cash expenses.</p>
          {d.closing && !saved && <p className="muted small">Already closed by {d.closing.userName}; saving again replaces that count.</p>}
        </div>
      )}
      <div className="modal-actions">
        {CAN.print && (
          <button type="button" className="btn" onClick={print} disabled={!d}>
            Print day summary
          </button>
        )}
        <button type="button" className="btn" ref={doneRef} onClick={onClose}>
          {saved ? 'Done' : 'Cancel'} <Kbd>Esc</Kbd>
        </button>
        {!saved && (
          <button type="button" className="btn btn-primary" onClick={save} disabled={!d}>
            Close the day <Kbd>Enter</Kbd>
          </button>
        )}
      </div>
    </Modal>
  );
}
