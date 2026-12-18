// "Download from Google Drive": the day sheets this computer made for a date range,
// exported from Drive (files.export works for files the app made) and joined into one
// workbook: one tab per kind (Sales, Payments, ...), each day's rows one after another.
import ExcelJS from 'exceljs';
import type { Db } from '../../db/open';
import { DAY_HEADERS, DAY_TABS } from './daysheet';
import { GoogleError, type GoogleApi } from './google-api';

export class DriveDownloadError extends Error {
  constructor(
    message: string,
    readonly code: 'not-connected' | 'offline' | 'no-sheets',
  ) {
    super(message);
  }
}

export interface DriveDownload {
  data: Buffer;
  days: string[];
  /** Day sheets this computer made but Drive no longer has (deleted or moved by someone). */
  missing: string[];
}

export function daySheetsInRange(db: Db, from: string | null, to: string | null): { date: string; fileId: string }[] {
  return (db.prepare(`SELECT key, file_id FROM sync_files WHERE key LIKE 'daysheet:%' ORDER BY key`).all() as { key: string; file_id: string }[])
    .map((r) => ({ date: r.key.slice('daysheet:'.length), fileId: r.file_id }))
    .filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
}

export async function downloadDaySheets(db: Db, api: GoogleApi | null, from: string | null, to: string | null): Promise<DriveDownload> {
  if (!api) throw new DriveDownloadError('Google Drive is not connected. Use Download (Excel) on the Records screen for a copy from this computer.', 'not-connected');
  const sheets = daySheetsInRange(db, from, to);
  if (sheets.length === 0) throw new DriveDownloadError('This computer has not made any day sheets in Drive for these dates.', 'no-sheets');

  const out = new ExcelJS.Workbook();
  const tabs = new Map(DAY_TABS.map((t) => {
    const ws = out.addWorksheet(t);
    ws.addRow(['Day', ...DAY_HEADERS[t]]).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    return [t as string, ws];
  }));
  const days: string[] = [];
  const missing: string[] = [];
  for (const s of sheets) {
    let buf: Buffer;
    try {
      buf = await api.exportXlsx(s.fileId);
    } catch (err) {
      const kind = (err as GoogleError).kind ?? (err as { kind?: string }).kind;
      if (kind === 'offline') throw new DriveDownloadError('No internet connection. Use Download (Excel) on the Records screen for a copy from this computer.', 'offline');
      if (kind === 'auth') throw new DriveDownloadError('Google sign-in has ended. Connect again in Settings > Backup.', 'not-connected');
      if ((err as GoogleError).status === 404) {
        missing.push(s.date);
        continue;
      }
      throw err;
    }
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    for (const ws of wb.worksheets) {
      const target = tabs.get(ws.name);
      if (!target) continue;
      ws.eachRow((row, n) => {
        if (n === 1) return; // header
        const values = (row.values as unknown[]).slice(1);
        target.addRow([s.date, ...values]);
      });
    }
    days.push(s.date);
  }
  return { data: Buffer.from(await out.xlsx.writeBuffer()), days, missing };
}
