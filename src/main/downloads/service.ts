// Downloads: a list or report as Excel, PDF or CSV, saved into the shop's download folder
// (picked once; default Documents/<app>/Downloads). Work happens here in the main process;
// the screen gets progress messages and stays usable.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { buildExportTable, exportFileBase, type ExportRequest, type ExportTable } from '../../db/exports';
import type { Db } from '../../db/open';
import { receiptShop } from '../../db/queries/receipt';
import { WINDOW_TITLE } from '../../shared/brand';
import type { DownloadFormat, DownloadResult } from '../../shared/ipc';
import { renderReportHtml } from '../../shared/receipt/report-render';
import { fontUrls, htmlToPdf, PrintError, printWithDialog } from '../printing';
import { tableToCsv, tableToXlsx } from './files';

const settingsFile = () => join(app.getPath('userData'), 'downloads.json');
export const defaultDownloadFolder = () => join(app.getPath('documents'), WINDOW_TITLE, 'Downloads');

export function downloadFolder(): string {
  try {
    const f = (JSON.parse(readFileSync(settingsFile(), 'utf8')) as { folder?: string }).folder;
    if (f) return f;
  } catch {
    /* default */
  }
  return defaultDownloadFolder();
}

function setDownloadFolder(folder: string): void {
  writeFileSync(settingsFile(), JSON.stringify({ folder }, null, 2));
}

/** "Sales 2026-12-01 to 2026-12-18.xlsx", or "... (2).xlsx" if that exists already. */
export function uniquePath(folder: string, fileName: string): string {
  const { name, ext } = parse(fileName);
  let p = join(folder, fileName);
  for (let i = 2; existsSync(p); i++) p = join(folder, `${name} (${i})${ext}`);
  return p;
}

/** Writes a finished workbook or table file into the download folder. */
export function saveDownload(baseName: string, ext: string, data: Buffer): string {
  const folder = downloadFolder();
  mkdirSync(folder, { recursive: true });
  const path = uniquePath(folder, `${baseName}.${ext}`);
  writeFileSync(path, data);
  return path;
}

export async function makeDownload(
  db: Db,
  req: ExportRequest,
  format: DownloadFormat,
  progress: (stage: string, done: number, total: number) => void,
): Promise<{ path: string; rows: number }> {
  progress('Collecting rows', 0, 1);
  const table: ExportTable = buildExportTable(db, req);
  const total = table.rows.length;
  let data: Buffer;
  if (format === 'xlsx') {
    data = await tableToXlsx(table, receiptShop(db).name, (d, t) => progress('Writing Excel', d, t));
  } else if (format === 'csv') {
    if (req.kind !== 'records') throw new Error('CSV is for the Records screen.');
    data = tableToCsv(table);
  } else {
    progress('Making the PDF', 0, total);
    data = await htmlToPdf(renderReportHtml(table, receiptShop(db), fontUrls()), 'a4');
  }
  progress('Saving', total, total);
  return { path: saveDownload(exportFileBase(table), format, data), rows: total };
}

export function registerDownloadHandlers(
  getDb: () => Db | null,
  mainWindow: () => BrowserWindow | null,
  /** A message when the logged-in user may not download this (null = allowed). */
  denied: (req: ExportRequest) => string | null = () => null,
): void {
  ipcMain.handle('download:run', async (_e, req: ExportRequest, format: DownloadFormat): Promise<DownloadResult> => {
    const db = getDb();
    if (!db) return { ok: false, error: 'This computer is not activated.' };
    const no = denied(req);
    if (no) return { ok: false, error: no };
    try {
      const r = await makeDownload(db, req, format, (stage, done, total) => mainWindow()?.webContents.send('download:progress', { stage, done, total }));
      return { ok: true, path: r.path, rows: r.rows };
    } catch (err) {
      console.error(err);
      return { ok: false, error: `The download could not be made: ${(err as Error).message}` };
    }
  });
  // Print a list (Bills and others): the same table as the PDF download, through the print dialog.
  ipcMain.handle('download:print', async (_e, req: ExportRequest): Promise<{ ok: boolean; error?: string }> => {
    const db = getDb();
    if (!db) return { ok: false, error: 'This computer is not activated.' };
    const no = denied(req);
    if (no) return { ok: false, error: no };
    try {
      const table = buildExportTable(db, req);
      const ok = await printWithDialog(renderReportHtml(table, receiptShop(db), fontUrls()));
      return { ok };
    } catch (err) {
      return { ok: false, error: err instanceof PrintError ? err.message : `Could not print: ${(err as Error).message}` };
    }
  });
  ipcMain.handle('download:folder', () => downloadFolder());
  ipcMain.handle('download:chooseFolder', async () => {
    const win = mainWindow();
    const r = win
      ? await dialog.showOpenDialog(win, { defaultPath: downloadFolder(), properties: ['openDirectory', 'createDirectory'] })
      : { canceled: true, filePaths: [] as string[] };
    if (r.canceled || !r.filePaths[0]) return downloadFolder();
    setDownloadFolder(r.filePaths[0]);
    return r.filePaths[0];
  });
  ipcMain.handle('download:openFile', async (_e, path: string) => {
    // Only files in the download folder, opened with the computer's own program (Excel, PDF reader).
    if (typeof path === 'string' && path.startsWith(downloadFolder()) && existsSync(path)) return (await shell.openPath(path)) || null;
    return 'File not found.';
  });
  ipcMain.handle('download:showFile', (_e, path: string) => {
    if (typeof path === 'string' && path.startsWith(downloadFolder())) shell.showItemInFolder(path);
    else {
      mkdirSync(downloadFolder(), { recursive: true });
      void shell.openPath(downloadFolder());
    }
  });
}
