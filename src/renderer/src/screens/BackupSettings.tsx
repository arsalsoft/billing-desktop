import type { LocalBackupStatus } from '../../../shared/ipc';
import { useEffect, useState } from 'react';
import type { SyncConflictRow } from '../../../shared/ipc';
import { backupDot, useBackupStatus } from '../backup';
import { useUi } from '../ui';
import { DateRange, useDateRange } from '../components/DateRange';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB') : 'never');

export function BackupTab() {
  const ui = useUi();
  const s = useBackupStatus();
  const [busy, setBusy] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<SyncConflictRow[]>([]);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [driveRange, setDriveRange] = useDateRange('drive-download', 'this_month');
  const [driveMsg, setDriveMsg] = useState<string | null>(null);

  useEffect(() => {
    if (s?.conflicts) window.shop.backup.conflicts().then((r) => r.ok && setConflicts(r.value));
  }, [s?.conflicts]);

  const act = async (name: string, fn: () => Promise<{ ok: boolean; error?: string }>, done?: string) => {
    setBusy(name);
    const r = await fn();
    setBusy(null);
    if (!r.ok) ui.toast(r.error ?? 'Something went wrong.', 'error');
    else if (done) ui.toast(done);
  };

  if (!s) return <div className="loading">Loading…</div>;
  const dot = backupDot(s);

  if (s.state === 'testing') {
    return (
      <div className="form-grid">
        <section className="card">
          <h2>Backup</h2>
          <p className="backup-state">
            <span className={`dot dot-${dot.color}`} /> Backup is off while testing.
          </p>
          <p className="muted">The shop's own data is safe and not changed by testing. Its backup goes on by itself when ArsalSoft turns testing off.</p>
        </section>
      </div>
    );
  }

  if (s.state === 'not-configured') {
    return (
      <div className="form-grid">
        <LocalBackupSection />
        <section className="card">
          <h2>Google Drive backup</h2>
          <p className="backup-state">
            <span className={`dot dot-${dot.color}`} /> Backup not set up on this computer, call ArsalSoft.
          </p>
          <p className="muted">The app works normally. Every change is kept and will be sent once backup is set up.</p>
          <p className="muted small">{s.waiting} changes waiting.</p>
        </section>
      </div>
    );
  }

  const initialLeft = s.initialTotal - s.initialSent;
  const pct = s.initialTotal ? Math.floor((s.initialSent / s.initialTotal) * 100) : 100;
  const stateText =
    s.state === 'not-connected' ? 'Not connected'
    : s.state === 'offline' ? 'Offline: changes wait and go when the internet is back'
    : s.state === 'signed-out' ? 'Google sign-in has ended. Connect again.'
    : s.state === 'error' ? `Problem: ${s.lastError ?? ''}`
    : s.state === 'syncing' ? 'Connected, sending…'
    : 'Connected';

  return (
    <div className="form-grid">
      <LocalBackupSection />
      <section className="card">
        <h2>Google Drive backup</h2>
        <p className="backup-state">
          <span className={`dot dot-${dot.color}`} /> {stateText}
        </p>
        {s.email && s.connected && (
          <p>
            Account: <b>{s.email}</b>
          </p>
        )}
        {s.connected && initialLeft > 0 && (
          <div className="progress-block">
            <div className="progress-label">
              First upload of past entries: {s.initialSent.toLocaleString('en-US')} of {s.initialTotal.toLocaleString('en-US')} ({pct}%)
            </div>
            <div className="progress">
              <div style={{ width: `${pct}%` }} />
            </div>
            <p className="muted small">You can keep working meanwhile.</p>
          </div>
        )}
        <dl className="about backup-facts">
          <dt>Last sent</dt>
          <dd>{when(s.lastSentAt)}</dd>
          <dt>Waiting</dt>
          <dd>{s.waiting.toLocaleString('en-US')} changes{s.daySheetsWaiting ? ` · ${s.daySheetsWaiting.toLocaleString('en-US')} for day sheets` : ''}</dd>
          <dt>Last read</dt>
          <dd>{when(s.lastReadAt)}</dd>
          <dt>Conflicts</dt>
          <dd>{s.conflicts}</dd>
        </dl>
        <div className="row-buttons">
          {!s.connected || s.state === 'signed-out' ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!!busy}
              onClick={() => act('connect', () => window.shop.backup.connect(), 'Google Drive connected')}
            >
              {busy === 'connect' ? 'Waiting for the browser…' : 'Connect Google Drive'}
            </button>
          ) : (
            <>
              <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => act('send', () => window.shop.backup.sendNow())}>
                {busy === 'send' ? 'Sending…' : 'Send now'}
              </button>
              <button type="button" className="btn" disabled={!s.folderId} onClick={() => act('open', () => window.shop.backup.openFolder())}>
                Open Drive folder
              </button>
              <button
                type="button"
                className="btn btn-danger-outline"
                disabled={!!busy}
                onClick={async () => {
                  const ok = await ui.confirm('Disconnect Google Drive?', {
                    yes: 'Disconnect',
                    danger: true,
                    body: <p>Sending stops. Everything on this computer stays. Files already in Drive stay there.</p>,
                  });
                  if (ok) act('disconnect', () => window.shop.backup.disconnect(), 'Google Drive disconnected');
                }}
              >
                Disconnect
              </button>
            </>
          )}
        </div>
        {busy === 'connect' && <p className="muted small">Sign in in the browser window that opened, then come back here.</p>}
      </section>
      <section className="card">
        <h2>This computer</h2>
        {editingName === null ? (
          <p className="row">
            <span>
              Name in Drive: <b>{s.deviceName ?? 'Shop laptop'}</b>
            </span>
            <button type="button" className="btn btn-small" onClick={() => setEditingName(s.deviceName ?? 'Shop laptop')}>
              Edit
            </button>
          </p>
        ) : (
          <div className="row">
            <input value={editingName} onChange={(e) => setEditingName(e.target.value)} autoFocus aria-label="Name of this computer" />
            <button
              type="button"
              className="btn btn-primary btn-small"
              onClick={async () => {
                const r = await window.shop.backup.setDeviceName(editingName);
                if (!r.ok) return ui.toast(r.error, 'error');
                setEditingName(null);
                ui.toast('Name saved; it goes to Drive with the next send');
              }}
            >
              Save
            </button>
            <button type="button" className="btn btn-small" onClick={() => setEditingName(null)}>
              Cancel
            </button>
          </div>
        )}
        <h2>Download from Google Drive</h2>
        <p className="muted small">The day sheets this computer made in Drive, for these dates, joined into one Excel file.</p>
        <div className="row">
          <DateRange value={driveRange} onChange={setDriveRange} />
          <button
            type="button"
            className="btn"
            disabled={!!busy}
            onClick={async () => {
              setBusy('drive');
              setDriveMsg(null);
              const r = await window.shop.backup.downloadFromDrive(driveRange.from, driveRange.to);
              setBusy(null);
              if (!r.ok) {
                setDriveMsg(r.error);
                return;
              }
              const v = r.value;
              ui.toast(`Saved ${v.days.length} day sheets from Drive`, 'ok', { label: 'Open folder', run: () => void window.shop.download.showFile(v.path) });
              if (v.missing.length) setDriveMsg(`Not found in Drive any more: ${v.missing.join(', ')}.`);
            }}
          >
            {busy === 'drive' ? 'Downloading…' : 'Download Excel from Drive'}
          </button>
          <button type="button" className="btn" disabled={!s.folderId} onClick={() => act('open', () => window.shop.backup.openFolder())}>
            Open Drive folder
          </button>
        </div>
        {driveMsg && (
          <p className="warn-text">
            {driveMsg}{' '}
            <button type="button" className="btn btn-link" onClick={() => ui.go({ name: 'records' })}>
              Download from this computer instead (Records)
            </button>
          </p>
        )}
        <h2>What is in Drive</h2>
        <ul className="plain">
          <li>A folder for the shop with a sync log other devices read.</li>
          <li>A spreadsheet for every day with that day's bills, payments, items and parties.</li>
          <li>Only files this app made are touched.</li>
        </ul>
        {conflicts.length > 0 && (
          <>
            <h2>Conflicts</h2>
            <p className="muted small">The same entry was changed on two devices. The newer change was kept; the other is saved here.</p>
            <table className="list">
              <thead>
                <tr>
                  <th>When</th>
                  <th>What</th>
                  <th>Kept from</th>
                  <th>Other change from</th>
                </tr>
              </thead>
              <tbody>
                {conflicts.map((c) => (
                  <tr key={c.id} title={c.lostPayload}>
                    <td>{when(c.createdAt)}</td>
                    <td>{c.tableName}</td>
                    <td className="mono small">
                      {c.keptDeviceId?.slice(0, 8)} v{c.keptVersion}
                    </td>
                    <td className="mono small">
                      {c.lostDeviceId?.slice(0, 8)} v{c.lostVersion}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
    </div>
  );
}

/** The second backup: every day a copy in a folder or on a USB drive, the last 30 days kept. */
export function LocalBackupSection() {
  const ui = useUi();
  const [st, setSt] = useState<LocalBackupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const load = () => window.shop.localBackup.status().then(setSt);
    load();
    return window.shop.localBackup.onChanged(load);
  }, []);
  const choose = async () => setSt(await window.shop.localBackup.chooseFolder());
  const now = async () => {
    setBusy(true);
    const r = await window.shop.localBackup.now();
    setBusy(false);
    setSt(r);
    if (r?.lastError) ui.toast(r.lastError, 'error');
    else ui.toast('Backup made');
  };
  const restore = async (name: string, day: string) => {
    const first = await ui.confirm(`Restore the backup of ${day.split('-').reverse().join('/')}?`, {
      danger: true,
      yes: 'Yes, restore',
      body: <p>Everything entered after that backup will be gone from this computer. The data as it is now is kept in the safety folder first.</p>,
    });
    if (!first) return;
    const second = await ui.confirm('Are you sure?', {
      danger: true,
      yes: 'Restore now',
      body: <p>Last question: the app replaces its data with the backup of {day.split('-').reverse().join('/')} and starts again.</p>,
    });
    if (!second) return;
    const r = await window.shop.localBackup.restore(name);
    if (!r.ok) {
      ui.toast(r.error, 'error');
      return;
    }
    ui.toast('Backup restored. The data as it was is kept in the safety folder.');
    setTimeout(() => window.location.reload(), 1500);
  };
  if (!st) return null;
  const last = st.files[0];
  return (
    <section className="card">
      <h2>Second backup (folder or USB)</h2>
      <p className="muted small">
        Every day, at the first start and when the app closes (and after closing the day), a full copy of the data goes to this folder. The
        last {st.keepDays} days are kept.
      </p>
      <dl className="kv-list">
        <dt>Folder</dt>
        <dd className={st.folder ? 'mono' : ''}>{st.folder ?? 'No folder chosen yet.'}</dd>
        <dt>Last local backup</dt>
        <dd>{st.lastAt ? new Date(st.lastAt).toLocaleString('en-GB') : 'No local backup yet.'}</dd>
        <dt>Backups kept</dt>
        <dd>{st.files.length}</dd>
      </dl>
      {st.lastError && <p className="warn-text">{st.lastError}</p>}
      {st.folder && !st.folderFound && <p className="warn-text">The folder is not there now (is the USB drive plugged in?).</p>}
      <div className="row">
        <button type="button" className="btn" onClick={choose}>
          Choose folder
        </button>
        <button type="button" className="btn btn-primary" disabled={!st.folder || busy} onClick={now}>
          {busy ? 'Backing up…' : 'Back up now'}
        </button>
      </div>
      {st.files.length > 0 && (
        <table className="list">
          <tbody>
            {st.files.slice(0, 10).map((f) => (
              <tr key={f.name}>
                <td>{f.day.split('-').reverse().join('/')}</td>
                <td className="c-num">{(f.sizeBytes / 1024 / 1024).toFixed(1)} MB</td>
                <td className="c-act">
                  <button type="button" className="btn btn-small" onClick={() => restore(f.name, f.day)}>
                    Restore…
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {last && <p className="muted small">Newest: {last.name}</p>}
    </section>
  );
}
