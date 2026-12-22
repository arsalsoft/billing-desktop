// IPC for receipts: printers list, print, save as PDF, share (PDF + open folder).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { app, clipboard, ipcMain, shell, type BrowserWindow } from 'electron';
import type { Db } from '../db/open';
import { buildReceipt, getReceiptSettings } from '../db/queries/receipt';
import { renderReceiptHtml } from '../shared/receipt/render';
import type { Paper, ReceiptDoc, ReceiptRequest, ReceiptSettings } from '../shared/receipt/types';
import { isThermal, receiptFileName } from '../shared/receipt/types';
import { WINDOW_TITLE } from '../shared/brand';
import { reminderMessages } from '../db/api';
import { partiesOwed } from '../db/reports/business';
import { isoDate } from '../shared/format';
import { fontUrls, htmlToPdf, listPrinters, PrintError, printHtml } from './printing';

export type ReceiptResult = { ok: true; path?: string; warning?: string } | { ok: false; error: string; code?: string };

export interface ReceiptCallOptions {
  /** Use this paper instead of the one in settings. */
  paper?: Paper;
  /** PDF only: write here instead of the receipts folder (must be an absolute .pdf path). */
  filePath?: string;
}

/** Folder for shared PDFs: Documents/<app>/Receipts. */
const receiptsDir = () => join(app.getPath('documents'), WINDOW_TITLE, 'Receipts');

/** Statements are page documents: A5 if the shop prints on A5, else A4. */
function paperFor(doc: ReceiptDoc, settings: ReceiptSettings, override?: Paper): Paper {
  if (override) return override;
  if (doc.kind === 'statement') return settings.paper === 'a5' ? 'a5' : 'a4';
  return settings.paper;
}

function prepare(getDb: () => Db | null, req: ReceiptRequest, override?: Paper) {
  const db = getDb();
  if (!db) throw new PrintError('This computer is not activated.');
  const built = buildReceipt(db, req);
  if (!built) throw new PrintError('This entry was not found.');
  const doc = visible(built);
  const settings = getReceiptSettings(db);
  const paper = paperFor(doc, settings, override);
  const html = renderReceiptHtml(doc, settings, { paper, fonts: fontUrls() });
  return { doc, settings, paper, html };
}

/** Writes the file; when the old one is open in a PDF reader (Windows locks it), under the next free name. */
function writePdf(file: string, data: Buffer): string {
  try {
    writeFileSync(file, data);
    return file;
  } catch (err) {
    if (!['EBUSY', 'EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '') || !existsSync(file)) throw err;
  }
  let n = 2;
  const other = () => file.replace(/\.pdf$/i, ` (${n}).pdf`);
  while (existsSync(other())) n++;
  writeFileSync(other(), data);
  return other();
}

/** Saves the PDF in the receipts folder; nobody is asked for a name or a folder. */
async function savePdf(getDb: () => Db | null, req: ReceiptRequest, opts: ReceiptCallOptions = {}): Promise<string> {
  const { doc, settings, paper, html } = prepare(getDb, req, opts.paper);
  let file = opts.filePath;
  if (file !== undefined && (!isAbsolute(file) || !file.toLowerCase().endsWith('.pdf'))) {
    throw new PrintError('A PDF path must be a full path ending in .pdf.');
  }
  if (!file) {
    const dir = receiptsDir();
    mkdirSync(dir, { recursive: true });
    file = join(dir, receiptFileName(doc, settings));
  }
  return writePdf(file, await htmlToPdf(html, paper));
}

/** What the person at the screen may see of a receipt (a salesman: no purchase prices). */
let visible: (doc: ReceiptDoc) => ReceiptDoc = (doc) => doc;

const fail = (err: unknown): ReceiptResult => {
  if (!(err instanceof PrintError)) console.error(err);
  return err instanceof PrintError
    ? { ok: false, error: err.message, code: err.code }
    : { ok: false, error: `Could not make the receipt: ${(err as Error).message}`, code: 'other' };
};

/** getDb returns null while the app is locked: then nothing prints. */
export function registerReceiptHandlers(getDb: () => Db | null, mainWindow: () => BrowserWindow | null, view: (doc: ReceiptDoc) => ReceiptDoc): void {
  visible = view;
  let lastPdf: string | null = null;
  ipcMain.handle('receipt:printers', () => listPrinters(mainWindow()));

  // WhatsApp reminders (sent by hand): for each party a statement PDF from its oldest unpaid
  // bill, and the shop's message with the amount due. The messages go to the clipboard (and a
  // text file next to the PDFs), then the folder opens.
  ipcMain.handle('reminder:make', async (_e, partyIds: string[]): Promise<{ ok: true; folder: string; count: number; text: string } | { ok: false; error: string }> => {
    const db = getDb();
    if (!db) return { ok: false, error: 'This computer is not activated.' };
    try {
      const today = isoDate();
      const list = reminderMessages(db, Array.isArray(partyIds) ? partyIds : [], today);
      if (list.length === 0) return { ok: false, error: 'Nobody picked owes money.' };
      const oldest = new Map(partiesOwed(db, today).map((p) => [p.partyId, p.bills[0]?.date ?? today]));
      const folder = join(receiptsDir(), '..', 'Reminders', today);
      mkdirSync(folder, { recursive: true });
      for (const r of list) {
        const name = `${r.name.replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 60) || 'party'} statement.pdf`;
        await savePdf(getDb, { kind: 'statement', partyId: r.partyId, from: oldest.get(r.partyId) ?? today, to: today }, { filePath: join(folder, name) });
      }
      const text = list.length === 1 ? list[0].message : list.map((r) => `${r.name}${r.phone ? ` (${r.phone})` : ''}\n${r.message}`).join('\n\n----------\n\n');
      writeFileSync(join(folder, 'messages.txt'), text, 'utf8');
      clipboard.writeText(text);
      void shell.openPath(folder);
      return { ok: true, folder, count: list.length, text };
    } catch (err) {
      console.error(err);
      return { ok: false, error: `Could not make the reminders: ${(err as Error).message}` };
    }
  });

  ipcMain.handle('receipt:print', async (_e, req: ReceiptRequest, opts: ReceiptCallOptions = {}): Promise<ReceiptResult> => {
    try {
      const { doc, settings, paper, html } = prepare(getDb, req, opts.paper);
      const printer = isThermal(paper) ? settings.thermalPrinter : settings.pagePrinter;
      const r = await printHtml(html, { paper, printer, copies: doc.kind === 'statement' ? 1 : settings.copies }, mainWindow());
      return { ok: true, warning: r.warning };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('receipt:pdf', async (_e, req: ReceiptRequest, opts: ReceiptCallOptions = {}): Promise<ReceiptResult> => {
    try {
      lastPdf = await savePdf(getDb, req, opts);
      return { ok: true, path: lastPdf };
    } catch (err) {
      return fail(err);
    }
  });

  ipcMain.handle('receipt:share', async (_e, req: ReceiptRequest, opts: ReceiptCallOptions = {}): Promise<ReceiptResult> => {
    try {
      lastPdf = await savePdf(getDb, req, { paper: opts.paper });
      shell.showItemInFolder(lastPdf);
      return { ok: true, path: lastPdf };
    } catch (err) {
      return fail(err);
    }
  });

  // The PDF just made, opened with the computer's own PDF reader (never a path from the screen).
  ipcMain.handle('receipt:openPdf', async () => {
    if (lastPdf && existsSync(lastPdf)) await shell.openPath(lastPdf);
  });
}
