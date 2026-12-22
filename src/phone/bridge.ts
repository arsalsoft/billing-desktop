// window.shop on the phone: the same doors the desktop screen uses, answered by the phone's data
// worker, licence and updater instead of Electron's main process. What only the shop computer
// does (printing, files, the old data import, Drive sign-in) answers plainly that it is not here.
import type { BackupResult, BackupStatus, LicenseView, ShopBridge } from '../shared/ipc';
import { PRODUCT_NAME, WINDOW_TITLE } from '../shared/brand';
import { isoDate } from '../shared/format';
import type { PhonePass } from '../shared/phone-pass';
import { scheduleChecks, afterCheck, type ShopMode } from '../shared/shop-list-core';
import type { FetchAnswer, FetchAsk, PhoneSyncStatus, Reply, Request, WorkerInfo } from './protocol';
import { PhoneLicense } from './license';
import { PhoneUpdater, UPDATE_EVERY_MS } from './updater';
import { appStorage, isAndroid, ShopApp } from './native';

export const NOT_ON_PHONE = 'This is done on the shop computer.';

export interface PhoneDev {
  googleBase?: string;
  seed?: ArrayBuffer;
  /** Folder URL holding shops.json and shops.json.sig, in place of GitHub. */
  listBase?: string;
  publicKeyPem?: string;
  noNetwork?: boolean;
}

const LIST_FOLDER = /^https:\/\/raw\.githubusercontent\.com\/[^?]*\/licenses/;


/** Talks to the data worker. */
export class WorkerClient {
  private nextId = 1;
  private waiting = new Map<number, (r: Reply) => void>();
  private listeners = new Set<() => void>();

  constructor(private readonly worker: Worker) {
    worker.onmessage = (e: MessageEvent<{ reply?: Reply; fetch?: FetchAsk; event?: string }>) => {
      const m = e.data;
      if (m.reply) {
        const done = this.waiting.get(m.reply.id);
        this.waiting.delete(m.reply.id);
        done?.(m.reply);
      } else if (m.fetch) void this.fetchFor(m.fetch);
      else if (m.event) for (const l of this.listeners) l();
    };
  }

  ask<T>(req: Request, transfer: Transferable[] = []): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, (r) => resolve(r as { ok: true; value: T } | { ok: false; error: string }));
      this.worker.postMessage({ id, req }, transfer);
    });
  }

  async value<T>(req: Request): Promise<T> {
    const r = await this.ask<T>(req);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }

  onEvent(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** The worker's Google calls go out from here: on Android through the phone's own network code. */
  private async fetchFor(a: FetchAsk): Promise<void> {
    let answer: FetchAnswer;
    try {
      const res = await fetch(a.url, { method: a.init.method, headers: a.init.headers, body: a.init.body });
      answer = { fetchId: a.fetchId, ok: res.ok, status: res.status, body: await res.text() };
    } catch (err) {
      answer = { fetchId: a.fetchId, ok: false, status: 0, body: '', failed: (err as Error).message || 'offline' };
    }
    this.worker.postMessage({ fetchAnswer: answer });
  }
}

export interface PhoneParts {
  bridge: ShopBridge;
  client: WorkerClient;
  license: PhoneLicense;
  updater: PhoneUpdater;
  info: WorkerInfo;
  syncStatus(): Promise<PhoneSyncStatus>;
}

const notHere = async () => ({ ok: false as const, error: NOT_ON_PHONE });

/** Starts the phone: data worker, licence, updater, and window.shop for the screens. */
export async function startPhone(o: {
  pass: PhonePass;
  unsavedWork: () => boolean;
  /** Screenshot build only (vite --mode screens): local fake Google and list, a test public key. */
  dev?: PhoneDev;
}): Promise<PhoneParts> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const client = new WorkerClient(worker);
  const started = await client.ask<WorkerInfo>({ op: 'init', pass: o.pass, dev: o.dev && { googleBase: o.dev.googleBase, seed: o.dev.seed } });
  if (!started.ok) throw new Error(started.error);
  const info = started.value;

  const fetcher = (url: string, init: { signal: AbortSignal; cache?: string }) =>
    o.dev?.noNetwork
      ? Promise.reject(new TypeError('offline'))
      : fetch(o.dev?.listBase ? url.replace(LIST_FOLDER, o.dev.listBase) : url, { signal: init.signal, cache: 'no-store' });
  const license = new PhoneLicense({
    shopId: o.pass.shopId,
    shopName: o.pass.shopName,
    deviceId: () => info.deviceId,
    storage: appStorage,
    fetcher,
    publicKeyPem: o.dev?.publicKeyPem,
  });
  await license.load();
  // The shop's own data or the testing copy: before any screen asks for data.
  let openMode: ShopMode = license.view.mode ?? 'live';
  await client.value({ op: 'mode', mode: openMode });
  const wantedMode = (): ShopMode => license.view.mode ?? 'live';
  const view = (): LicenseView => ({
    ...license.view,
    mode: openMode,
    modePending: license.view.unlocked && wantedMode() !== openMode ? wantedMode() : null,
  });

  const updater = new PhoneUpdater({
    currentVersion: __APP_VERSION__,
    enabled: isAndroid() && !o.dev,
    fetchText: async (url) => {
      const r = await fetch(url, { cache: 'no-store' });
      return { ok: r.ok, status: r.status, text: r.ok ? await r.text() : '' };
    },
    download: (url, fileName) => ShopApp.downloadUpdate({ url, fileName }),
    install: (path) => ShopApp.installUpdate({ path }),
    unsavedWork: o.unsavedWork,
  });

  let shopOpen = false;
  const recheck = async () => {
    const v = await license.check();
    const next = afterCheck(v.unlocked, shopOpen, v.lockPending);
    if (next === 'pending' && !v.lockPending) license.setPending(true);
    if (next === 'open' || next === 'stay') {
      if (v.lockPending) license.setPending(false);
      shopOpen = true;
    }
  };
  if (license.view.unlocked) shopOpen = true;
  // Sync runs only while the phone is let in (like the desktop, which closes the shop when locked).
  let syncing = false;
  const syncWhenOpen = () => {
    const open = license.view.unlocked || license.view.lockPending;
    if (open !== syncing) {
      syncing = open;
      void client.ask({ op: 'sync', action: open ? 'start' : 'stop' });
    }
  };
  license.onChanged(syncWhenOpen);
  if (!o.dev?.noNetwork) syncWhenOpen();
  if (!o.dev?.noNetwork) {
    scheduleChecks(() => void recheck(), () => !license.view.unlocked);
    void updater.check();
    setInterval(() => void updater.check(), UPDATE_EVERY_MS);
  }

  const syncStatus = () => client.value<PhoneSyncStatus>({ op: 'sync', action: 'status' });
  const backupResult = async <T,>(p: Promise<T>): Promise<BackupResult<T>> => {
    try {
      return { ok: true, value: await p };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  };
  const unlockedNow = () => license.view.unlocked || license.view.lockPending;

  const bridge: ShopBridge = {
    platform: 'phone',
    appInfo: async () =>
      unlockedNow()
        ? { productName: PRODUCT_NAME, windowTitle: WINDOW_TITLE, version: __APP_VERSION__, deviceId: info.deviceId, today: isoDate(), dbPath: 'On this phone' }
        : (null as never),
    problem: async () => null,
    importOld: async () => ({ ok: false, error: NOT_ON_PHONE }),
    makeReminders: notHere,
    localBackup: {
      status: async () => null,
      chooseFolder: async () => null,
      now: async () => null,
      restore: notHere,
      onChanged: () => () => undefined,
    },
    auth: {
      status: () => client.value({ op: 'auth', action: 'status' }),
      login: (userId, pin) => client.value({ op: 'auth', action: 'login', userId, pin }),
      logout: () => client.value({ op: 'auth', action: 'logout' }),
    },
    update: {
      status: async () => updater.status(),
      check: () => {
        void recheck(); // also brings what ArsalSoft changed for this shop
        return updater.check();
      },
      restart: async () => {
        await updater.install();
      },
      onChanged: (cb) => updater.onChanged(cb),
    },
    license: {
      status: async () => view(),
      activate: async () => ({ ok: false, error: NOT_ON_PHONE, status: view() }),
      checkNow: async () => {
        await recheck();
        return view();
      },
      setShopCode: async () => ({ ok: false, error: NOT_ON_PHONE, status: view() }),
      lockNow: async () => {
        if (!license.view.unlocked) shopOpen = false;
        license.setPending(false);
        return view();
      },
      switchMode: async () => {
        if (license.view.unlocked && wantedMode() !== openMode) {
          const next = wantedMode();
          await client.value({ op: 'mode', mode: next });
          openMode = next;
        }
        return view();
      },
      copyCode: async () => false,
      onChanged: (cb) => license.onChanged(cb),
    },
    call: async (method, args) => {
      if (!unlockedNow()) return { ok: false, error: "This shop's licence is turned off. Call support." };
      return client.ask({ op: 'call', method, args });
    },
    backup: {
      status: () => backupResult<BackupStatus>(syncStatus()),
      connect: notHere,
      disconnect: notHere,
      sendNow: () => backupResult<BackupStatus>(client.value({ op: 'sync', action: 'now' })),
      openFolder: notHere,
      conflicts: () => backupResult(client.value({ op: 'sync', action: 'conflicts' })),
      online: () => backupResult(client.value<void>({ op: 'sync', action: 'kick' })),
      setDeviceName: (name) => backupResult<BackupStatus>(client.value({ op: 'sync', action: 'setDeviceName', name })),
      downloadFromDrive: notHere,
      onChanged: (cb) => client.onEvent(cb),
    },
    download: {
      run: notHere,
      folder: async () => '',
      chooseFolder: async () => '',
      showFile: async () => undefined,
      openFile: async () => NOT_ON_PHONE,
      print: notHere,
      onProgress: () => () => undefined,
    },
    receipt: {
      printers: async () => [],
      print: notHere,
      pdf: notHere,
      share: notHere,
      openPdf: async () => undefined,
    },
  };
  return { bridge, client, license, updater, info, syncStatus };
}

export type { LicenseView };
