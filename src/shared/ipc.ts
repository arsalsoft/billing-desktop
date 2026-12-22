import type { AppInfo } from './api-types';
import type { ShopMode } from './shop-list-core';

/** Activation state as the screen sees it. */
export interface LicenseView {
  unlocked: boolean;
  reason: 'no-key' | 'bad-key' | 'wrong-machine' | 'expired' | 'revoked' | 'blocked' | 'not-allowed' | 'unknown-shop' | 'connect-once' | null;
  machineCode: string;
  license: { licenseId: string; shopId: string; shopName: string; expiresAt: string | null; features: string[] } | null;
  expiresInDays: number | null;
  clockBack: boolean;
  devUnlocked: boolean;
  phone: string;
  publicKeyIsTest: boolean;
  packaged: boolean;
  weakMachineCode: boolean;
  lastRevocationCheckAt: string | null;
  /** What decided: ArsalSoft's shop list, an old activation key, or development */
  source?: 'list' | 'key' | 'dev' | null;
  shopId?: string | null;
  shopName?: string | null;
  listVersion?: number | null;
  listCheckedAt?: string | null;
  /** Turned off while a bill may be open: the app locks once it is saved or closed. */
  lockPending: boolean;
  /** Which data is open now: the shop's own, or the testing copy. */
  mode?: ShopMode;
  /** ArsalSoft changed the mode while a bill may be open: it switches once saved or closed. */
  modePending?: ShopMode | null;
}
import type { Paper, ReceiptRequest } from './receipt/types';

export type ReceiptResult = { ok: true; path?: string; warning?: string } | { ok: false; error: string; code?: string };
export interface ReceiptCallOptions {
  paper?: Paper;
  filePath?: string;
}
export interface PrinterEntry {
  name: string;
  displayName: string;
  isDefault: boolean;
  offline: boolean;
  health: 'ok' | 'offline' | 'error' | 'unknown';
  /** Makes a file instead of paper (Print to PDF, XPS, Fax): not offered */
  virtual: boolean;
}

/** What the preload script exposes as window.shop. */
export interface UpdateView {
  phase: 'disabled' | 'idle' | 'checking' | 'downloading' | 'ready';
  currentVersion: string;
  availableVersion: string | null;
  progressPercent: number | null;
  lastCheckAt: string | null;
  lastError: string | null;
  newNotes: string | null;
  currentNotes: string | null;
}

export interface ShopBridge {
  /** null while locked. */
  appInfo(): Promise<AppInfo>;
  /** A message when the shop data could not be opened (e.g. a failed update); null when fine. */
  problem(): Promise<string | null>;
  /** Settings > Data > Import old data (setup day). error '' = cancelled. */
  importOld(): Promise<ImportOldResult>;
  /** Statement PDFs + reminder messages (copied) for these parties; opens the folder. */
  /** Second backup: a daily copy in a folder or on a USB drive (owner only; null for a salesman) */
  localBackup: {
    status(): Promise<LocalBackupStatus | null>;
    chooseFolder(): Promise<LocalBackupStatus | null>;
    now(): Promise<LocalBackupStatus | null>;
    restore(name: string): Promise<{ ok: true; keptAt: string; day: string } | { ok: false; error: string }>;
    onChanged(cb: () => void): () => void;
  };
  /** Optional PIN log-in */
  auth: {
    status(): Promise<AuthStatus>;
    login(userId: string, pin: string): Promise<{ ok: true; user: AuthUser } | { ok: false; error: string }>;
    logout(): Promise<{ ok: true }>;
  };
  makeReminders(partyIds: string[]): Promise<{ ok: true; folder: string; count: number; text: string } | { ok: false; error: string }>;
  update: {
    status(): Promise<UpdateView>;
    check(): Promise<UpdateView>;
    restart(): Promise<void>;
    onChanged(cb: () => void): () => void;
  };
  license: {
    status(): Promise<LicenseView>;
    activate(key: string): Promise<{ ok: boolean; error: string | null; status: LicenseView }>;
    /** Reads ArsalSoft's shop list now ("Check again"). */
    checkNow(): Promise<LicenseView>;
    /** Saves the shop code typed on the lock screen, then checks. */
    setShopCode(code: string): Promise<{ ok: boolean; error: string | null; status: LicenseView }>;
    /** No bill is open: a turned-off shop locks now. */
    lockNow(): Promise<LicenseView>;
    /** No bill is open: opens the data of the mode ArsalSoft set (testing copy / the shop's own). */
    switchMode(): Promise<LicenseView>;
    copyCode(): Promise<boolean>;
    /** Called when the lock state may have changed (revocation check, expiry). Returns an unsubscribe. */
    onChanged(cb: () => void): () => void;
  };
  call(method: string, args: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
  backup: {
    status(): Promise<BackupResult<BackupStatus>>;
    connect(): Promise<BackupResult<BackupStatus>>;
    disconnect(): Promise<BackupResult<BackupStatus>>;
    sendNow(): Promise<BackupResult<BackupStatus>>;
    /** Opens the Drive folder in the browser; returns its address. */
    openFolder(): Promise<BackupResult<string | null>>;
    conflicts(): Promise<BackupResult<SyncConflictRow[]>>;
    /** The screen saw the network come back. */
    online(): Promise<BackupResult<void>>;
    setDeviceName(name: string): Promise<BackupResult<BackupStatus>>;
    downloadFromDrive(from: string | null, to: string | null): Promise<BackupResult<{ path: string; days: string[]; missing: string[] }> & { code?: string }>;
    onChanged(cb: () => void): () => void;
  };
  download: {
    /** request is an ExportRequest (src/db/exports.ts). */
    run(request: unknown, format: DownloadFormat): Promise<DownloadResult>;
    folder(): Promise<string>;
    chooseFolder(): Promise<string>;
    /** Shows the file in its folder (or opens the folder). */
    showFile(path?: string): Promise<void>;
    /** Opens a downloaded file with the computer's own program; returns an error text or null. */
    openFile(path: string): Promise<string | null>;
    /** Prints a list (A4) through the system print dialog. ok false + no error = cancelled. */
    print(request: unknown): Promise<{ ok: boolean; error?: string }>;
    onProgress(cb: (p: DownloadProgress) => void): () => void;
  };
  /** Settings > Phones (desktop only, owner only). error '' = cancelled. */
  phones?: {
    /** Whether the phone pass made by itself is ready (never the pass itself). */
    passStatus(): Promise<{ ok: true; status: { ready: boolean; madeAt: string | null } } | { ok: false; error: string }>;
    /** Save a copy… of the phone pass where the owner picks. */
    makePass(): Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  };
  /** Makes everything on the screen bigger (desktop only). */
  setZoom?(factor: number): void;
  /** 'phone' in the phone app; not set on the desktop. */
  platform?: 'phone';
  receipt: {
    printers(): Promise<PrinterEntry[]>;
    print(req: ReceiptRequest, opts?: ReceiptCallOptions): Promise<ReceiptResult>;
    pdf(req: ReceiptRequest, opts?: ReceiptCallOptions): Promise<ReceiptResult>;
    share(req: ReceiptRequest, opts?: ReceiptCallOptions): Promise<ReceiptResult>;
    /** Opens the PDF made last. */
    openPdf(): Promise<void>;
  };
}

/** Google Drive backup and sync as the screen sees it. */
export interface BackupStatus {
  /** google-client.json found on this computer. */
  configured: boolean;
  /** Signed in (a refresh token is stored). */
  connected: boolean;
  email: string | null;
  /** testing: the testing copy is open; it is never sent */
  state: 'not-configured' | 'not-connected' | 'idle' | 'syncing' | 'offline' | 'error' | 'signed-out' | 'testing';
  lastError: string | null;
  lastSentAt: string | null;
  lastReadAt: string | null;
  /** Changes not yet in the sync log. */
  waiting: number;
  /** Changes sent but not yet on their day sheet. */
  daySheetsWaiting: number;
  conflicts: number;
  /** First upload of imported history. */
  initialTotal: number;
  initialSent: number;
  folderId: string | null;
  /** This computer's name in the devices tab. */
  deviceName?: string;
}

export interface SyncConflictRow {
  id: number;
  tableName: string;
  rowId: string;
  keptDeviceId: string | null;
  keptVersion: number | null;
  lostDeviceId: string | null;
  lostVersion: number | null;
  lostPayload: string;
  createdAt: string;
}

export type BackupResult<T> = { ok: true; value: T } | { ok: false; error: string };

export type DownloadFormat = 'xlsx' | 'pdf' | 'csv';
export type DownloadResult = { ok: true; path: string; rows: number } | { ok: false; error: string; code?: string };
export interface DownloadProgress {
  stage: string;
  done: number;
  total: number;
}

export type ImportOldResult =
  | { ok: false; error: string }
  | {
      ok: true;
      switched: boolean;
      keptOldAt?: string | null;
      clean: boolean;
      unmapped: number;
      tables: Record<string, { read: number; written: number }>;
      checks: { name: string; compared: number; differences: number }[];
      differences: string[];
    };

export interface AuthUser {
  id: string | null;
  name: string;
  role: 'owner' | 'salesman';
}
export interface AuthStatus {
  /** True when users with PINs exist: the app asks who is working. */
  required: boolean;
  /** The logged-in user (null while nobody is, or when no PINs are set up). */
  user: AuthUser | null;
  /** Active users to pick from on the log-in screen. */
  users: { id: string; name: string; role: 'owner' | 'salesman' }[];
}

export interface LocalBackupStatus {
  folder: string | null;
  folderFound: boolean;
  lastAt: string | null;
  lastFile: string | null;
  lastError: string | null;
  files: { name: string; day: string; sizeBytes: number }[];
  keepDays: number;
}
