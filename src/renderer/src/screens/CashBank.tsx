import { useEffect, useRef, useState } from 'react';
import type { ExportTable } from '../../../db/exports';
import type { ChequeRow } from '../../../db/reports/business';
import { formatAmount, formatDate, isoDate } from '../../../shared/format';
import { api, newId } from '../api';
import { Money, PageHeader, ShortcutBar, useRowNav } from '../components/common';
import { DateRange, useDateRange } from '../components/DateRange';
import { DownloadButton } from '../components/Download';
import { DateField, MoneyField } from '../components/fields';
import { useKeys } from '../keys';
import { keyHint } from '../platform';
import { Kbd } from '../shortcut-labels';
import { Modal, useUi, type Route } from '../ui';
import { ReportTable } from './Reports';

type Account = { id: string; name: string; kind: string; last4: string | null; amountPaise: number };
type Tab = 'accounts' | 'cheques';

/** Cash in hand, cheques and bank accounts: balances, statements, cash added / removed, transfers. */
export function CashBankScreen() {
  const [tab, setTab] = useState<Tab>('accounts');
  useKeys({ 'alt+1': () => setTab('accounts'), 'alt+2': () => setTab('cheques') });
  return (
    <div className="screen list-screen">
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'accounts'} className={tab === 'accounts' ? 'active' : ''} onClick={() => setTab('accounts')}>
          Cash and bank accounts <Kbd>Alt+1</Kbd>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'cheques'} className={tab === 'cheques' ? 'active' : ''} onClick={() => setTab('cheques')}>
          Cheques <Kbd>Alt+2</Kbd>
        </button>
      </div>
      {tab === 'accounts' ? <Accounts /> : <Cheques />}
    </div>
  );
}

const kindWord = (k: string) => (k === 'cash' ? 'Cash in hand' : k === 'cheque' ? 'Cheques not yet deposited' : 'Bank account');

function Accounts() {
  const ui = useUi();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [reload, setReload] = useState(0);
  const [range, setRange] = useDateRange('cashbank', 'this_month');
  const [t, setT] = useState<ExportTable | null>(null);
  const [dialog, setDialog] = useState<null | { kind: 'bank'; account?: Account } | { kind: 'move'; type: 'add' | 'reduce' | 'transfer' }>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  useEffect(() => {
    api.accounts().then(setAccounts);
  }, [reload]);
  const nav = useRowNav(accounts, () => undefined);
  const selected = nav.selected;
  useEffect(() => {
    if (!selected) return;
    let live = true;
    api.report('bankStatement', { from: range.from, to: range.to, accountId: selected.id }).then((x) => live && setT(x));
    return () => {
      live = false;
    };
  }, [selected?.id, range.from, range.to, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const done = async () => {
    setDialog(null);
    await ui.reloadLookups();
    setReload((n) => n + 1);
  };
  const openEntry = (target: unknown) => {
    if (typeof target !== 'string') return;
    const [kind, id] = target.split(':');
    const routes: Record<string, Route> = { sale: { name: 'sale', id }, purchase: { name: 'purchase', id }, expense: { name: 'expense', id } };
    if (routes[kind]) ui.go(routes[kind]);
    else if (['sale_return', 'purchase_return'].includes(kind)) ui.go({ name: 'doc', kind: kind as 'sale_return', id });
  };

  useKeys({
    'ctrl+n': () => setDialog({ kind: 'bank' }),
    'ctrl+j': () => setDialog({ kind: 'move', type: 'add' }),
    'ctrl+t': () => setDialog({ kind: 'move', type: 'transfer' }),
    f2: () => selected?.kind === 'bank' && setDialog({ kind: 'bank', account: selected }),
  });

  const total = accounts.reduce((a, x) => a + x.amountPaise, 0);
  return (
    <>
      <PageHeader title="Cash and bank" sub={<>All money: <Money paise={total} /></>}>
        <button type="button" className="btn" onClick={() => setDialog({ kind: 'move', type: 'add' })} title="Opening cash, money put in, or money taken out (owner withdrawal)">
          Add / take out cash <Kbd>Ctrl+J</Kbd>
        </button>
        <button type="button" className="btn" onClick={() => setDialog({ kind: 'move', type: 'transfer' })} title="Cash to bank, bank to cash, between accounts">
          Transfer <Kbd>Ctrl+T</Kbd>
        </button>
        <button type="button" className="btn btn-primary" onClick={() => setDialog({ kind: 'bank' })}>
          Add bank account <Kbd>Ctrl+N</Kbd>
        </button>
      </PageHeader>
      <div className="panes">
        <section className="card pane-left">
          <div className="table-wrap">
            <table className="list pane-list" tabIndex={0} ref={tableRef} onKeyDown={nav.onKeyDown} aria-label="Accounts" autoFocus>
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="c-num">Balance</th>
                </tr>
              </thead>
              <tbody ref={nav.tableRef}>
                {accounts.map((a, i) => (
                  <tr
                    key={a.id}
                    className={i === nav.sel ? 'sel' : ''}
                    onClick={() => nav.setSel(i)}
                    onDoubleClick={() => a.kind === 'bank' && setDialog({ kind: 'bank', account: a })}
                    title={a.kind === 'bank' ? keyHint('Double-click or F2 to edit') : undefined}
                  >
                    <td>
                      <div>{a.name}{a.last4 ? <small className="muted"> …{a.last4}</small> : null}</div>
                      <small className="muted">{kindWord(a.kind)}</small>
                    </td>
                    <td className={`c-num ${a.amountPaise < 0 ? 'pay' : ''}`}>{formatAmount(a.amountPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="pane-right">
          <div className="card report-head">
            <div className="report-title">
              <h1>{t?.title ?? 'Statement'}</h1>
              <small className="muted">{t?.rangeText}</small>
            </div>
            <div className="report-inputs">
              <DateRange value={range} onChange={setRange} />
              <span className="report-actions">
                {selected && <DownloadButton request={() => ({ kind: 'report', id: 'bankStatement', params: { from: range.from, to: range.to, accountId: selected.id } })} />}
              </span>
            </div>
          </div>
          <div className="card pane-table">{t && <ReportTable t={t} onOpen={openEntry} />}</div>
        </section>
      </div>
      {dialog?.kind === 'bank' && <BankAccountDialog account={dialog.account} onClose={(saved) => (saved ? done() : setDialog(null))} />}
      {dialog?.kind === 'move' && <MoneyDialog accounts={accounts} initial={dialog.type} selected={selected} onClose={(saved) => (saved ? done() : setDialog(null))} />}
      <ShortcutBar
        items={[
          { keys: '↑ ↓', label: 'account' },
          { keys: 'Ctrl+J', label: 'add / take out cash' },
          { keys: 'Ctrl+T', label: 'transfer' },
          { keys: 'Ctrl+N', label: 'bank account' },
          { keys: 'F2', label: 'edit bank account' },
          { keys: 'Alt+2', label: 'cheques' },
        ]}
      />
    </>
  );
}

function BankAccountDialog({ account, onClose }: { account?: Account; onClose: (saved: boolean) => void }) {
  const ui = useUi();
  const [id] = useState(() => account?.id ?? newId());
  const [version, setVersion] = useState<number | undefined>();
  const [name, setName] = useState(account?.name ?? '');
  const [bankName, setBankName] = useState('');
  const [last4, setLast4] = useState(account?.last4 ?? '');
  const [opening, setOpening] = useState(0);
  const [openingDate, setOpeningDate] = useState(isoDate);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
    if (!account) return;
    // the saved details (version, bank name, opening balance)
    api.bankAccount(account.id).then((p) => {
      if (!p) return;
      setVersion(p.version);
      setBankName(p.bankName ?? '');
      setOpening(p.openingPaise);
      if (p.openingDate) setOpeningDate(p.openingDate);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    const r = await ui.run(api.saveBankAccount({ id, version, name, bankName, last4, openingPaise: opening, openingDate }));
    if (!r) return;
    ui.toast(`Bank account ${name} saved`);
    onClose(true);
  };
  return (
    <Modal title={account ? `Bank account: ${account.name}` : 'New bank account'} onClose={() => onClose(false)}>
      <div className="modal-body" onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), save())}>
        <div className="row">
          <label className="field grow">
            <span>Account name (as shown on bills) *</span>
            <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Shop bank" />
          </label>
          <label className="field">
            <span>Bank</span>
            <input value={bankName} onChange={(e) => setBankName(e.target.value)} />
          </label>
        </div>
        <div className="row">
          <label className="field">
            <span>Account no.: last 4 digits only</span>
            <input value={last4} maxLength={4} inputMode="numeric" onChange={(e) => setLast4(e.target.value.replace(/\D/g, ''))} placeholder="1234" />
          </label>
          <label className="field">
            <span>Opening balance</span>
            <MoneyField value={opening} allowNegative blankZero onValue={setOpening} />
          </label>
          <label className="field">
            <span>As of</span>
            <DateField value={openingDate} onValue={setOpeningDate} />
          </label>
        </div>
        <p className="muted small">Only the last 4 digits are kept, so the full account number is never stored on this computer.</p>
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={() => onClose(false)}>
          Cancel <Kbd>Esc</Kbd>
        </button>
        <button type="button" className="btn btn-primary" onClick={save}>
          Save <Kbd>Enter</Kbd>
        </button>
      </div>
    </Modal>
  );
}

function MoneyDialog({ accounts, initial, selected, onClose }: { accounts: Account[]; initial: 'add' | 'reduce' | 'transfer'; selected?: Account; onClose: (saved: boolean) => void }) {
  const ui = useUi();
  const cash = accounts.find((a) => a.kind === 'cash');
  const [id] = useState(newId);
  const [type, setType] = useState(initial);
  const [date, setDate] = useState(isoDate);
  const [amount, setAmount] = useState(0);
  const [from, setFrom] = useState(initial === 'transfer' ? (cash?.id ?? '') : (selected?.id ?? cash?.id ?? ''));
  const [to, setTo] = useState(initial === 'transfer' ? (accounts.find((a) => a.kind === 'bank')?.id ?? '') : (selected?.id ?? cash?.id ?? ''));
  const [reason, setReason] = useState('');
  const amountRef = useRef<HTMLInputElement>(null);
  useEffect(() => amountRef.current?.focus(), []);
  const save = async () => {
    const r = await ui.run(
      api.saveMoneyMove({ id, type, date, amountPaise: amount, fromTypeId: type === 'add' ? null : from, toTypeId: type === 'reduce' ? null : to, reason }),
    );
    if (!r) return;
    ui.toast(type === 'transfer' ? 'Transfer saved' : type === 'add' ? 'Money added' : 'Money taken out');
    onClose(true);
  };
  const pick = (value: string, set: (v: string) => void, label: string) => (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => set(e.target.value)}>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Modal title="Cash and bank" onClose={() => onClose(false)}>
      <div className="modal-body" onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), save())}>
        <div className="segmented" role="radiogroup">
          <label>
            <input type="radio" checked={type === 'add'} onChange={() => setType('add')} /> Add money
          </label>
          <label>
            <input type="radio" checked={type === 'reduce'} onChange={() => setType('reduce')} /> Take out money
          </label>
          <label>
            <input type="radio" checked={type === 'transfer'} onChange={() => setType('transfer')} /> Transfer
          </label>
        </div>
        <div className="row">
          <label className="field">
            <span>Amount</span>
            <MoneyField ref={amountRef} value={amount} onValue={setAmount} />
          </label>
          <label className="field">
            <span>Date</span>
            <DateField value={date} onValue={setDate} />
          </label>
        </div>
        <div className="row">
          {type !== 'add' && pick(from, setFrom, type === 'transfer' ? 'From' : 'Taken from')}
          {type !== 'reduce' && pick(to, setTo, type === 'transfer' ? 'To' : 'Into')}
        </div>
        <label className="field">
          <span>{type === 'transfer' ? 'Note' : 'Reason *'}</span>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={type === 'add' ? 'e.g. opening cash' : type === 'reduce' ? 'e.g. owner took cash' : 'e.g. deposited at the bank'}
          />
        </label>
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={() => onClose(false)}>
          Cancel <Kbd>Esc</Kbd>
        </button>
        <button type="button" className="btn btn-primary" onClick={save}>
          Save <Kbd>Enter</Kbd>
        </button>
      </div>
    </Modal>
  );
}

const STATUS_WORD = { open: 'Open', deposited: 'Deposited', cleared: 'Cleared' } as const;
const ENTRY_WORD: Record<string, string> = { sale: 'Sale', payment_in: 'Payment in', purchase_return: 'Purchase return', purchase: 'Purchase', payment_out: 'Payment out', sale_return: 'Sale return' };

function Cheques() {
  const ui = useUi();
  const [filter, setFilter] = useState<'all' | 'open' | 'deposited' | 'cleared'>('open');
  const [rows, setRows] = useState<ChequeRow[]>([]);
  const [reload, setReload] = useState(0);
  const [marking, setMarking] = useState<ChequeRow | null>(null);
  const [banks, setBanks] = useState<Account[]>([]);
  useEffect(() => {
    api.cheques(filter).then(setRows);
    api.accounts().then((a) => setBanks(a.filter((x) => x.kind === 'bank')));
  }, [filter, reload]);
  const nav = useRowNav(rows, (r) => setMarking(r));
  const reopen = async (r: ChequeRow) => {
    if ((await ui.run(api.setChequeStatus({ txnId: r.id, status: 'open' }).then(() => true))) === true) {
      ui.toast('Cheque is Open again');
      setReload((n) => n + 1);
    }
  };
  useKeys({ f2: () => nav.selected && setMarking(nav.selected) });
  return (
    <>
      <PageHeader title="Cheques" sub="Cheques received or given stay Open until marked Deposited or Cleared.">
        <DownloadButton request={() => ({ kind: 'report', id: 'cheques', params: { from: null, to: null, chequeFilter: filter } })} />
      </PageHeader>
      <div className="filters">
        <label className="field inline">
          <span>Show</span>
          <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="open">Open</option>
            <option value="deposited">Deposited</option>
            <option value="cleared">Cleared</option>
            <option value="all">All</option>
          </select>
        </label>
      </div>
      <div className="card table-card">
        <div className="table-wrap">
          <table className="list" tabIndex={0} onKeyDown={nav.onKeyDown} aria-label="Cheques">
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th>Cheque no.</th>
                <th>Party</th>
                <th className="c-num">Received</th>
                <th className="c-num">Given</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody ref={nav.tableRef}>
              {rows.map((r, i) => (
                <tr key={r.id} className={i === nav.sel ? 'sel' : ''} onClick={() => nav.setSel(i)}>
                  <td>{formatDate(r.date)}</td>
                  <td>{ENTRY_WORD[r.type] ?? r.type}</td>
                  <td>{r.chequeNo ?? ''}</td>
                  <td>{r.party}</td>
                  <td className="c-num">{r.direction === 'in' ? formatAmount(r.amount) : ''}</td>
                  <td className="c-num">{r.direction === 'out' ? formatAmount(r.amount) : ''}</td>
                  <td>
                    <span className={`tag ${r.status === 'open' ? 'tag-partial' : 'tag-paid'}`}>{STATUS_WORD[r.status]}</span>
                    {r.statusDate && <small className="muted"> {formatDate(r.statusDate)}</small>}
                    {r.depositedTo && <small className="muted"> into {r.depositedTo}</small>}
                  </td>
                  <td className="c-act">
                    {r.status === 'open' ? (
                      <button type="button" className="btn btn-small" onClick={() => setMarking(r)}>
                        {r.direction === 'in' ? 'Deposited…' : 'Cleared…'}
                      </button>
                    ) : (
                      <button type="button" className="btn btn-small" onClick={() => reopen(r)}>
                        Back to open
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="empty">
                    No cheques here. Entries paid with the payment type "Cheque" show up in this list.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {marking && <ChequeDialog cheque={marking} banks={banks} onClose={(saved) => { setMarking(null); if (saved) setReload((n) => n + 1); }} />}
      <ShortcutBar items={[{ keys: '↑ ↓', label: 'select' }, { keys: 'Enter / F2', label: 'mark deposited / cleared' }, { keys: 'Alt+1', label: 'accounts' }]} />
    </>
  );
}

function ChequeDialog({ cheque, banks, onClose }: { cheque: ChequeRow; banks: Account[]; onClose: (saved: boolean) => void }) {
  const ui = useUi();
  const incoming = cheque.direction === 'in';
  const [status, setStatus] = useState<'deposited' | 'cleared'>(incoming ? 'deposited' : 'cleared');
  const [date, setDate] = useState(isoDate);
  const [into, setInto] = useState(banks[0]?.id ?? '');
  const save = async () => {
    const r = await ui.run(
      api.setChequeStatus({ txnId: cheque.id, status, date, depositToTypeId: incoming && status === 'deposited' ? into || null : null }).then(() => true),
    );
    if (r !== true) return;
    ui.toast(`Cheque marked ${STATUS_WORD[status].toLowerCase()}`);
    onClose(true);
  };
  return (
    <Modal title={`Cheque ${cheque.chequeNo ?? ''} · ${cheque.party} · Rs ${formatAmount(cheque.amount)}`} onClose={() => onClose(false)}>
      <div className="modal-body" onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), save())}>
        <div className="segmented" role="radiogroup">
          {incoming && (
            <label>
              <input type="radio" checked={status === 'deposited'} onChange={() => setStatus('deposited')} /> Deposited
            </label>
          )}
          <label>
            <input type="radio" checked={status === 'cleared'} onChange={() => setStatus('cleared')} /> Cleared
          </label>
        </div>
        <div className="row">
          <label className="field">
            <span>On</span>
            <DateField value={date} onValue={setDate} />
          </label>
          {incoming && status === 'deposited' && (
            <label className="field">
              <span>Into account</span>
              <select value={into} onChange={(e) => setInto(e.target.value)}>
                <option value="">Do not move the money</option>
                {banks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {incoming && status === 'deposited' && into && <p className="muted small">The amount moves from Cheque to this account on that date.</p>}
      </div>
      <div className="modal-actions">
        <button type="button" className="btn" onClick={() => onClose(false)}>
          Cancel <Kbd>Esc</Kbd>
        </button>
        <button type="button" className="btn btn-primary" autoFocus onClick={save}>
          Save <Kbd>Enter</Kbd>
        </button>
      </div>
    </Modal>
  );
}
