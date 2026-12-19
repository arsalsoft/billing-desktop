import { useEffect, useState } from 'react';
import type { UpdateView } from '../../shared/ipc';
import { useUi } from './ui';
import { IS_PHONE } from './platform';

export function useUpdateStatus(): UpdateView | null {
  const [s, setS] = useState<UpdateView | null>(null);
  useEffect(() => {
    const load = () => window.shop.update.status().then(setS);
    load();
    return window.shop.update.onChanged(load);
  }, []);
  return s;
}

/** "Update ready": shown only when downloaded. Restart never cuts into a bill being typed. */
export function UpdateBanner() {
  const ui = useUi();
  const s = useUpdateStatus();
  if (!s || s.phase !== 'ready') return null;
  const restart = () => {
    if (ui.hasUnsavedWork()) {
      ui.toast('Save or close the open bill first; the update can also finish when you close the app.', 'warn');
      return;
    }
    void window.shop.update.restart();
  };
  if (IS_PHONE) {
    return (
      <div className="update-banner" role="status">
        Update ready (version {s.availableVersion}).
        <button type="button" className="btn btn-small btn-primary" onClick={restart}>
          Install
        </button>
        {s.lastError && <span className="muted small">{s.lastError}</span>}
      </div>
    );
  }
  return (
    <div className="update-banner" role="status">
      Update ready (version {s.availableVersion}): restart to finish.
      <button type="button" className="btn btn-small btn-primary" onClick={restart}>
        Restart now
      </button>
      <span className="muted small">Or it installs when the app is closed.</span>
    </div>
  );
}

/** Settings > About: version, check button, last check, release notes. */
export function UpdatesAbout() {
  const s = useUpdateStatus();
  const [checking, setChecking] = useState(false);
  if (!s) return null;
  const phaseText =
    s.phase === 'disabled' ? 'Updates work in the installed app.'
    : s.phase === 'checking' ? 'Checking…'
    : s.phase === 'downloading' ? `Downloading version ${s.availableVersion}${s.progressPercent !== null ? ` (${s.progressPercent}%)` : ''}…`
    : s.phase === 'ready' ? (IS_PHONE ? `Version ${s.availableVersion} is ready: tap Install at the top.` : `Version ${s.availableVersion} is ready: restart to finish.`)
    : 'Up to date.';
  return (
    <>
      <h2>Updates</h2>
      <dl className="about">
        <dt>Version</dt>
        <dd>{s.currentVersion}</dd>
        <dt>Status</dt>
        <dd>{phaseText}</dd>
        <dt>Last check</dt>
        <dd>{s.lastCheckAt ? new Date(s.lastCheckAt).toLocaleString('en-GB') : 'not yet'}{s.lastError ? ` · ${s.lastError}` : ''}</dd>
      </dl>
      <div>
        <button
          type="button"
          className="btn btn-small"
          disabled={checking || s.phase === 'disabled'}
          onClick={async () => {
            setChecking(true);
            await window.shop.update.check();
            setChecking(false);
          }}
        >
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
      </div>
      {s.currentNotes && (
        <>
          <h2>What is new in {s.currentVersion}</h2>
          <pre className="release-notes">{s.currentNotes}</pre>
        </>
      )}
    </>
  );
}
