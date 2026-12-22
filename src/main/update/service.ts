// Auto-update from the public GitHub releases (electron-updater). Quiet: no popups, no
// errors shown when offline. Before an update installs, the database gets a safety copy.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, net } from 'electron';
import electronUpdater from 'electron-updater';
import type { Db } from '../../db/open';
import { safetyCopyOpen } from './safety';
import { CHECK_EVERY_MS, dueForCheck, initialUpdateState, notesForVersion, updateReducer, type UpdateEvent, type UpdateState } from './state';

const { autoUpdater } = electronUpdater;

export interface UpdateServiceOptions {
  getDb: () => Db | null;
  safetyDir: () => string;
  onChange: () => void;
  log: (m: string) => void;
}

export class UpdateService {
  private state: UpdateState;
  private timer: ReturnType<typeof setInterval> | null = null;
  private quitCopyDone = false;

  constructor(private readonly o: UpdateServiceOptions) {
    // Updates only work in the installed app (not when running from source).
    this.state = initialUpdateState(app.getVersion(), app.isPackaged);
  }

  private dispatch(e: UpdateEvent) {
    this.state = updateReducer(this.state, e);
    this.o.onChange();
  }

  status(): UpdateState & { currentNotes: string | null } {
    return { ...this.state, currentNotes: this.currentNotes() };
  }

  /** Release notes of the running version, from the CHANGELOG.md packed with the app. */
  private currentNotes(): string | null {
    try {
      return notesForVersion(readFileSync(join(app.getAppPath(), 'CHANGELOG.md'), 'utf8'), app.getVersion());
    } catch {
      return null;
    }
  }

  /** Call after the lock check, when the shop is open. */
  start(): void {
    if (this.state.phase === 'disabled' || this.timer) return;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.logger = { info: (m: unknown) => this.o.log(String(m)), warn: (m: unknown) => this.o.log(String(m)), error: (m: unknown) => this.o.log(String(m)), debug: () => undefined };
    autoUpdater.on('checking-for-update', () => this.dispatch({ type: 'check-start', at: new Date().toISOString() }));
    autoUpdater.on('update-not-available', () => this.dispatch({ type: 'not-available', at: new Date().toISOString() }));
    autoUpdater.on('update-available', (i) => this.dispatch({ type: 'available', version: i.version }));
    autoUpdater.on('download-progress', (p) => this.dispatch({ type: 'progress', percent: p.percent }));
    autoUpdater.on('update-downloaded', (i) => {
      const notes = typeof i.releaseNotes === 'string' ? i.releaseNotes.replace(/<[^>]+>/g, '').trim() : null;
      this.dispatch({ type: 'downloaded', version: i.version, notes });
      void this.safetyCopy(); // a first copy right away; another one just before installing
    });
    autoUpdater.on('error', (err) => this.dispatch({ type: 'error', message: err?.message ?? String(err) }));
    void this.check();
    this.timer = setInterval(() => {
      if (dueForCheck(this.state.lastCheckAt, new Date(), CHECK_EVERY_MS)) void this.check();
    }, 15 * 60 * 1000);
    // Installing when the app closes: the safety copy first.
    app.on('before-quit', (e) => {
      if (this.state.phase !== 'ready' || this.quitCopyDone) return;
      e.preventDefault();
      this.safetyCopy().finally(() => {
        this.quitCopyDone = true;
        app.quit();
      });
    });
  }

  /** Checks now (the Settings button, or on schedule). Offline: no check, no error popup. */
  async check(): Promise<UpdateState> {
    if (this.state.phase === 'disabled') return this.state;
    if (!net.isOnline()) {
      this.dispatch({ type: 'offline', at: new Date().toISOString() });
      return this.state;
    }
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      this.dispatch({ type: 'error', message: (err as Error).message });
    }
    return this.state;
  }

  private async safetyCopy(): Promise<void> {
    const db = this.o.getDb();
    if (!db) return;
    try {
      const p = await safetyCopyOpen(db, this.o.safetyDir(), app.getVersion());
      this.o.log(`Safety copy before update: ${p}`);
    } catch (err) {
      this.o.log(`Safety copy failed: ${(err as Error).message}`);
    }
  }

  /** "Restart now": safety copy, then install and start the new version. */
  async restartNow(): Promise<void> {
    if (this.state.phase !== 'ready') return;
    await this.safetyCopy();
    this.quitCopyDone = true;
    for (const w of BrowserWindow.getAllWindows()) w.removeAllListeners('close');
    autoUpdater.quitAndInstall(true, true);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
