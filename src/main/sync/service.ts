// Electron side of Google Drive backup: client file, sign-in, encrypted token, engine.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeStorage, shell } from 'electron';
import type { DataService } from '../../db/data-service';
import type { Db } from '../../db/open';
import type { BackupStatus, SyncConflictRow } from '../../shared/ipc';
import { SyncEngine } from './engine';
import { GOOGLE_ENDPOINTS, GoogleApi, endpointsAt, type Endpoints, type FetchLike } from './google-api';
import { DriveLayout } from './layout';
import { authUrl, emailFromIdToken, exchangeCode, makePkce, parseClientConfig, startLoopback, TokenManager, type ClientConfig } from './oauth';
import { SyncStore } from './sync-store';
import { downloadDaySheets, DriveDownloadError } from './drive-download';
import { saveDownload } from '../downloads/service';
import { rangeForFileName } from '../../shared/date-presets';
import { buildPhonePass } from '../../shared/phone-pass';

const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const realFetch: FetchLike = (url, init) => fetch(url, init);

export interface BackupServiceOptions {
  db: Db;
  ds: DataService;
  userData: string;
  isPackaged: boolean;
  env: NodeJS.ProcessEnv;
  shopName: () => string;
  onStatus: () => void;
  log?: (m: string) => void;
}

export class BackupService {
  private engine: SyncEngine | null = null;
  private api: GoogleApi | null = null;
  private readonly store: SyncStore;
  private readonly endpoints: Endpoints;
  /** Running from source with the fake Google server (scripts): plain token file, no real browser. */
  private readonly devFake: boolean;
  private stopListening: (() => void) | null = null;
  private connecting = false;

  constructor(private readonly o: BackupServiceOptions) {
    this.store = new SyncStore(o.db);
    const devBase = !o.isPackaged ? o.env.ARSALSOFT_DEV_GOOGLE_BASE : undefined;
    this.devFake = !!devBase;
    this.endpoints = devBase ? endpointsAt(devBase) : GOOGLE_ENDPOINTS;
  }

  private get log() {
    return this.o.log ?? (() => undefined);
  }

  // ----------------------------------------------------------- client file

  clientPath(): string {
    return this.o.env.ARSALSOFT_GOOGLE_CLIENT || join(this.o.userData, 'google-client.json');
  }

  private client(): ClientConfig | null {
    try {
      return parseClientConfig(readFileSync(this.clientPath(), 'utf8'));
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------- token (encrypted)

  private tokenFile() {
    return join(this.o.userData, 'google-token.bin');
  }

  private readToken(): { refreshToken: string; email: string | null } | null {
    if (!existsSync(this.tokenFile())) return null;
    try {
      const raw = readFileSync(this.tokenFile());
      const text = this.devFake ? raw.toString('utf8') : safeStorage.decryptString(raw);
      const t = JSON.parse(text) as { refreshToken?: string; email?: string | null };
      return t.refreshToken ? { refreshToken: t.refreshToken, email: t.email ?? null } : null;
    } catch {
      this.log('Stored Google sign-in could not be read; connect again.');
      return null;
    }
  }

  private writeToken(refreshToken: string, email: string | null): void {
    const text = JSON.stringify({ refreshToken, email });
    if (this.devFake) {
      writeFileSync(this.tokenFile(), text, { mode: 0o600 });
      return;
    }
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot store the Google sign-in safely.');
    writeFileSync(this.tokenFile(), safeStorage.encryptString(text), { mode: 0o600 });
  }

  // ----------------------------------------------------------------- engine

  /** Starts syncing if this computer is set up and signed in. Safe to call more than once. */
  start(): void {
    if (this.engine) return;
    const client = this.client();
    const token = this.readToken();
    if (!client || !token) return;
    const tokens = new TokenManager({ fetch: realFetch, endpoints: this.endpoints, client, refreshToken: token.refreshToken });
    const api = new GoogleApi({ endpoints: this.endpoints, tokens });
    this.api = api;
    const layout = new DriveLayout(api, this.store, this.o.shopName);
    this.engine = new SyncEngine({
      db: this.o.db, ds: this.o.ds, api, store: this.store, layout, log: this.log, onStatus: this.o.onStatus,
      deviceName: () => this.deviceName(),
    });
    this.stopListening = this.o.ds.onOutboxWrite(() => this.engine?.kick());
    this.engine.start();
    this.o.onStatus();
  }

  private stopEngine(): void {
    this.engine?.stop();
    this.engine = null;
    this.api = null;
    this.stopListening?.();
    this.stopListening = null;
  }

  /** Woke up / back online / "Send now". */
  kick(now = false): Promise<void> | void {
    if (!this.engine) return;
    if (now) return this.engine.syncOnce();
    this.engine.kick(500);
  }

  // ---------------------------------------------------------------- sign-in

  async connect(): Promise<BackupStatus> {
    const client = this.client();
    if (!client) throw new Error('Backup is not set up on this computer. Call ArsalSoft.');
    if (this.connecting) throw new Error('Sign-in is already open in the browser.');
    this.connecting = true;
    const loop = await startLoopback();
    try {
      const { verifier, challenge } = makePkce();
      const state = randomUUID();
      const url = authUrl({ endpoints: this.endpoints, clientId: client.clientId, redirectUri: loop.redirectUri, challenge, state });
      const waiting = loop.waitForCode(state, SIGN_IN_TIMEOUT_MS);
      if (this.devFake) void fetch(url).catch(() => undefined); // the fake signs in at once
      else await shell.openExternal(url);
      const code = await waiting;
      const tokens = await exchangeCode({ fetch: realFetch, endpoints: this.endpoints, client, code, verifier, redirectUri: loop.redirectUri });
      if (!tokens.refresh_token) throw new Error('Google did not give lasting access. Try again.');
      const email = emailFromIdToken(tokens.id_token);
      // A Drive this computer has not written to yet gets the whole history.
      if (!this.store.fileId('root')) {
        this.o.db.prepare(`UPDATE sync_outbox SET sent_at = NULL, day_sheet_at = NULL, attempts = 0, last_error = NULL`).run();
        // and the phones' changes kept here go on its new day sheets too
        this.o.db.prepare(`UPDATE sync_day_queue SET day_sheet_at = NULL`).run();
      }
      this.writeToken(tokens.refresh_token, email);
      this.store.set('linked_email', email);
      this.stopEngine();
      this.start();
      return this.status();
    } finally {
      loop.close();
      this.connecting = false;
    }
  }

  /** Stops syncing and forgets the Drive link. Shop data and the outbox stay. */
  disconnect(): BackupStatus {
    this.stopEngine();
    rmSync(this.tokenFile(), { force: true });
    this.store.forgetDrive();
    this.o.onStatus();
    return this.status();
  }

  // ----------------------------------------------------------------- status

  status(): BackupStatus {
    const configured = !!this.client();
    const token = configured ? this.readToken() : null;
    const base = { configured, connected: !!token, email: token?.email ?? this.store.get('linked_email') };
    if (this.engine && token) return { ...this.engine.status(base), deviceName: this.deviceName() };
    const n = (sql: string) => (this.o.db.prepare(sql).get() as { n: number }).n;
    return {
      ...base,
      state: configured ? 'not-connected' : 'not-configured',
      lastError: null,
      lastSentAt: this.store.get('last_sent_at'),
      lastReadAt: this.store.get('last_read_at'),
      waiting: n(`SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NULL`),
      daySheetsWaiting: 0,
      conflicts: n(`SELECT COUNT(*) AS n FROM sync_conflicts WHERE resolved_at IS NULL`),
      initialTotal: n(`SELECT COUNT(*) AS n FROM sync_outbox WHERE is_initial_load = 1`),
      initialSent: n(`SELECT COUNT(*) AS n FROM sync_outbox WHERE is_initial_load = 1 AND sent_at IS NOT NULL`),
      folderId: this.store.fileId('root'),
      deviceName: this.deviceName(),
    };
  }

  deviceName(): string {
    return this.store.get('device_name') || 'Shop laptop';
  }

  /** The new name goes to the "devices" tab on the next push. */
  setDeviceName(name: string): BackupStatus {
    const n = String(name ?? '').trim().slice(0, 60);
    if (!n) throw new Error('Enter a name for this computer.');
    this.store.set('device_name', n);
    this.store.set('device_name_changed', '1');
    this.engine?.kick(200);
    return this.status();
  }

  /** Day sheets of a date range from Drive, joined into one Excel file in the download folder. */
  async downloadFromDrive(from: string | null, to: string | null): Promise<{ path: string; days: string[]; missing: string[] }> {
    const connected = !!this.client() && !!this.readToken();
    if (!connected || !this.api) {
      throw new DriveDownloadError('Google Drive is not connected. Use Download (Excel) on the Records screen for a copy from this computer.', 'not-connected');
    }
    const r = await downloadDaySheets(this.o.db, this.api, from, to);
    const path = saveDownload(`Google Drive day sheets ${rangeForFileName(from, to)}`, 'xlsx', r.data);
    return { path, days: r.days, missing: r.missing };
  }

  /** Settings > Phones: the pass this shop's phone app is built with (see src/shared/phone-pass.ts). */
  phonePass(shopId: string | null) {
    const token = this.client() ? this.readToken() : null;
    return buildPhonePass({
      shopId,
      shopName: this.o.shopName(),
      client: this.client(),
      refreshToken: token?.refreshToken ?? null,
      folderId: this.store.fileId('root'),
      spreadsheetId: this.store.fileId('sync_sheet'),
      now: new Date().toISOString(),
    });
  }

  folderUrl(): string | null {
    const id = this.store.fileId('root');
    return id ? `https://drive.google.com/drive/folders/${id}` : null;
  }

  async openFolder(): Promise<string | null> {
    const url = this.folderUrl();
    if (url && !this.devFake) await shell.openExternal(url);
    return url;
  }

  conflicts(): SyncConflictRow[] {
    return this.o.db
      .prepare(
        `SELECT id, table_name AS tableName, row_id AS rowId, kept_device_id AS keptDeviceId, kept_version AS keptVersion,
                lost_device_id AS lostDeviceId, lost_version AS lostVersion, lost_payload AS lostPayload, created_at AS createdAt
         FROM sync_conflicts WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 200`,
      )
      .all() as SyncConflictRow[];
  }

  stop(): void {
    this.stopEngine();
  }
}
