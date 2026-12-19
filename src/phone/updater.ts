// Phone updates: the generic update APK on the latest GitHub release (no shop data in it).
// On start and every 4 hours: read android-latest.json; if newer, download in the background,
// check its SHA-512, then offer "Install". Android's installer asks the user to tap Install once.
// Never while a bill is being typed. Same package id and signing key as the shop APK, so the
// stored pass and the shop data stay.
import type { UpdateView } from '../shared/ipc';

export const RELEASES = 'https://github.com/arsalsoft/billing-desktop/releases';
export const ANDROID_LATEST_URL = `${RELEASES}/latest/download/android-latest.json`;
export const UPDATE_EVERY_MS = 4 * 60 * 60 * 1000;
export const UPDATE_APK = /^ArsalSoft-Billing-android-(\d+\.\d+\.\d+)\.apk$/;

export interface AndroidLatest {
  version: string;
  file: string;
  /** SHA-512 of the APK, base64 (as electron-builder writes it for the desktop). */
  sha512: string;
  size: number;
  notes: string | null;
}

/** android-latest.json when it is well formed (and names the generic APK of that version). */
export function parseLatest(text: string): AndroidLatest | null {
  let o: Partial<AndroidLatest>;
  try {
    o = JSON.parse(text) as Partial<AndroidLatest>;
  } catch {
    return null;
  }
  if (!o || typeof o.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(o.version)) return null;
  const m = typeof o.file === 'string' ? UPDATE_APK.exec(o.file) : null;
  if (!m || m[1] !== o.version) return null;
  if (typeof o.sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(o.sha512)) return null;
  if (typeof o.size !== 'number' || !Number.isInteger(o.size) || o.size <= 0) return null;
  return { version: o.version, file: o.file!, sha512: o.sha512, size: o.size, notes: typeof o.notes === 'string' ? o.notes : null };
}

/** -1, 0, 1 for x.y.z versions. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1;
  }
  return 0;
}

export const isNewer = (latest: AndroidLatest, current: string) => compareVersions(latest.version, current) > 0;

export const downloadUrl = (l: AndroidLatest) => `${RELEASES}/download/v${l.version}/${l.file}`;

/** The downloaded file is exactly the published one. */
export function downloadMatches(l: AndroidLatest, got: { sha512: string; size: number }): boolean {
  return got.size === l.size && got.sha512.trim() === l.sha512;
}

/** "Install" is only started with no unsaved bill or form open. */
export function mayInstall(unsavedWork: boolean): { ok: true } | { ok: false; message: string } {
  return unsavedWork ? { ok: false, message: 'Save or close the open bill first, then tap Install.' } : { ok: true };
}

/** What the phone needs from Android (src/phone/native.ts) and the network. */
export interface UpdaterDeps {
  currentVersion: string;
  fetchText(url: string): Promise<{ ok: boolean; status: number; text: string }>;
  download(url: string, fileName: string): Promise<{ path: string; sha512: string; size: number }>;
  install(path: string): Promise<{ started: boolean; needsPermission: boolean }>;
  unsavedWork(): boolean;
  /** Off in the web build (screenshots) and in development. */
  enabled: boolean;
  now?: () => Date;
}

export class PhoneUpdater {
  private view: UpdateView;
  private ready: { latest: AndroidLatest; path: string } | null = null;
  private listeners = new Set<() => void>();
  private busy: Promise<UpdateView> | null = null;

  constructor(private readonly d: UpdaterDeps) {
    this.view = {
      phase: d.enabled ? 'idle' : 'disabled',
      currentVersion: d.currentVersion,
      availableVersion: null,
      progressPercent: null,
      lastCheckAt: null,
      lastError: null,
      newNotes: null,
      currentNotes: null,
    };
  }

  status(): UpdateView {
    return { ...this.view };
  }

  onChanged(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private set(patch: Partial<UpdateView>) {
    this.view = { ...this.view, ...patch };
    for (const l of this.listeners) l();
  }

  /** Checks now (one at a time); a found update is downloaded and checked before it is offered. */
  check(): Promise<UpdateView> {
    if (!this.d.enabled) return Promise.resolve(this.status());
    if (this.ready) return Promise.resolve(this.status());
    this.busy ??= this.run().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  private async run(): Promise<UpdateView> {
    const at = (this.d.now?.() ?? new Date()).toISOString();
    this.set({ phase: 'checking', lastError: null });
    try {
      const r = await this.d.fetchText(`${ANDROID_LATEST_URL}?t=${Date.now()}`);
      if (!r.ok) throw new Error(r.status === 404 ? 'No phone update published yet.' : `Update check failed (${r.status}).`);
      const latest = parseLatest(r.text);
      if (!latest) throw new Error('The update information could not be read.');
      if (!isNewer(latest, this.d.currentVersion)) {
        this.set({ phase: 'idle', lastCheckAt: at, availableVersion: null });
        return this.status();
      }
      this.set({ phase: 'downloading', availableVersion: latest.version, newNotes: latest.notes, progressPercent: null });
      const got = await this.d.download(downloadUrl(latest), latest.file);
      if (!downloadMatches(latest, got)) throw new Error('The downloaded update was not complete. It will be fetched again later.');
      this.ready = { latest, path: got.path };
      this.set({ phase: 'ready', lastCheckAt: at });
    } catch (err) {
      const offline = err instanceof TypeError;
      this.set({ phase: 'idle', lastCheckAt: at, lastError: offline ? 'No internet.' : (err as Error).message });
    }
    return this.status();
  }

  /** "Install": opens Android's installer (never with an open bill). A reason it did not is shown on the banner. */
  async install(): Promise<{ ok: true } | { ok: false; message: string }> {
    const r = await this.tryInstall();
    this.set({ lastError: r.ok ? null : r.message });
    return r;
  }

  private async tryInstall(): Promise<{ ok: true } | { ok: false; message: string }> {
    if (!this.ready) return { ok: false, message: 'No update is ready.' };
    const may = mayInstall(this.d.unsavedWork());
    if (!may.ok) return may;
    const r = await this.d.install(this.ready.path);
    if (r.needsPermission) return { ok: false, message: 'Allow "Install unknown apps" for ArsalSoft Billing in the screen that opened, then tap Install again.' };
    return r.started ? { ok: true } : { ok: false, message: 'The installer did not open. Try again.' };
  }
}
