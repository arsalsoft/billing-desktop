import { app, BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import { DataService } from '../db/data-service';
import { openDatabase, type Db } from '../db/open';
import type { AppInfo } from '../shared/ipc';

let db: Db | null = null;
let data: DataService | null = null;

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: app.getName(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else win.loadFile(join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(() => {
  // Our own database lives in the user's app data folder.
  db = openDatabase(join(app.getPath('userData'), 'shop-billing.db'));
  data = new DataService(db);

  // The screen gets data only through these handlers; it never sees SQL.
  ipcMain.handle('app:info', (): AppInfo => ({
    productName: app.getName(),
    version: app.getVersion(),
    deviceId: data!.deviceId,
  }));

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  db?.close();
  if (process.platform !== 'darwin') app.quit();
});
