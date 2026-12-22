import { useEffect, useRef, useState } from 'react';
import type { BusinessProfile, OldPaymentLinkResult, PartyOption } from '../../../shared/api-types';
import type { ImportOldResult } from '../../../shared/ipc';
import { formatAmount, formatDate, isoDate } from '../../../shared/format';
import { api, newId } from '../api';
import { Balance, PageHeader, ShortcutBar } from '../components/common';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { useAuth } from '../auth';
import { currentLang, setLang } from '../i18n';
import { DateRange, useDateRange } from '../components/DateRange';
import type { AuditRow } from '../../../db/queries/audit';
import { useUi } from '../ui';
import { CAN } from '../platform';
import type { LicenseView } from '../../../shared/ipc';
import { ReceiptTab } from './ReceiptSettings';
import { DEFAULT_REMINDER, REMINDER_WORDS } from '../../../shared/reminder';
import { UpdatesAbout } from '../updates';
import { BackupTab } from './BackupSettings';
import { setTextSize, TEXT_SIZES, textSize } from '../text-size';
import { Kbd, setShowShortcutLabels, useShowShortcuts } from '../shortcut-labels';

type Tab = 'business' | 'bills' | 'receipt' | 'data' | 'backup' | 'general' | 'users' | 'audit' | 'phones';
const TABS: { tab: Tab; label: string; key: string }[] = [
  { tab: 'business', label: 'Business', key: '1' },
  { tab: 'bills', label: 'Bills', key: '2' },
  { tab: 'receipt', label: 'Receipt', key: '3' },
  { tab: 'data', label: 'Data', key: '4' },
  { tab: 'backup', label: 'Backup', key: '5' },
  { tab: 'general', label: 'General', key: '6' },
  { tab: 'users', label: 'Users', key: '7' },
  { tab: 'audit', label: 'Audit log', key: '8' },
  { tab: 'phones', label: 'Phones', key: '9' },
];

/** Printers, old-data import, Drive sign-in and phone passes: only where CAN.computerSettings. */
const COMPUTER_TABS: Tab[] = ['receipt', 'data', 'backup', 'phones'];
const shownTab = (t: Tab) => CAN.computerSettings || !COMPUTER_TABS.includes(t);

export function SettingsScreen() {
  const [tab, setTabNow] = useState<Tab>('business');
  const setTab = (t: Tab) => shownTab(t) && setTabNow(t);
  useKeys({
    'alt+1': () => setTab('business'),
    'alt+2': () => setTab('bills'),
    'alt+3': () => setTab('receipt'),
    'alt+4': () => setTab('data'),
    'alt+5': () => setTab('backup'),
    'alt+6': () => setTab('general'),
    'alt+7': () => setTab('users'),
    'alt+8': () => setTab('audit'),
    'alt+9': () => setTab('phones'),
  });
  return (
    <div className="screen form-screen">
      <PageHeader title="Settings" privacy={false} />
      <div className="tabs" role="tablist">
        {TABS.filter((t) => shownTab(t.tab)).map((t) => (
          <button key={t.tab} type="button" role="tab" aria-selected={tab === t.tab} className={tab === t.tab ? 'active' : ''} onClick={() => setTab(t.tab)}>
            {t.label} <Kbd>Alt+{t.key}</Kbd>
          </button>
        ))}
      </div>
      {tab === 'business' && <BusinessTab />}
      {tab === 'bills' && <BillsTab />}
      {tab === 'receipt' && <ReceiptTab />}
      {tab === 'data' && <DataTab />}
      {tab === 'backup' && <BackupTab />}
      {tab === 'general' && <GeneralTab />}
      {tab === 'users' && <UsersTab />}
      {tab === 'audit' && <AuditTab />}
      {tab === 'phones' && <PhonesTab />}
      <ShortcutBar items={[{ keys: 'Alt+1..8', label: 'tabs' }, { keys: 'Tab', label: 'next field' }, { keys: 'Ctrl+S', label: 'save' }, { keys: 'Esc', label: 'back' }]} />
    </div>
  );
}

function BusinessTab() {
  const ui = useUi();
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [logo, setLogo] = useState<string | null | undefined>(undefined); // undefined = unchanged
  const fileRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [lic, setLic] = useState<LicenseView | null>(null);

  useEffect(() => {
    window.shop.license.status().then(setLic);
    api.businessProfile().then((p) => {
      setProfile(p);
      setName(p.name);
      setPhone(p.phone ?? '');
      setAddress(p.address ?? '');
      nameRef.current?.focus();
    });
  }, []);

  const save = async () => {
    if ((await ui.run(api.saveBusinessProfile({ name, phone, address, logoDataUrl: logo }).then(() => true))) !== true) return;
    setProfile(await api.businessProfile());
    setLogo(undefined);
    ui.toast('Business details saved');
  };
  useKeys({ 'ctrl+s': () => save() });

  const shownLogo = logo === undefined ? profile?.logoDataUrl : logo;
  return (
    <div className="form-grid">
      <section className="card">
        <h2>Business (printed on receipts)</h2>
        <label className="field">
          <span>Name</span>
          <input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Phone</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label className="field">
          <span>Address</span>
          <textarea rows={3} value={address} onChange={(e) => setAddress(e.target.value)} />
        </label>
        <div className="field">
          <span>Logo</span>
          <div className="logo-row">
            {shownLogo ? <img className="logo-preview" src={shownLogo} alt="Business logo" /> : <span className="muted">No logo</span>}
            <button type="button" className="btn btn-small" onClick={() => fileRef.current?.click()}>
              Choose image
            </button>
            {shownLogo && (
              <button type="button" className="btn btn-small" onClick={() => setLogo(null)}>
                Remove
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => setLogo(String(reader.result));
                reader.readAsDataURL(file);
                e.target.value = '';
              }}
            />
          </div>
        </div>
        <div>
          <button type="button" className="btn btn-primary" onClick={save}>
            Save <Kbd>Ctrl+S</Kbd>
          </button>
        </div>
      </section>
      <section className="card">
        <h2>About</h2>
        <dl className="about">
          <dt>App</dt>
          <dd>
            {ui.info?.productName} {ui.info?.version}
          </dd>
          <dt>Device id</dt>
          <dd className="mono">{ui.info?.deviceId}</dd>
          <dt>Data file</dt>
          <dd className="mono small">{ui.info?.dbPath}</dd>
          {/* the phone has no machine code (its licence comes from ArsalSoft's list) */}
          {lic?.machineCode && (
            <>
              <dt>Machine code</dt>
              <dd className="mono">{lic.machineCode}</dd>
            </>
          )}
          <dt>License</dt>
          <dd>
            {lic?.devUnlocked
              ? 'Development (not activated)'
              : lic?.source === 'list'
                ? `On: ${lic.shopName ?? lic.shopId} (${lic.shopId}) · list version ${lic.listVersion}`
                : lic?.license
                  ? `${lic.license.shopName} (${lic.license.shopId}) · activation key (until the shop list is reached)`
                  : ''}
          </dd>
          {lic?.listCheckedAt && (
            <>
              <dt>List checked</dt>
              <dd>{new Date(lic.listCheckedAt).toLocaleString('en-GB')}</dd>
            </>
          )}
          {lic?.license && (
            <>
              <dt>License id</dt>
              <dd className="mono small">{lic.license.licenseId}</dd>
            </>
          )}
          {lic?.lastRevocationCheckAt && (
            <>
              <dt>Last online check</dt>
              <dd>{new Date(lic.lastRevocationCheckAt).toLocaleString('en-GB')}</dd>
            </>
          )}
        </dl>
        <UpdatesAbout />
      </section>
    </div>
  );
}

function BillsTab() {
  const ui = useUi();
  const s = ui.settings!;
  const [roundOff, setRoundOff] = useState(s.roundOffDefault);
  const [payType, setPayType] = useState(s.defaultPaymentTypeId ?? '');
  const [counter, setCounter] = useState<PartyOption | null>(null);
  const [counterText, setCounterText] = useState('');

  useEffect(() => {
    if (s.counterPartyId)
      api.partyOption(s.counterPartyId).then((p) => {
        setCounter(p);
        setCounterText(p?.name ?? '');
      });
  }, [s.counterPartyId]);

  const save = async () => {
    const ok = await ui.run(
      api.saveAppSettings({ roundOffDefault: roundOff, defaultPaymentTypeId: payType || null, counterPartyId: counter?.id ?? null }).then(() => true),
    );
    if (ok !== true) return;
    await ui.reloadLookups();
    ui.toast('Bill settings saved');
  };
  useKeys({ 'ctrl+s': () => save() });

  return (
    <div className="form-grid">
      <section className="card">
        <h2>New sale bills</h2>
        <label className="check">
          <input type="checkbox" checked={roundOff} onChange={(e) => setRoundOff(e.target.checked)} /> Round off to the nearest rupee
        </label>
        <label className="field">
          <span>Default payment type</span>
          <select value={payType} onChange={(e) => setPayType(e.target.value)}>
            {ui.lookups!.paymentTypes.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span>Default counter party (new sales start with it; "Received now" = full total)</span>
          <SearchSelect<PartyOption>
            value={counterText}
            onChange={(t) => {
              setCounterText(t);
              if (!t.trim()) setCounter(null);
            }}
            search={(t) => api.searchParties(t)}
            onPick={(p) => {
              setCounter(p);
              setCounterText(p.name);
            }}
            optionKey={(p) => p.id}
            placeholder="None: new sales start with an empty party"
            renderOption={(p) => (
              <div className="opt">
                <b>{p.name}</b> <Balance paise={p.balancePaise} />
              </div>
            )}
          />
          {counter && (
            <small className="muted">
              Now: {counter.name} · balance <Balance paise={counter.balancePaise} />
            </small>
          )}
        </div>
        <div>
          <button type="button" className="btn btn-primary" onClick={save}>
            Save <Kbd>Ctrl+S</Kbd>
          </button>
        </div>
      </section>
      <section className="card">
        <h2>Payment types</h2>
        <ul className="plain">
          {ui.lookups!.paymentTypes.map((p) => (
            <li key={p.id}>
              {p.name} <small className="muted">({p.kind})</small>
            </li>
          ))}
        </ul>
        <p className="muted small">
          Bank accounts are added and changed in{' '}
          <button type="button" className="btn btn-link" onClick={() => ui.go({ name: 'cashbank' })}>
            Cash and bank
          </button>
          .
        </p>
      </section>
    </div>
  );
}

function ImportOld() {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportOldResult | null>(null);
  const run = async () => {
    const ok = await ui.confirm('Import old data?', {
      yes: 'Pick the file',
      body: (
        <>
          <p>Pick the old program's data file (.vyp). It is only read.</p>
          <p>The data goes into a new database and is checked. The app switches to it only if the check finds no differences; the current data is kept in the safety folder.</p>
          <p className="muted small">Not possible once sales have been made in this app.</p>
        </>
      ),
    });
    if (!ok) return;
    setBusy(true);
    const r = await window.shop.importOld();
    setBusy(false);
    if (!r.ok) {
      if (r.error) ui.toast(r.error, 'error');
      return;
    }
    setResult(r);
    if (r.switched) {
      ui.toast('Old data imported and checked. The app now uses it.');
      setTimeout(() => window.location.reload(), 1500);
    } else ui.toast('The check found differences: the app keeps its current data.', 'warn');
  };
  return (
    <section className="card">
      <h2>Import old data (setup day)</h2>
      <p className="muted small">Brings in the data file of the shop's old program. Only for a new installation.</p>
      <div>
        <button type="button" className="btn" disabled={busy} onClick={run}>
          {busy ? 'Importing and checking…' : 'Import old data'}
        </button>
      </div>
      {result && result.ok && (
        <div>
          <p>
            <b>{result.switched ? 'Imported and switched.' : 'Not switched: the check found differences.'}</b> Rows not mapped: {result.unmapped}.
          </p>
          <table className="list">
            <tbody>
              {result.checks.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td className="c-num">{c.compared} compared</td>
                  <td className={`c-num ${c.differences ? 'low' : ''}`}>{c.differences} differences</td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.differences.length > 0 && <pre className="release-notes">{result.differences.join('\n')}</pre>}
        </div>
      )}
    </section>
  );
}

function DataTab() {
  const ui = useUi();
  const [ranAt, setRanAt] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.oldPaymentsLinkedAt().then(setRanAt);
  }, []);

  const link = async () => {
    const ok = await ui.confirm('Set old payments against old bills?', {
      yes: 'Set them against bills',
      body: (
        <>
          <p>
            Each party's old (imported) payments are set against its old bills, oldest bill first. Old bills then show as paid or part
            paid in this app.
          </p>
          <p className="warn-text">
            The old program never did this: its bills keep the paid and balance they had when sold. After this step old bills show different
            balances than the shop is used to (party balances stay the same). It can be undone with the button below.
          </p>
        </>
      ),
    });
    if (!ok) return;
    setBusy(true);
    const r = await ui.run(api.linkOldPayments());
    setBusy(false);
    if (r) {
      setRanAt(r.ranAt);
      setLast(`${r.billsChanged} bills changed status · Rs ${formatAmount(r.amountLinkedPaise)} set against old bills`);
    }
  };

  const restore = async () => {
    const ok = await ui.confirm('Show old bills as the old program did?', {
      yes: 'Put back',
      body: <p>Removes every link between an old payment and an old bill. Each old bill shows its own paid and balance again. Payments made in this app stay set against their bills. Party balances do not change.</p>,
    });
    if (!ok) return;
    setBusy(true);
    const r = await ui.run(api.restoreOldBillValues());
    setBusy(false);
    if (r) {
      setRanAt(null);
      setLast(`${r.linksRemoved} links removed · ${r.billsChanged} bills changed status`);
    }
  };

  return (
    <div className="form-grid">
      <ImportOld />
      <section className="card">
        <h2>Old bills and old payments</h2>
        <p>
          Old bills show the paid and balance they had in the old program, the way the shop knows them. Old payments are not set against old
          bills (off). Party balances are right either way.
        </p>
        <p className="muted small">{ranAt ? `Old payments were set against old bills on ${new Date(ranAt).toLocaleString('en-GB')}.` : 'Off: old bills show their old balances.'}</p>
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={link}>
            Set old payments against old bills
          </button>
          <button type="button" className="btn" disabled={busy} onClick={restore}>
            Show old bills as before
          </button>
        </div>
        {last && <p>{last}</p>}
      </section>
    </div>
  );
}

/** How the screens look on this computer, and the reminder message. */
function GeneralTab() {
  const show = useShowShortcuts();
  const lang = currentLang();
  const [size, setSize] = useState(textSize);
  return (
    <div className="form-grid">
      <ReminderSettings />
      <section className="card">
        <h2>Language / زبان</h2>
        <div className="segmented" role="radiogroup" aria-label="Language / زبان" data-no-translate>
          <label>
            <input type="radio" checked={lang === 'en'} onChange={() => setLang('en')} /> English
          </label>
          <label>
            <input type="radio" checked={lang === 'ur'} onChange={() => setLang('ur')} /> اردو
          </label>
        </div>
        <p className="muted small">The screens change language on this computer. Receipts keep their own language setting.</p>
      </section>
      {CAN.keyHints && (
      <section className="card">
        <h2>Screen</h2>
        <div className="segmented" role="radiogroup" aria-label="Text size">
          {TEXT_SIZES.map((t) => (
            <label key={t.id}>
              <input type="radio" checked={size === t.id} onChange={() => { setTextSize(t.id); setSize(t.id); }} /> {t.label}
            </label>
          ))}
        </div>
        <p className="muted small">Text size: makes everything on this computer's screen bigger.</p>
        <label className="check">
          <input type="checkbox" checked={show} onChange={(e) => setShowShortcutLabels(e.target.checked)} /> Show keyboard shortcuts on screen
        </label>
        <p className="muted small">
          Off: buttons show no key labels and there is no key bar at the bottom. The keys still work; hold the mouse over a button to see its key.
          This is set for this computer only.
        </p>
      </section>
      )}
    </div>
  );
}

function ReminderSettings() {
  const ui = useUi();
  const [text, setText] = useState('');
  useEffect(() => {
    api.reminderTemplate().then(setText);
  }, []);
  const save = async () => {
    if ((await ui.run(api.saveReminderTemplate(text).then(() => true))) === true) ui.toast('Reminder message saved');
  };
  return (
    <section className="card">
      <h2>WhatsApp reminder message</h2>
      <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} aria-label="Reminder message" />
      <p className="muted small">
        Filled in for each party: {REMINDER_WORDS.join(' ')}. {'{overdue}'} adds “Of this, Rs … is overdue.” when part of it is late.
      </p>
      <div className="row">
        <button type="button" className="btn btn-primary" onClick={save}>
          Save message
        </button>
        <button type="button" className="btn" onClick={() => setText(DEFAULT_REMINDER)}>
          Back to the standard message
        </button>
      </div>
    </section>
  );
}

const ROLE_WORD = { owner: 'Owner', salesman: 'Salesman' } as const;

/** Users with PINs (optional). Once one exists, the app asks who is working at start. */
function UsersTab() {
  const ui = useUi();
  const auth = useAuth();
  const [users, setUsers] = useState<{ id: string; version: number; name: string; role: 'owner' | 'salesman'; active: boolean }[]>([]);
  const [edit, setEdit] = useState<{ id: string; version?: number; name: string; role: 'owner' | 'salesman'; pin: string; active: boolean } | null>(null);
  const load = () => api.listUsers().then(setUsers);
  useEffect(() => {
    load();
  }, []);
  const save = async () => {
    if (!edit) return;
    const first = users.filter((u) => u.active).length === 0 && edit.active;
    const r = await ui.run(api.saveUser(edit));
    if (!r) return;
    ui.toast(first ? 'Saved. From now on the app asks who is working: log in with your PIN.' : 'User saved');
    setEdit(null);
    // The first user turns the PIN log-in on: go to the log-in screen before asking for anything else.
    await auth.refresh();
    await load().catch(() => undefined);
  };
  return (
    <div className="form-grid">
      <section className="card">
        <h2>Users and PINs</h2>
        {users.length === 0 ? (
          <p>
            Nobody logs in now: whoever uses this computer is the owner. Add the owner first with a PIN; after that the app asks who is
            working, and a salesman can only sell (no purchase prices, profit, reports, settings or deleting, and no entries before today).
          </p>
        ) : (
          <table className="list">
            <thead>
              <tr>
                <th>Name</th>
                <th>Role</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td>{ROLE_WORD[u.role]}</td>
                  <td>{u.active ? 'Active' : 'Off'}</td>
                  <td className="c-act">
                    <button type="button" className="btn btn-small" onClick={() => setEdit({ id: u.id, version: u.version, name: u.name, role: u.role, pin: '', active: u.active })}>
                      Change
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div>
          <button type="button" className="btn btn-primary" onClick={() => setEdit({ id: newId(), name: '', role: users.length ? 'salesman' : 'owner', pin: '', active: true })}>
            {users.length ? 'Add user' : 'Add the owner'}
          </button>
        </div>
      </section>
      {edit && (
        <section className="card" onKeyDown={(e) => e.key === 'Enter' && save()}>
          <h2>{edit.version === undefined ? 'New user' : `Change ${edit.name}`}</h2>
          <div className="row">
            <label className="field grow">
              <span>Name</span>
              <input value={edit.name} autoFocus onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            </label>
            <label className="field">
              <span>Role</span>
              <select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value as 'owner' | 'salesman' })}>
                <option value="owner">Owner (everything)</option>
                <option value="salesman">Salesman (selling only)</option>
              </select>
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span>{edit.version === undefined ? 'PIN (4 to 6 digits)' : 'New PIN (empty = keep)'}</span>
              <input type="password" inputMode="numeric" maxLength={6} value={edit.pin} onChange={(e) => setEdit({ ...edit, pin: e.target.value.replace(/\D/g, '') })} />
            </label>
            <label className="check">
              <input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Active (can log in)
            </label>
          </div>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={save}>
              Save
            </button>
            <button type="button" className="btn" onClick={() => setEdit(null)}>
              Cancel
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

const ACTION_WORD = { edit: 'Changed', delete: 'Deleted', restore: 'Restored', settings: 'Setting' } as const;
const TABLE_WORD: Record<string, string> = {
  transactions: 'Entry', transaction_lines: 'Bill line', parties: 'Party', items: 'Item', payment_links: 'Payment set against bill',
  stock_adjustments: 'Stock', settings: 'Setting', business_profile: 'Business', payment_types: 'Account', money_moves: 'Cash / bank',
  users: 'User', item_categories: 'Category', units: 'Unit', expense_categories: 'Expense category', party_item_rates: 'Special rate',
};
const showValues = (v: Record<string, unknown> | null) =>
  v ? Object.entries(v).map(([k, x]) => `${k}: ${x === null ? '—' : String(x).slice(0, 60)}`).join(', ') : '';

/** Every edit, delete, restore and settings change: who, when, before and after (owner only). */
function AuditTab() {
  const [range, setRange] = useDateRange('audit', 'today');
  const [list, setList] = useState<{ rows: AuditRow[]; count: number } | null>(null);
  useEffect(() => {
    api.auditLog({ from: range.from, to: range.to, limit: 1000 }).then(setList);
  }, [range.from, range.to]);
  return (
    <div className="screen-part">
      <div className="filters">
        <DateRange value={range} onChange={setRange} />
        <span className="muted small">{list ? `${list.count} changes${list.count > list.rows.length ? `, newest ${list.rows.length} shown` : ''}` : ''}</span>
      </div>
      <div className="card table-card audit-card">
        <div className="table-wrap">
          <table className="list">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
                <th>Before</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              {list?.rows.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap">{new Date(r.at).toLocaleString('en-GB')}</td>
                  <td>{r.userName}</td>
                  <td>
                    {ACTION_WORD[r.action]} · {TABLE_WORD[r.table] ?? r.table}
                    {r.summary ? <small className="muted"> {r.summary}</small> : null}
                  </td>
                  <td className="small muted">{showValues(r.before)}</td>
                  <td className="small">{showValues(r.after)}</td>
                </tr>
              ))}
              {list && list.rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">
                    No changes in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/** Settings > Phones: the phone pass ArsalSoft builds into this shop's phone app (made by itself). */
function PhonesTab() {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [pass, setPass] = useState<{ ready: boolean; madeAt: string | null } | null>(null);
  useEffect(() => {
    const phones = window.shop.phones;
    if (!phones) return;
    const load = () => void phones.passStatus().then((r) => r.ok && setPass(r.status));
    load();
    // the pass appears (or goes) with Google Drive
    return window.shop.backup.onChanged(load);
  }, []);
  const make = async () => {
    if (!window.shop.phones) return;
    setBusy(true);
    const r = await window.shop.phones.makePass();
    setBusy(false);
    if (r.ok) {
      setSaved(r.path);
      ui.toast('Phone pass saved', 'ok', { label: 'Show file', run: () => void window.shop.download.showFile(r.path) });
    } else if (r.error) ui.toast(r.error, 'error');
  };
  const made = pass?.madeAt ? new Date(pass.madeAt) : null;
  return (
    <div className="form-grid">
      <section className="card narrow">
        <h2>Phone app</h2>
        <p>
          The shop's phones use the same data as this computer, through Google Drive. Support builds the shop's phone app with a phone pass
          made here. Install it on any number of the shop's phones: no sign-in on the phone.
        </p>
        {pass && (
          <p className={pass.ready ? '' : 'muted'}>
            {pass.ready
              ? `Phone pass: ready (made ${made ? `${formatDate(isoDate(made))} ${String(made.getHours()).padStart(2, '0')}:${String(made.getMinutes()).padStart(2, '0')}` : ''})`
              : 'Phone pass: waiting for Google Drive'}
          </p>
        )}
        <p className="muted small">
          It is made by itself once Google Drive backup is connected and the first backup has finished, and kept up to date in this app's own data
          folder. Nothing to do here.
        </p>
        <p className="warn-text">
          The phone pass opens the shop's data. Keep any copy private and give it only to support. Never post it or send it to anyone else.
        </p>
        <div>
          <button type="button" className="btn" disabled={busy || !window.shop.phones} onClick={() => void make()}>
            {busy ? 'Saving…' : 'Save a copy…'}
          </button>
        </div>
        {saved && <p className="muted small">Saved: {saved}</p>}
      </section>
    </div>
  );
}

