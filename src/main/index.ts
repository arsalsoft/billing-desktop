import { app, BrowserWindow, ipcMain, Menu } from 'electron';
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

let db: Db | null = null;
let win: BrowserWindow | null = null;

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

  app.whenReady().then(() => {
    // No default menu: its shortcuts (Ctrl+W, Ctrl+R) would close or reload the app.
    Menu.setApplicationMenu(null);
    const path = databasePath();
    db = openDatabase(path);
    const ds = new DataService(db);
    // Databases imported before this step existed: set old payments against old sales once.
    const linked = linkOldPaymentsOnce(db, ds);
    if (linked) console.log(`Old payments linked: ${linked.linksAdded} links, ${linked.billsChanged} bills changed status`);
    const api: ApiImpl = createApi(db, ds);

    ipcMain.handle('app:info', (): AppInfo => ({
      productName: PRODUCT_NAME,
      windowTitle: WINDOW_TITLE,
      version: app.getVersion(),
      deviceId: ds.deviceId,
      today: isoDate(),
      dbPath: path,
    }));

    // The screen calls api methods by name. Everything runs here, never SQL in the screen.
    ipcMain.handle('api', (_e, method: ApiMethod, args: unknown[]) => {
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

    registerReceiptHandlers(db, () => win);

    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    db?.close();
    db = null;
    app.quit();
  });
}
