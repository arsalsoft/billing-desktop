// Backup status for the screen: loaded once, then updated when the main process says so.
import { useEffect, useState } from 'react';
import type { BackupStatus } from '../../shared/ipc';

export function useBackupStatus(): BackupStatus | null {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      window.shop.backup.status().then((r) => {
        if (live && r.ok) setStatus(r.value);
      });
    load();
    const off = window.shop.backup.onChanged(load);
    // Back online: send what waited. Offline: show it now.
    const online = () => {
      void window.shop.backup.online();
      load();
    };
    window.addEventListener('online', online);
    window.addEventListener('offline', load);
    const t = setInterval(load, 10_000);
    return () => {
      live = false;
      off();
      window.removeEventListener('online', online);
      window.removeEventListener('offline', load);
      clearInterval(t);
    };
  }, []);
  return status;
}

/** green synced, amber waiting, red problem, grey not set up. */
export function backupDot(s: BackupStatus | null): { color: 'green' | 'amber' | 'red' | 'grey'; text: string } {
  if (!s || s.state === 'not-configured') return { color: 'grey', text: 'Backup not set up' };
  if (s.state === 'testing') return { color: 'grey', text: 'Testing: not backed up' };
  if (s.state === 'not-connected') return { color: 'grey', text: 'Google Drive not connected' };
  if (s.state === 'error' || s.state === 'signed-out') return { color: 'red', text: s.state === 'signed-out' ? 'Connect Google Drive again' : 'Backup problem' };
  if (s.state === 'offline') return { color: 'amber', text: `Offline: ${s.waiting} waiting` };
  if (s.waiting > 0 || s.daySheetsWaiting > 0 || s.state === 'syncing') return { color: 'amber', text: s.waiting > 0 ? `${s.waiting} waiting` : 'Sending…' };
  return { color: 'green', text: 'Backed up' };
}
