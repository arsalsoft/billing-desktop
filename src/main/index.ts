import { app, BrowserWindow, clipboard, ipcMain, Menu, powerMonitor } from 'electron';
import { basename, join } from 'node:path';
import { createApi, type ApiImpl, type ApiMethod } from '../db/api';
import { DataService } from '../db/data-service';
import { FlowError } from '../db/flows/common';
import { restoreOldBillValuesOnce } from '../db/flows/old-payments';
import { MigrationError, openDatabase, type Db } from '../db/open';
import { appMadeSales, prepareImport, switchToImported } from '../db/import-switch';
import { dialog } from 'electron';
import { UpdateService } from './update/service';
import { checkCall, forSalesman, OWNER_ONLY_MESSAGE, type Session } from './permissions';
import { backupFileName, checkBackupFile, KEEP_DAYS, listBackups, makeLocalBackup, readConfig, restoreLocalBackup, writeConfig } from './local-backup';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { phonesHandlers } from './phones-ipc';
import { ensurePriceHistory } from '../db/price-history';
import { checkPin, listUsers, loginRequired } from '../db/flows/users';
import { safetyCopyBeforeMigrate } from './update/safety';
import type { AppInfo } from '../shared/api-types';
import { DATA_FOLDER, PRODUCT_NAME, WINDOW_TITLE } from '../shared/brand';
import { isoDate } from '../shared/format';
import { registerReceiptHandlers } from './receipts';
import { registerDownloadHandlers } from './downloads/service';
import type { LicenseManager } from './license/manager';
import { PUBLIC_KEY_IS_TEST } from './license/public-key';
import { createLicenseManager } from './license/service';
import { afterCheck, scheduleChecks } from './license/shop-list';
import { ARSALSOFT_PHONE } from '../shared/brand';
import type { LicenseView } from '../shared/ipc';
import { BackupService } from './sync/service';
import { getBusinessProfile } from '../db/queries/settings';
import { tuneNetwork } from './network';
import { endTesting, startTesting, testingPaths } from './shop-mode';
import type { ShopMode } from '../shared/shop-list-core';
import type { BackupStatus } from '../shared/ipc';

tuneNetwork();

// The data stays in the folder it always had (brand.ts), not in one named after the app.
// Scripts give their own folder with --user-data-dir.
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), DATA_FOLDER));

let db: Db | null = null;
let ds: DataService | null = null;
let api: ApiImpl | null = null;
let win: BrowserWindow | null = null;
let license: LicenseManager;
let backup: BackupService | null = null;
let updates: UpdateService | null = null;
/** Set when the shop data could not be opened after an update: nothing else starts. */
let shopProblem: string | null = null;
/** Which data openShop opened last: the shop's own, or the testing copy (shop-mode.ts). */
let openMode: ShopMode = 'live';
/** Who is logged in (PIN log-in is optional: null while no users are set up). */
let session: Session | null = null;
/** Wrong PINs in a row, and until when log-in waits after too many. */
let wrongPins = 0;
let pinWaitUntil = 0;

const needsLogin = () => !!db && loginRequired(db);
/** The session requests run as: the logged-in user, or the owner while no PINs are set up. */
const currentSession = (): Session | null => (needsLogin() ? session : null);

/** What ArsalSoft's shop list says for this shop. */
const wantedMode = (): ShopMode => license.status.mode ?? 'live';
/** ArsalSoft changed the mode while the shop is open: it switches once no bill is open. */
const modeWaiting = () => !!db && license.status.unlocked && wantedMode() !== openMode;
const isTesting = () => openMode === 'testing';
const TESTING_PROBLEM = 'Testing could not be started, call support.';
const NOT_IN_TESTING = 'Not while testing: this is for the shop\'s own data.';

const safetyDir = () => (isTesting() ? testingPaths(livePath()).safety : join(app.getPath('userData'), 'safety'));
const localBackupConfig = () => join(app.getPath('userData'), 'local-backup.json');

/**
 * The second backup (folder or USB drive). Quietly does nothing until a folder is chosen; a
 * missing folder is recorded for Settings > Backup, never shown as an error popup.
 */
let localBackupRunning: Promise<void> = Promise.resolve();
function runLocalBackup(onlyIfNoneToday = false): Promise<void> {
  localBackupRunning = localBackupRunning.then(() => makeSecondBackup(onlyIfNoneToday));
  return localBackupRunning;
}

async function makeSecondBackup(onlyIfNoneToday: boolean): Promise<void> {
  if (!db || !unlocked() || isTesting()) return; // the testing copy never takes the place of the shop's backup
  const cfg = readConfig(localBackupConfig());
  if (!cfg.folder) return;
  const today = isoDate();
  if (onlyIfNoneToday && cfg.lastFile === backupFileName(today) && listBackups(cfg.folder).some((f) => f.day === today)) return;
  try {
    const file = await makeLocalBackup(db, cfg.folder, today);
    writeConfig(localBackupConfig(), { ...cfg, lastAt: new Date().toISOString(), lastFile: basename(file), lastError: null });
  } catch (err) {
    console.error('Local backup:', err);
    writeConfig(localBackupConfig(), { ...cfg, lastError: (err as Error).message });
  }
  win?.webContents.send('localBackup:changed');
}

/** Google Drive as the screen sees it while testing: off. */
const TESTING_BACKUP: BackupStatus = {
  configured: true, connected: false, email: null, state: 'testing', lastError: null, lastSentAt: null, lastReadAt: null,
  waiting: 0, daySheetsWaiting: 0, conflicts: 0, initialTotal: 0, initialSent: 0, folderId: null,
};

const LOCKED_MESSAGE = 'This computer is not activated.';
/** Turned off while the shop was open: it keeps working until the open bill is saved or closed. */
let lockPending = false;
const unlocked = () => !!license && (license.status.unlocked || lockPending);

/**
 * Opens the shop's database. Only ever called when the license is valid: a locked app
 * does not open, migrate or change the data in any way.
 */
function openShop(): void {
  if (db || shopProblem) return;
  openMode = wantedMode();
  if (isTesting()) {
    try {
      if (startTesting(livePath()).fresh) console.log('Testing started on a copy of the shop data');
    } catch (err) {
      // Never the shop's own data instead: what is entered now is meant for testing only.
      console.error('Testing could not be started:', err);
      shopProblem = TESTING_PROBLEM;
      return;
    }
  } else {
    try {
      const kept = endTesting(livePath());
      if (kept) console.log(`Testing is over; its data was put aside: ${kept}`);
    } catch (err) {
      console.error('Testing data could not be put aside:', err);
    }
  }
  const path = databasePath();
  try {
    db = openDatabase(path, {
      // Before a newer app changes the data: a safety copy of it as it was.
      beforeMigrate: (d) => safetyCopyBeforeMigrate(d, path, safetyDir(), `before-${app.getVersion()}`),
    });
  } catch (err) {
    // The data stays exactly as it was (migrations run in one transaction). No sync starts.
    console.error(err);
    shopProblem = err instanceof MigrationError ? 'Update problem, call support.' : `The shop data could not be opened, call support. (${(err as Error).message})`;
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
  // Once: every item gets its purchase price into the dated price history (profit of past days
  // keeps the price of that day). Only the computer does it; the phones get the rows by sync.
  try {
    const added = ensurePriceHistory(db, ds, isoDate());
    if (added) console.log(`Purchase price history started for ${added} items`);
  } catch (err) {
    console.error('Purchase price history start failed (nothing changed):', err);
  }
  api = createApi(db, ds);
  if (isTesting()) return; // nothing entered while testing is sent anywhere
  // Google Drive backup and sync: starts only if this computer is set up and signed in.
  const shopDb = db;
  backup = new BackupService({
    db: shopDb,
    ds,
    userData: app.getPath('userData'),
    isPackaged: app.isPackaged,
    env: process.env,
    shopName: () => getBusinessProfile(shopDb).name,
    shopId: () => license.status.shopId ?? license.shopCode(),
    onStatus: () => win?.webContents.send('backup:changed'),
    log: (m) => console.log(`[backup] ${m}`),
  });
  backup.start();
}

/** Reads the lists again and applies the result: opens a shop turned on, closes one turned off. */
async function recheckLicense(): Promise<void> {
  try {
    await license.checkRevocation();
    await license.checkShopList();
    license.refresh();
  } catch (err) {
    console.error(err);
  }
  // The data of one mode could not be opened, and ArsalSoft now set the other: try that one.
  if (shopProblem && license.status.unlocked && wantedMode() !== openMode) shopProblem = null;
  const next = afterCheck(license.status.unlocked, !!db, lockPending);
  lockPending = next === 'pending'; // never yank the screen from an open bill: it locks once saved or closed
  if (next === 'open' && !shopProblem) {
    openShop();
    if (!shopProblem) updates?.start();
  }
  notifyLicense();
}

function closeShopForLock(): void {
  lockPending = false;
  backup?.stop();
  backup = null;
  db?.close();
  db = null;
  ds = null;
  api = null;
  session = null;
}

let switching: Promise<void> | null = null;
/** Closes the open data and opens the other (testing copy / the shop's own). The screen asks once no bill is open. */
function switchMode(): Promise<void> {
  if (!modeWaiting()) return switching ?? Promise.resolve();
  switching ??= (async () => {
    try {
      await backup?.finish(15_000); // a change just sent is marked as sent before the data closes
      await localBackupRunning;
      closeShopForLock();
      openShop();
    } finally {
      switching = null;
    }
  })();
  return switching;
}

function licenseView(): LicenseView {
  return {
    ...license.status,
    mode: db || shopProblem ? openMode : wantedMode(),
    modePending: modeWaiting() ? wantedMode() : null,
    phone: ARSALSOFT_PHONE,
    publicKeyIsTest: PUBLIC_KEY_IS_TEST,
    packaged: app.isPackaged,
    weakMachineCode: license.isWeakMachineCode,
    lastRevocationCheckAt: license.lastRevocationCheckAt,
    lockPending,
  };
}

const notifyLicense = () => win?.webContents.send('license:changed');

const iconPath = join(__dirname, '../../resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

/** The shop's own database: SHOP_BILLING_DB if set (scripts, on a copy), else the app data folder. */
function livePath(): string {
  return process.env.SHOP_BILLING_DB || join(app.getPath('userData'), 'shop-billing.db');
}

/** The database that is open: the shop's own, or the testing copy. */
function databasePath(): string {
  return isTesting() ? testingPaths(livePath()).db : livePath();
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
    ipcMain.handle('license:checkNow', async () => {
      await recheckLicense();
      return licenseView();
    });
    ipcMain.handle('license:setShopCode', async (_e, code: string) => {
      try {
        license.setShopCode(String(code ?? ''));
      } catch (err) {
        return { ok: false, error: (err as Error).message, status: licenseView() };
      }
      await recheckLicense();
      backup?.updatePhonePass(); // the pass carries the shop code
      return { ok: true, error: null, status: licenseView() };
    });
    // The screen says no bill is open any more: a turned-off shop locks now.
    ipcMain.handle('license:lockNow', () => {
      if (!license.status.unlocked) closeShopForLock();
      notifyLicense();
      return licenseView();
    });
    // The screen says no bill is open any more: the mode ArsalSoft set opens now.
    ipcMain.handle('license:switchMode', async () => {
      await switchMode();
      notifyLicense();
      return licenseView();
    });
    ipcMain.handle('app:problem', () => shopProblem);

    // Setup day: import the old program's data file into a new database, check it, switch only if clean.
    ipcMain.handle('data:importOld', async () => {
      if (!unlocked() || !db) return { ok: false, error: LOCKED_MESSAGE };
      if (isTesting()) return { ok: false, error: NOT_IN_TESTING };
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
      safetyDir,
      onChange: () => win?.webContents.send('update:changed'),
      log: (m) => console.log(`[update] ${m}`),
    });
    ipcMain.handle('update:status', () => updates!.status());
    ipcMain.handle('update:check', () => {
      void recheckLicense(); // "Check for updates" also brings what ArsalSoft changed for this shop
      return updates!.check();
    });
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
        // the day is closed: the second backup now
        if (method === 'closeDay') void runLocalBackup();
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
    registerReceiptHandlers(() => (loggedIn() ? db : null), () => win, (doc) => (currentSession()?.role === 'salesman' ? (forSalesman('receiptDoc', doc) as typeof doc) : doc));
    // A salesman downloads only sale lists, parties and statements (no purchase prices or reports).
    registerDownloadHandlers(() => (loggedIn() ? db : null), () => win, (req) =>
      currentSession()?.role === 'salesman' && !['bills', 'parties', 'statement'].includes(req.kind) && !(req.kind === 'report' && req.id === 'daySummary')
        ? OWNER_ONLY_MESSAGE
        : null,
    );

    // Backup: answers only while unlocked and the shop is open.
    const withBackup = async <T,>(fn: (b: BackupService) => T | Promise<T>) => {
      if (!unlocked() || !backup) return { ok: false as const, error: unlocked() && isTesting() ? NOT_IN_TESTING : LOCKED_MESSAGE };
      try {
        return { ok: true as const, value: await fn(backup) };
      } catch (err) {
        return { ok: false as const, error: (err as Error).message, code: (err as { code?: string }).code };
      }
    };
    ipcMain.handle('backup:setDeviceName', (_e, name: string) => withBackup((b) => b.setDeviceName(name)));
    ipcMain.handle('backup:downloadDrive', (_e, from: string | null, to: string | null) => withBackup((b) => b.downloadFromDrive(from, to)));
    ipcMain.handle('backup:status', () => (unlocked() && db && isTesting() ? { ok: true as const, value: TESTING_BACKUP } : withBackup((b) => b.status())));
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

    // Second backup (folder / USB drive): owner only
    const ownerOnly = () => (currentSession()?.role === 'salesman' ? OWNER_ONLY_MESSAGE : null);

    // Settings > Phones: the phone pass is made by itself in the app's data folder (owner only);
    // "Save a copy…" saves it where the owner picks. Never Drive or GitHub.
    const phones = phonesHandlers({
      locked: () => (!unlocked() ? LOCKED_MESSAGE : isTesting() ? NOT_IN_TESTING : !backup ? LOCKED_MESSAGE : null),
      session: currentSession,
      backup: () => backup,
      pickTarget: async (fileName) => {
        // scripts (never the installed app) save without the dialog
        if (!app.isPackaged && process.env.ARSALSOFT_DEV_PASS_FILE) return process.env.ARSALSOFT_DEV_PASS_FILE;
        const folder = join(app.getPath('documents'), WINDOW_TITLE);
        mkdirSync(folder, { recursive: true });
        if (!win) return null;
        const r = await dialog.showSaveDialog(win, {
          title: 'Save a copy of the phone pass (keep it private: it opens the shop data)',
          defaultPath: join(folder, fileName),
          filters: [{ name: 'Phone pass', extensions: ['json'] }],
        });
        return r.canceled || !r.filePath ? null : r.filePath;
      },
    });
    for (const [channel, handler] of Object.entries(phones)) ipcMain.handle(channel, handler);
    const localStatus = () => {
      const cfg = readConfig(localBackupConfig());
      return { ...cfg, folderFound: !!cfg.folder && existsSync(cfg.folder), files: listBackups(cfg.folder), keepDays: KEEP_DAYS };
    };
    ipcMain.handle('localBackup:status', () => (ownerOnly() ? null : localStatus()));
    ipcMain.handle('localBackup:chooseFolder', async () => {
      if (ownerOnly() || !win) return localStatus();
      const r = await dialog.showOpenDialog(win, { title: 'Folder for the daily backup (another disk or a USB drive)', properties: ['openDirectory', 'createDirectory'] });
      if (!r.canceled && r.filePaths[0]) {
        writeConfig(localBackupConfig(), { ...readConfig(localBackupConfig()), folder: r.filePaths[0], lastError: null });
        await runLocalBackup();
      }
      return localStatus();
    });
    ipcMain.handle('localBackup:now', async () => {
      if (ownerOnly()) return localStatus();
      await runLocalBackup();
      return localStatus();
    });
    ipcMain.handle('localBackup:restore', async (_e, name: string) => {
      const no = ownerOnly() ?? (isTesting() ? NOT_IN_TESTING : null);
      if (no) return { ok: false, error: no };
      const cfg = readConfig(localBackupConfig());
      const file = cfg.folder ? listBackups(cfg.folder).find((f) => f.name === name) : undefined;
      if (!cfg.folder || !file) return { ok: false, error: 'That backup is not in the folder.' };
      const path = join(cfg.folder, file.name);
      const problem = checkBackupFile(path);
      if (problem) return { ok: false, error: problem };
      try {
        // stop everything that uses the data, put the copy in place, open again
        backup?.stop();
        backup = null;
        db?.close();
        db = null;
        ds = null;
        api = null;
        const kept = restoreLocalBackup(databasePath(), path, safetyDir());
        openShop();
        return { ok: true, keptAt: kept, day: file.day };
      } catch (err) {
        console.error(err);
        if (!db) openShop();
        return { ok: false, error: `Restore failed: ${(err as Error).message}` };
      }
    });

    createWindow();
    if (unlocked() && !shopProblem) updates.start();
    // the first start of the day makes the day's second backup
    if (unlocked() && !shopProblem) setTimeout(() => void runLocalBackup(true), 5_000);

    // ArsalSoft's shop list (and the old revocation list) at start and every 10 minutes, online only:
    // offline keeps the last verified result, no timers.
    // (every 5 minutes while locked, so a computer ArsalSoft turns on opens soon)
    scheduleChecks(() => void recheckLicense(), () => !license.status.unlocked);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', async () => {
    // closing: the second backup first (at most 20 seconds)
    await Promise.race([runLocalBackup(), new Promise((r) => setTimeout(r, 20_000))]);
    backup?.stop();
    db?.close();
    db = null;
    app.quit();
  });
}
