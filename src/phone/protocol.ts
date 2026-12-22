// Messages between the phone's screen (main thread) and its data worker.
import type { BackupStatus, AuthStatus, AuthUser, SyncConflictRow } from '../shared/ipc';
import type { PhonePass } from '../shared/phone-pass';
import type { ShopMode } from '../shared/shop-list-core';

export interface PhoneSyncStatus extends BackupStatus {
  /** In the "devices" tab with its own bill series. */
  registered: boolean;
  /** The shop's history has been read once: the phone may be used. */
  ready: boolean;
  /** The first full read, while it runs. */
  progress: { read: number; total: number } | null;
  billPrefix: string | null;
}

export interface WorkerInfo {
  deviceId: string;
  dbFile: string;
  /** A safety copy made before this version changed the data (null if none was needed). */
  safetyCopy: string | null;
}

/** Requests the screen sends; each gets one reply with the same id. */
export type Request =
  | { op: 'init'; pass: PhonePass; dev?: { googleBase?: string; seed?: ArrayBuffer } }
  | { op: 'call'; method: string; args: unknown[] }
  | { op: 'auth'; action: 'status' }
  | { op: 'auth'; action: 'login'; userId: string; pin: string }
  | { op: 'auth'; action: 'logout' }
  | { op: 'sync'; action: 'status' | 'now' | 'kick' | 'conflicts' | 'start' | 'stop' }
  | { op: 'sync'; action: 'setDeviceName'; name: string }
  /** The shop's own data, or the testing copy (ArsalSoft's shop list decides). */
  | { op: 'mode'; mode: ShopMode }
  | { op: 'hasUnsentWork' };

export type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

/** The worker asks the screen to fetch (the screen's fetch goes through Android, not the WebView: no CORS limits). */
export interface FetchAsk {
  fetchId: number;
  url: string;
  init: { method: string; headers: Record<string, string>; body?: string };
}
export interface FetchAnswer {
  fetchId: number;
  ok: boolean;
  status: number;
  body: string;
  /** Network failure (no response at all). */
  failed?: string;
}

export type WorkerEvent = { event: 'status' } | { event: 'changed' };

export type { AuthStatus, AuthUser, SyncConflictRow };
