import { useEffect, useRef, useState } from 'react';
import type { BusinessProfile, OldPaymentLinkResult, PartyOption } from '../../../shared/api-types';
import type { ImportOldResult } from '../../../shared/ipc';
import { formatAmount } from '../../../shared/format';
import { api } from '../api';
import { Balance, PageHeader, ShortcutBar } from '../components/common';
import { SearchSelect } from '../components/SearchSelect';
import { useKeys } from '../keys';
import { useUi } from '../ui';
import type { LicenseView } from '../../../shared/ipc';
import { ReceiptTab } from './ReceiptSettings';
import { DEFAULT_REMINDER, REMINDER_WORDS } from '../../../shared/reminder';
import { UpdatesAbout } from '../updates';
import { BackupTab } from './BackupSettings';
import { Kbd, setShowShortcutLabels, useShowShortcuts } from '../shortcut-labels';

type Tab = 'business' | 'bills' | 'receipt' | 'data' | 'backup' | 'general';
const TABS: { tab: Tab; label: string; key: string }[] = [
  { tab: 'business', label: 'Business', key: '1' },
  { tab: 'bills', label: 'Bills', key: '2' },
  { tab: 'receipt', label: 'Receipt', key: '3' },
  { tab: 'data', label: 'Data', key: '4' },
  { tab: 'backup', label: 'Backup', key: '5' },
  { tab: 'general', label: 'General', key: '6' },
];

export function SettingsScreen() {
  const [tab, setTab] = useState<Tab>('business');
  useKeys({
    'alt+1': () => setTab('business'),
    'alt+2': () => setTab('bills'),
    'alt+3': () => setTab('receipt'),
    'alt+4': () => setTab('data'),
    'alt+5': () => setTab('backup'),
    'alt+6': () => setTab('general'),
  });
  return (
    <div className="screen form-screen">
      <PageHeader title="Settings" />
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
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
      <ShortcutBar items={[{ keys: 'Alt+1..6', label: 'tabs' }, { keys: 'Tab', label: 'next field' }, { keys: 'Ctrl+S', label: 'save' }, { keys: 'Esc', label: 'back' }]} />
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
          <dt>Machine code</dt>
          <dd className="mono">{lic?.machineCode}</dd>
          <dt>License</dt>
          <dd>
            {lic?.devUnlocked
              ? 'Development (not activated)'
              : lic?.license
                ? `${lic.license.shopName} (${lic.license.shopId}) · ${lic.license.expiresAt ? `until ${lic.license.expiresAt}` : 'no end date'}`
                : ''}
          </dd>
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
  return (
    <div className="form-grid">
      <ReminderSettings />
      <section className="card">
        <h2>Screen</h2>
        <label className="check">
          <input type="checkbox" checked={show} onChange={(e) => setShowShortcutLabels(e.target.checked)} /> Show keyboard shortcuts on screen
        </label>
        <p className="muted small">
          Off: buttons show no key labels and there is no key bar at the bottom. The keys still work; hold the mouse over a button to see its key.
          This is set for this computer only.
        </p>
      </section>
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
