import { app, BrowserWindow, clipboard, ipcMain, Menu, powerMonitor } from 'electron';
import { join } from 'node:path';
import { createApi, type ApiImpl, type ApiMethod } from '../db/api';
import { DataService } from '../db/data-service';
import { FlowError } from '../db/flows/common';
import { restoreOldBillValuesOnce } from '../db/flows/old-payments';
import { MigrationError, openDatabase, type Db } from '../db/open';
import { appMadeSales, prepareImport, switchToImported } from '../db/import-switch';
import { dialog } from 'electron';
import { UpdateService } from './update/service';
import { checkCall, forSalesman, OWNER_ONLY_MESSAGE, type Session } from './permissions';
import { checkPin, listUsers, loginRequired } from '../db/flows/users';
import { safetyCopyBeforeMigrate } from './update/safety';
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
let updates: UpdateService | null = null;
/** Set when the shop data could not be opened after an update: nothing else starts. */
let shopProblem: string | null = null;
/** Who is logged in (PIN log-in is optional: null while no users are set up). */
let session: Session | null = null;
/** Wrong PINs in a row, and until when log-in waits after too many. */
let wrongPins = 0;
let pinWaitUntil = 0;

const needsLogin = () => !!db && loginRequired(db);
/** The session requests run as: the logged-in user, or the owner while no PINs are set up. */
const currentSession = (): Session | null => (needsLogin() ? session : null);

const safetyDir = () => join(app.getPath('userData'), 'safety');

const LOCKED_MESSAGE = 'This computer is not activated.';
const unlocked = () => !!license && license.status.unlocked;

/**
 * Opens the shop's database. Only ever called when the license is valid: a locked app
 * does not open, migrate or change the data in any way.
 */
function openShop(): void {
  if (db || shopProblem) return;
  const path = databasePath();
  try {
    db = openDatabase(path, {
      // Before a newer app changes the data: a safety copy of it as it was.
      beforeMigrate: (d) => safetyCopyBeforeMigrate(d, path, safetyDir(), `before-${app.getVersion()}`),
    });
  } catch (err) {
    // The data stays exactly as it was (migrations run in one transaction). No sync starts.
    console.error(err);
    shopProblem = err instanceof MigrationError ? 'Update problem, call ArsalSoft.' : `The shop data could not be opened, call ArsalSoft. (${(err as Error).message})`;
    db = null;
    return;
  }
  ds = new DataService(db);
  // Once: old bills back to the paid / balance the old program showed (undoes the earlier
  // automatic linking of old payments to old bills). Safety copy first; one transaction.
  try {
    const shop = db;
    const restored = restoreOldBillValuesOnce(shop, ds, () => safetyCopyBeforeMigrate(shop, path, safetyDir(), `before-old-bills-${app.getVersion()}`));
    if (restored?.linksRemoved) console.log(`Old bills restored: ${restored.linksRemoved} links removed, ${restored.billsChanged} bills changed status`);
  } catch (err) {
    console.error('Old bills restore failed (nothing changed):', err);
  }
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
    ipcMain.handle('app:problem', () => shopProblem);

    // Setup day: import the old program's data file into a new database, check it, switch only if clean.
    ipcMain.handle('data:importOld', async () => {
      if (!unlocked() || !db) return { ok: false, error: LOCKED_MESSAGE };
      const made = appMadeSales(db);
      if (made > 0) return { ok: false, error: `This computer already has ${made} sales made in this app. Old data cannot replace live data.` };
      const pick = await dialog.showOpenDialog(win!, { title: 'Old data file', properties: ['openFile'], filters: [{ name: 'Old data', extensions: ['vyp'] }, { name: 'All files', extensions: ['*'] }] });
      if (pick.canceled || !pick.filePaths[0]) return { ok: false, error: '' };
      try {
        const prepared = prepareImport(pick.filePaths[0], join(app.getPath('userData'), 'imports'));
        const result = {
          tables: prepared.summary.tables,
          unmapped: prepared.summary.unmapped.length,
          checks: prepared.check.checks,
          differences: prepared.check.differences.slice(0, 50),
          clean: prepared.clean,
        };
        if (!prepared.clean) return { ok: true, switched: false, ...result };
        // Switch: stop everything that uses the database, swap the files, open again.
        if (appMadeSales(db) > 0) return { ok: false, error: 'Sales were made meanwhile; nothing was changed.' };
        backup?.stop();
        backup = null;
        db.close();
        db = null;
        ds = null;
        api = null;
        const kept = switchToImported(databasePath(), prepared.path, safetyDir());
        openShop();
        return { ok: true, switched: true, keptOldAt: kept, ...result };
      } catch (err) {
        console.error(err);
        if (!db) openShop(); // keep the app working on the database it had
        return { ok: false, error: `Import failed: ${(err as Error).message}` };
      }
    });

    // Updates: checked after the lock check, in the installed app only.
    updates = new UpdateService({
      getDb: () => db,
      safetyDir: safetyDir(),
      onChange: () => win?.webContents.send('update:changed'),
      log: (m) => console.log(`[update] ${m}`),
    });
    ipcMain.handle('update:status', () => updates!.status());
    ipcMain.handle('update:check', () => updates!.check());
    ipcMain.handle('update:restart', () => updates!.restartNow());
    ipcMain.handle('license:activate', (_e, key: string) => {
      const r = license.activate(String(key ?? ''));
      if (r.ok) {
        openShop();
        if (!shopProblem) updates?.start();
      }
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
      if (!unlocked() || !api || !db || !ds) return { ok: false, error: LOCKED_MESSAGE };
      if (needsLogin() && !session) return { ok: false, error: 'Log in with your PIN first.' };
      const fn = api[method] as ((...a: unknown[]) => unknown) | undefined;
      if (typeof fn !== 'function') throw new Error(`Unknown request: ${String(method)}`);
      const list = Array.isArray(args) ? args : [];
      const who = currentSession();
      const shop = db;
      const denied = checkCall(String(method), list, who, {
        today: isoDate(),
        entryDate: (id) => (shop.prepare(`SELECT txn_date FROM transactions WHERE id = ?`).get(id) as { txn_date: string } | undefined)?.txn_date ?? null,
      });
      if (denied) return { ok: false, error: denied };
      try {
        ds.actor = who ? { id: who.id, name: who.name } : null;
        const value = fn(...list);
        return { ok: true, value: who?.role === 'salesman' ? forSalesman(String(method), value) : value };
      } catch (err) {
        // Messages from flows are for the user; others are logged and shown plainly.
        if (!(err instanceof FlowError)) console.error(err);
        return { ok: false, error: (err as Error).message };
      }
    });

    // Log-in (optional PINs)
    ipcMain.handle('auth:status', () => ({
      required: needsLogin(),
      user: currentSession(),
      users: db && unlocked() ? listUsers(db).filter((u) => u.active).map(({ id, name, role }) => ({ id, name, role })) : [],
    }));
    ipcMain.handle('auth:login', (_e, userId: string, pin: string) => {
      if (!db || !unlocked()) return { ok: false, error: LOCKED_MESSAGE };
      const wait = Math.ceil((pinWaitUntil - Date.now()) / 1000);
      if (wait > 0) return { ok: false, error: `Too many wrong PINs. Try again in ${wait} seconds.` };
      const user = checkPin(db, userId, pin);
      if (!user) {
        wrongPins++;
        if (wrongPins >= 5) {
          pinWaitUntil = Date.now() + 30_000;
          wrongPins = 0;
        }
        return { ok: false, error: 'Wrong PIN.' };
      }
      wrongPins = 0;
      session = { id: user.id, name: user.name, role: user.role };
      return { ok: true, user: session };
    });
    ipcMain.handle('auth:logout', () => {
      session = null;
      return { ok: true };
    });

    const loggedIn = () => unlocked() && !(needsLogin() && !session);
    registerReceiptHandlers(() => (loggedIn() ? db : null), () => win);
    // A salesman downloads only sale lists, parties and statements (no purchase prices or reports).
    registerDownloadHandlers(() => (loggedIn() ? db : null), () => win, (req) =>
      currentSession()?.role === 'salesman' && !['bills', 'parties', 'statement'].includes(req.kind) && !(req.kind === 'report' && req.id === 'daySummary')
        ? OWNER_ONLY_MESSAGE
        : null,
    );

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
    if (unlocked() && !shopProblem) updates.start();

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
