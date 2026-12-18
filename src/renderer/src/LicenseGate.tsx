import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { COMPANY } from '../../shared/brand';
import type { LicenseView } from '../../shared/ipc';
import logo from './assets/logo-light.png';
import { Kbd } from './shortcut-labels';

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

  if (!status) return <div className="loading">Starting…</div>;
  if (!status.unlocked) return <LockScreen status={status} onActivated={(s) => { setStatus(s); window.shop.problem().then(setProblem); }} />;
  if (problem) return <ProblemScreen text={problem} />;
  return (
    <div className="app-frame">
      <LicenseBanner status={status} />
      <div className="app-main">{children}</div>
    </div>
  );
}

const TITLES: Record<string, string> = {
  'no-key': 'This computer is not activated',
  'bad-key': 'This computer is not activated',
  'wrong-machine': 'This computer is not activated',
  expired: 'This license has expired',
  revoked: 'This license was turned off, call ArsalSoft',
};

export function LockScreen({ status, onActivated }: { status: LicenseView; onActivated: (s: LicenseView) => void }) {
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => keyRef.current?.focus(), []);

  const activate = async () => {
    if (busy || !key.trim()) return;
    setBusy(true);
    const r = await window.shop.license.activate(key);
    setBusy(false);
    if (r.ok) onActivated(r.status);
    else setError(r.error);
  };
  const copy = async () => {
    await window.shop.license.copyCode();
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const reason = status.reason ?? 'no-key';
  return (
    <div className="lock-screen">
      <div className="lock-card">
        <img className="lock-logo" src={logo} alt={COMPANY} />
        <h1>{TITLES[reason]}</h1>
        {reason === 'wrong-machine' && <p className="muted">The saved activation is for another computer.</p>}
        {reason === 'bad-key' && <p className="muted">The saved activation key is not valid.</p>}
        {reason === 'expired' && status.license?.expiresAt && <p className="muted">It was valid until {status.license.expiresAt}.</p>}
        {status.clockBack && <p className="warn-text">Check the computer's date and time.</p>}

        <div className="lock-code">
          <span>Machine code</span>
          <div className="code-row">
            <code>{status.machineCode}</code>
            <button type="button" className="btn" onClick={copy}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <p className="lock-call">
          {status.phone ? (
            <>
              Call {COMPANY}: <b>{status.phone}</b> and give them this machine code.
            </>
          ) : (
            <>Call {COMPANY} and give them this machine code.</>
          )}
        </p>

        <label className="field">
          <span>Activation key</span>
          <textarea
            ref={keyRef}
            rows={3}
            value={key}
            spellCheck={false}
            placeholder="Paste the activation key here"
            onChange={(e) => {
              setKey(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                activate();
              }
            }}
          />
        </label>
        {error && <p className="lock-error">{error}</p>}
        <button type="button" className="btn btn-primary btn-big" disabled={busy || !key.trim()} onClick={activate}>
          Activate <Kbd>Enter</Kbd>
        </button>
        <p className="muted small">Your shop's data is safe. Nothing is changed or deleted while the app is locked.</p>
        {status.publicKeyIsTest && (
          <p className="lock-test">Test activation key in this build: not for giving to a shop.</p>
        )}
      </div>
    </div>
  );
}

/** The shop data could not be opened (e.g. an update could not change it): nothing else opens. */
function ProblemScreen({ text }: { text: string }) {
  return (
    <div className="lock-screen">
      <div className="lock-card">
        <img className="lock-logo" src={logo} alt={COMPANY} />
        <h1>{text}</h1>
        <p>The shop's data has not been changed. It is kept exactly as it was before the update.</p>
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
  if (status.clockBack) notes.push({ text: "Check the computer's date and time: it is earlier than the app has seen before.", kind: 'warn' });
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
