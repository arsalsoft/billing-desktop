import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { COMPANY } from '../../shared/brand';
import type { LicenseView } from '../../shared/ipc';
import { anyUnsavedWork } from './ui';
import { saleTabs } from './sale-tabs';
import { IS_PHONE } from './platform';
import logo from './assets/logo-light.png';


/** Shows the lock screen until this computer is activated; then the app. */
export function LicenseGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<LicenseView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => {
    window.shop.license.status().then((s) => {
      setStatus(s);
      if (s.unlocked) window.shop.problem().then(setProblem);
    });
  }, []);
  useEffect(() => {
    load();
    return window.shop.license.onChanged(load);
  }, [load]);
  // Turned off while open: lock as soon as no bill or form has unsaved changes.
  useEffect(() => {
    if (!status?.lockPending) return;
    const t = setInterval(() => {
      if (!anyUnsavedWork()) window.shop.license.lockNow().then(setStatus);
    }, 1500);
    return () => clearInterval(t);
  }, [status?.lockPending]);

  // ArsalSoft switched the shop between testing and its own data: change over as soon as no bill or
  // form has unsaved changes. Nothing can be typed meanwhile (switching shows no screen).
  const [switching, setSwitching] = useState(false);
  useEffect(() => {
    if (!status?.modePending) return;
    let busy = false;
    const tryNow = () => {
      if (busy || anyUnsavedWork()) return;
      busy = true;
      setSwitching(true);
      saleTabs.reset();
      window.shop.license
        .switchMode()
        .then(async (s) => {
          setProblem(await window.shop.problem());
          setStatus(s);
        })
        .finally(() => {
          busy = false;
          setSwitching(false);
        });
    };
    tryNow();
    const t = setInterval(tryNow, 1500);
    return () => clearInterval(t);
  }, [status?.modePending]);

  if (!status || switching) return <div className="loading">Starting…</div>;
  if (!status.unlocked && !status.lockPending) return <LockScreen status={status} onChange={(s) => { setStatus(s); if (s.unlocked) window.shop.problem().then(setProblem); }} />;
  if (problem) return <ProblemScreen text={problem} testing={status.mode === 'testing'} />;
  return (
    <div className="app-frame">
      {status.lockPending && (
        <div className="license-banner">
          <div className="banner banner-warn">This shop's licence is turned off. Save or close the open bill; the app then locks. Call ArsalSoft.</div>
        </div>
      )}
      {status.modePending && (
        <div className="license-banner">
          <div className="banner banner-warn">
            {status.modePending === 'testing'
              ? 'ArsalSoft is turning testing on. Save or close the open bill; the app then changes over.'
              : "ArsalSoft is turning testing off. Save or close the open bill; the app then opens the shop's own data."}
          </div>
        </div>
      )}
      {status.mode === 'testing' && (
        <div className="license-banner">
          <div className="banner banner-testing">TESTING: for practice only. Nothing entered now is saved in the shop's own data.</div>
        </div>
      )}
      <LicenseBanner status={status} />
      {/* a new key: every screen starts again on the other data */}
      <div className="app-main" key={status.mode ?? 'live'}>
        {children}
      </div>
    </div>
  );
}

const TITLES: Record<string, string> = {
  blocked: "This shop's licence is turned off. Call ArsalSoft.",
  'not-allowed': 'Call ArsalSoft to turn this computer on',
  'unknown-shop': 'Call ArsalSoft to turn this computer on',
  'connect-once': 'Connect to the internet once to turn on ArsalSoft Billing',
  'no-key': 'Connect to the internet once to turn on ArsalSoft Billing',
  'bad-key': 'Call ArsalSoft to turn this computer on',
  'wrong-machine': 'Call ArsalSoft to turn this computer on',
  expired: 'Call ArsalSoft to turn this computer on',
  revoked: "This shop's licence is turned off. Call ArsalSoft.",
};

/**
 * Locked. Nothing is typed but, once, the shop code: ArsalSoft turns computers on and off from
 * its side, and the app unlocks by itself at its next check (or "Check again").
 */
export function LockScreen({ status, onChange }: { status: LicenseView; onChange: (s: LicenseView) => void }) {
  const [code, setCode] = useState(status.shopId ?? '');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);

  const checkAgain = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const s = await window.shop.license.checkNow();
    setBusy(false);
    setChecked(true);
    onChange(s);
  };
  const saveCode = async () => {
    if (busy || !code.trim()) return;
    setBusy(true);
    const r = await window.shop.license.setShopCode(code);
    setBusy(false);
    setChecked(true);
    if (!r.ok) setError(r.error);
    onChange(r.status);
  };
  const copy = async () => {
    await window.shop.license.copyCode();
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const reason = status.reason ?? 'connect-once';
  // The phone's shop code comes with the app: nothing to type, no machine code.
  const askCode = !IS_PHONE && (reason === 'unknown-shop' || reason === 'connect-once' || !status.shopId);
  const thing = IS_PHONE ? 'phone' : 'computer';
  return (
    <div className="lock-screen">
      <div className="lock-card">
        <img className="lock-logo" src={logo} alt={COMPANY} />
        <h1>{(TITLES[reason] ?? TITLES['not-allowed']).replace('this computer', `this ${thing}`)}</h1>
        {reason === 'connect-once' && <p className="muted">After that the app works without internet too.</p>}
        {reason === 'not-allowed' && <p className="muted">This {thing} is not yet on {status.shopName ?? status.shopId}'s list. It opens by itself once ArsalSoft adds it.</p>}
        {reason === 'unknown-shop' && <p className="muted">ArsalSoft's list has no shop with this shop code for this {thing}.</p>}

        <div className="lock-code">
          {!IS_PHONE && (
            <>
              <span>Machine code</span>
              <div className="code-row">
                <code>{status.machineCode}</code>
                <button type="button" className="btn" onClick={copy}>
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </>
          )}
          {status.shopId && (
            <>
              <span>Shop code</span>
              <div className="code-row">
                <code>{status.shopId}</code>
              </div>
            </>
          )}
        </div>

        <p className="lock-call">
          Call {COMPANY}{status.phone ? <>: <b>{status.phone}</b></> : null} and give them {IS_PHONE ? 'this shop code' : status.shopId ? 'these codes' : 'this machine code'}.
        </p>

        {askCode && (
          <label className="field">
            <span>Shop code (from ArsalSoft, typed once)</span>
            <span className="code-row">
              <input value={code} spellCheck={false} placeholder="e.g. shop01" onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveCode()} />
              <button type="button" className="btn" disabled={busy || !code.trim()} onClick={saveCode}>
                Save
              </button>
            </span>
          </label>
        )}
        {error && <p className="lock-error">{error}</p>}
        <button type="button" className="btn btn-primary btn-big" disabled={busy} onClick={checkAgain} autoFocus>
          {busy ? 'Checking…' : 'Check again'}
        </button>
        {checked && !busy && !status.unlocked && (
          <p className="muted small">
            {status.listCheckedAt ? `Checked ${new Date(status.listCheckedAt).toLocaleString('en-GB')}.` : 'Could not reach ArsalSoft: is the internet on?'}
          </p>
        )}
        <p className="muted small">Your shop's data is safe. Nothing is changed or deleted while the app is locked.</p>
        {status.publicKeyIsTest && <p className="lock-test">Test key in this build: not for giving to a shop.</p>}
      </div>
    </div>
  );
}

/** The shop data could not be opened (e.g. an update could not change it): nothing else opens. */
function ProblemScreen({ text, testing }: { text: string; testing: boolean }) {
  return (
    <div className="lock-screen">
      <div className="lock-card">
        <img className="lock-logo" src={logo} alt={COMPANY} />
        <h1>{text}</h1>
        <p>{testing ? "The shop's own data has not been changed." : "The shop's data has not been changed. It is kept exactly as it was before the update."}</p>
        <p className="muted small">Saving and backup are stopped until ArsalSoft has looked at it.</p>
      </div>
    </div>
  );
}

/** Thin notices above the app while it is unlocked. */
function LicenseBanner({ status }: { status: LicenseView }) {
  const notes: { text: string; kind: 'warn' | 'info' }[] = [];
  if (status.devUnlocked) notes.push({ text: 'Development: activation skipped (ARSALSOFT_DEV_UNLOCK).', kind: 'info' });
  if (status.expiresInDays !== null) {
    notes.push({
      text:
        status.expiresInDays === 0
          ? 'This license ends today. Call ArsalSoft to renew it.'
          : `This license ends in ${status.expiresInDays} day${status.expiresInDays === 1 ? '' : 's'} (${status.license?.expiresAt}). Call ArsalSoft to renew it.`,
      kind: 'warn',
    });
  }
  if (status.clockBack && status.source !== 'list') notes.push({ text: "Check the computer's date and time: it is earlier than the app has seen before.", kind: 'warn' });
  if (!notes.length) return null;
  return (
    <div className="license-banner">
      {notes.map((n) => (
        <div key={n.text} className={`banner banner-${n.kind}`}>
          {n.text}
        </div>
      ))}
    </div>
  );
}
