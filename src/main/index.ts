import { app, BrowserWindow, clipboard, ipcMain, Menu, powerMonitor } from 'electron';
import { join } from 'node:path';
import { createApi, type ApiImpl, type ApiMethod } from '../db/api';
import { DataService } from '../db/data-service';
import { FlowError } from '../db/flows/common';
import { linkOldPaymentsOnce } from '../db/flows/old-payments';
import { openDatabase, type Db } from '../db/open';
import type { AppInfo } from '../shared/api-types';
import { PRODUCT_NAME, WINDOW_TITLE } from '../shared/brand';
import { isoDate } from '../shared/format';
import { registerReceiptHandlers } from './receipts';
import { registerDownloadHandlers } from './downloads/service';
import type { LicenseManager } from './license/manager';
import { PUBLIC_KEY_IS_TEST } from './license/public-key';
import { createLicenseManager } from './license/service';
import { ARSALSOFT_PHONE } from '../shared/brand';
import type { LicenseView } from '../shared/ipc';
import { BackupService } from './sync/service';
import { getBusinessProfile } from '../db/queries/settings';

let db: Db | null = null;
let ds: DataService | null = null;
let api: ApiImpl | null = null;
let win: BrowserWindow | null = null;
let license: LicenseManager;
let backup: BackupService | null = null;

const LOCKED_MESSAGE = 'This computer is not activated.';
const unlocked = () => !!license && license.status.unlocked;

/**
 * Opens the shop's database. Only ever called when the license is valid: a locked app
 * does not open, migrate or change the data in any way.
 */
function openShop(): void {
  if (db) return;
  db = openDatabase(databasePath());
  ds = new DataService(db);
  // Databases imported before this step existed: set old payments against old bills once.
  const linked = linkOldPaymentsOnce(db, ds);
  if (linked) console.log(`Old payments linked: ${linked.linksAdded} links, ${linked.billsChanged} bills changed status`);
  api = createApi(db, ds);
  // Google Drive backup and sync: starts only if this computer is set up and signed in.
  const shopDb = db;
  backup = new BackupService({
    db: shopDb,
    ds,
    userData: app.getPath('userData'),
    isPackaged: app.isPackaged,
    env: process.env,
    shopName: () => getBusinessProfile(shopDb).name,
    onStatus: () => win?.webContents.send('backup:changed'),
    log: (m) => console.log(`[backup] ${m}`),
  });
  backup.start();
}

function licenseView(): LicenseView {
  return {
    ...license.status,
    phone: ARSALSOFT_PHONE,
    publicKeyIsTest: PUBLIC_KEY_IS_TEST,
    packaged: app.isPackaged,
    weakMachineCode: license.isWeakMachineCode,
    lastRevocationCheckAt: license.lastRevocationCheckAt,
  };
}

const notifyLicense = () => win?.webContents.send('license:changed');

const iconPath = join(__dirname, '../../resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

/** Our own database: SHOP_BILLING_DB if set (testing on a copy), else the app data folder. */
function databasePath(): string {
  return process.env.SHOP_BILLING_DB || join(app.getPath('userData'), 'shop-billing.db');
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1100,
    minHeight: 640,
    title: WINDOW_TITLE,
    icon: iconPath,
    show: false,
    backgroundColor: '#F1F5F9',
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  // Keep our title; the page must not change it.
  win.on('page-title-updated', (e) => e.preventDefault());
  win.once('ready-to-show', () => win?.show());
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(__dirname, '../renderer/index.html'));
}

// One copy of the app at a time, so two windows cannot write at once.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    // No default menu: its shortcuts (Ctrl+W, Ctrl+R) would close or reload the app.
    Menu.setApplicationMenu(null);

    // Activation lock first. Locked: nothing else opens and the data is not touched.
    license = createLicenseManager();
    await license.init();
    if (unlocked()) openShop();

    ipcMain.handle('license:status', () => licenseView());
    ipcMain.handle('license:activate', (_e, key: string) => {
      const r = license.activate(String(key ?? ''));
      if (r.ok) openShop();
      return { ok: r.ok, error: r.ok ? null : r.error, status: licenseView() };
    });
    ipcMain.handle('license:copyCode', () => {
      clipboard.writeText(license.status.machineCode);
      return true;
    });

    ipcMain.handle('app:info', (): AppInfo | null =>
      unlocked() && ds
        ? {
            productName: PRODUCT_NAME,
            windowTitle: WINDOW_TITLE,
            version: app.getVersion(),
            deviceId: ds.deviceId,
            today: isoDate(),
            dbPath: databasePath(),
          }
        : null,
    );

    // The screen calls api methods by name. Everything runs here, never SQL in the screen.
    ipcMain.handle('api', (_e, method: ApiMethod, args: unknown[]) => {
      if (!unlocked() || !api) return { ok: false, error: LOCKED_MESSAGE };
      const fn = api[method] as ((...a: unknown[]) => unknown) | undefined;
      if (typeof fn !== 'function') throw new Error(`Unknown request: ${String(method)}`);
      try {
        return { ok: true, value: fn(...(Array.isArray(args) ? args : [])) };
      } catch (err) {
        // Messages from flows are for the user; others are logged and shown plainly.
        if (!(err instanceof FlowError)) console.error(err);
        return { ok: false, error: (err as Error).message };
      }
    });

    registerReceiptHandlers(() => (unlocked() ? db : null), () => win);
    registerDownloadHandlers(() => (unlocked() ? db : null), () => win);

    // Backup: answers only while unlocked and the shop is open.
    const withBackup = async <T,>(fn: (b: BackupService) => T | Promise<T>) => {
      if (!unlocked() || !backup) return { ok: false as const, error: LOCKED_MESSAGE };
      try {
        return { ok: true as const, value: await fn(backup) };
      } catch (err) {
        return { ok: false as const, error: (err as Error).message, code: (err as { code?: string }).code };
      }
    };
    ipcMain.handle('backup:setDeviceName', (_e, name: string) => withBackup((b) => b.setDeviceName(name)));
    ipcMain.handle('backup:downloadDrive', (_e, from: string | null, to: string | null) => withBackup((b) => b.downloadFromDrive(from, to)));
    ipcMain.handle('backup:status', () => withBackup((b) => b.status()));
    ipcMain.handle('backup:connect', () => withBackup((b) => b.connect()));
    ipcMain.handle('backup:disconnect', () => withBackup((b) => b.disconnect()));
    ipcMain.handle('backup:sendNow', () => withBackup(async (b) => {
      await b.kick(true);
      return b.status();
    }));
    ipcMain.handle('backup:openFolder', () => withBackup((b) => b.openFolder()));
    ipcMain.handle('backup:conflicts', () => withBackup((b) => b.conflicts()));
    ipcMain.handle('backup:online', () => withBackup((b) => b.kick()));
    powerMonitor.on('resume', () => backup?.kick());

    createWindow();

    // Revocation list (online only; offline keeps working), then a check every hour
    // (expiry, latest time seen).
    license.checkRevocation().then(notifyLicense, (err) => console.error(err));
    setInterval(() => {
      const before = license.status.unlocked;
      license.refresh();
      if (license.status.unlocked !== before) notifyLicense();
    }, 60 * 60 * 1000);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    backup?.stop();
    db?.close();
    db = null;
    app.quit();
  });
}
