// Printing and PDF with Electron's own printing (no outside service).
// The receipt HTML is loaded in a hidden window; thermal pages get the exact paper
// width and the measured content height, so long receipts print as one strip.

import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';
import type { Paper } from '../shared/receipt/types';
import { isThermal } from '../shared/receipt/types';
import { healthFromOptions, isVirtualPrinter, windowsDefaultPrinter, windowsPrinterHealth, type PrinterHealth } from './printer-status';

/** Why printing could not start: the screen offers different help for each. */
export type PrintErrorCode = 'no-printer' | 'not-found' | 'failed' | 'other';

export class PrintError extends Error {
  constructor(
    message: string,
    readonly code: PrintErrorCode = 'other',
  ) {
    super(message);
  }
}

const MM_PER_INCH = 25.4;
const PX_PER_MM = 96 / MM_PER_INCH;

/** Paper width in mm. */
const widthMm = (paper: Paper) => (paper === 'thermal80' ? 80 : paper === 'thermal58' ? 58 : paper === 'a4' ? 210 : 148);

export function resourcesDir(): string {
  // out/main -> app root -> resources (works inside the packed app too)
  return join(__dirname, '../../resources');
}

export function fontUrls(): { regular: string; bold: string } {
  const dir = join(resourcesDir(), 'fonts');
  return {
    regular: pathToFileURL(join(dir, 'NotoNaskhArabic-Regular.woff2')).href,
    bold: pathToFileURL(join(dir, 'NotoNaskhArabic-Bold.woff2')).href,
  };
}

export interface PrinterEntry {
  name: string;
  displayName: string;
  isDefault: boolean;
  offline: boolean;
  health: PrinterHealth;
  /** Makes a file instead of paper (Print to PDF, XPS, Fax): never printed to by itself */
  virtual: boolean;
}

/**
 * Printers known to the system. "Default" and "offline" come from the platform's own
 * printer options when it gives them (CUPS on macOS / Linux); Windows does not report
 * status here, so an offline Windows printer is only noticed if the print job fails.
 */
export async function listPrinters(win: BrowserWindow | null): Promise<PrinterEntry[]> {
  const wc = (win ?? BrowserWindow.getAllWindows()[0])?.webContents;
  if (!wc) return [];
  const list = await wc.getPrintersAsync();
  return list.map((p) => {
    const o = (p.options ?? {}) as Record<string, string>;
    return {
      name: p.name,
      displayName: p.displayName || p.name,
      isDefault: o['is-default'] === 'true' || o['isDefault'] === 'true',
      offline: healthFromOptions(o) === 'offline',
      health: healthFromOptions(o),
      virtual: isVirtualPrinter(p.name) || isVirtualPrinter(p.displayName ?? ''),
    };
  });
}

/** The printer to use when the shop has not picked one: the system's default if it is a real one, else the first real one. */
async function automaticPrinter(real: PrinterEntry[]): Promise<PrinterEntry> {
  const known = real.find((p) => p.isDefault);
  if (known || real.length === 1) return known ?? real[0];
  const name = await windowsDefaultPrinter();
  return real.find((p) => p.name === name) ?? real[0];
}

/** Loads the HTML in a hidden window and waits for fonts and images. Returns the window and content height (px). */
export async function loadHidden(html: string, paper: Paper): Promise<{ win: BrowserWindow; heightPx: number; cleanup: () => void }> {
  const dir = join(app.getPath('temp'), 'arsalsoft-receipts');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${randomUUID()}.html`);
  writeFileSync(file, html, 'utf8');
  const win = new BrowserWindow({
    show: false,
    width: Math.ceil(widthMm(paper) * PX_PER_MM),
    height: 100, // small, so the measured height is the receipt's own
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const cleanup = () => {
    if (!win.isDestroyed()) win.destroy();
    rmSync(file, { force: true });
  };
  try {
    await win.loadFile(file);
    const heightPx = (await win.webContents.executeJavaScript(
      `document.fonts.ready
        .then(() => Promise.all([...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))))
        .then(() => Math.ceil(document.body.getBoundingClientRect().height))`,
    )) as number;
    return { win, heightPx, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/** Thermal page height in mm for the content (at least 30 mm). */
const thermalHeightMm = (heightPx: number) => Math.max(30, Math.ceil(heightPx / PX_PER_MM) + 2);

export async function htmlToPdf(html: string, paper: Paper): Promise<Buffer> {
  const { win, heightPx, cleanup } = await loadHidden(html, paper);
  try {
    if (isThermal(paper)) {
      return await win.webContents.printToPDF({
        pageSize: { width: widthMm(paper) / MM_PER_INCH, height: thermalHeightMm(heightPx) / MM_PER_INCH },
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        printBackground: true,
      });
    }
    // A4 / A5: the page size and margins come from the receipt's @page rule.
    return await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true });
  } finally {
    cleanup();
  }
}

export interface PrintOptions {
  paper: Paper;
  /** Printer name; null = system default. */
  printer: string | null;
  copies: number;
}

/**
 * Prints silently. Throws PrintError if it cannot start. Returns a warning when the
 * printer looks offline or in error: the job is still sent (it may print once the
 * printer is back).
 */
export async function printHtml(html: string, opts: PrintOptions, mainWin: BrowserWindow | null): Promise<{ warning?: string }> {
  // "Print to PDF" and the like are no printers: they would ask for a file name and folder.
  const printers = (await listPrinters(mainWin)).filter((p) => !p.virtual);
  if (printers.length === 0) {
    throw new PrintError('No printer is connected to this computer. The entry is saved; the receipt can be shown on the screen or saved as a PDF.', 'no-printer');
  }
  // A chosen printer must exist; with none chosen the job goes to the system's default printer.
  const chosen = opts.printer && !isVirtualPrinter(opts.printer) ? opts.printer : null;
  const target = chosen ? printers.find((p) => p.name === chosen) : await automaticPrinter(printers);
  if (!target) {
    throw new PrintError(`Printer "${chosen}" was not found. Pick a printer in Settings > Receipt. The entry is saved.`, 'not-found');
  }
  let warning: string | undefined;
  let health = target.health;
  if (health === 'unknown') health = await windowsPrinterHealth(target.name);
  if (health === 'offline' || health === 'error') {
    warning = `Printer "${target.displayName}" looks ${health === 'offline' ? 'offline' : 'in error'}. The bill is saved; if nothing prints, print again later from Bills.`;
  }

  const { win, heightPx, cleanup } = await loadHidden(html, opts.paper);
  try {
    const thermal = isThermal(opts.paper);
    await new Promise<void>((resolve, reject) => {
      win.webContents.print(
        {
          silent: true,
          deviceName: target.name,
          copies: Math.max(1, Math.min(9, opts.copies)),
          printBackground: true,
          margins: thermal ? { marginType: 'none' } : { marginType: 'default' },
          pageSize: thermal
            ? { width: widthMm(opts.paper) * 1000, height: thermalHeightMm(heightPx) * 1000 } // microns
            : opts.paper === 'a4'
              ? 'A4'
              : 'A5',
        },
        (success, reason) => {
          if (success) resolve();
          else reject(new PrintError(`Printing failed (${reason || 'unknown reason'}). The entry is saved; print it again from Bills.`, 'failed'));
        },
      );
    });
  } finally {
    cleanup();
  }
  return { warning };
}

/** Opens the system print dialog for an A4 document (lists): the user picks the printer. */
export async function printWithDialog(html: string): Promise<boolean> {
  if ((await listPrinters(null)).every((p) => p.virtual)) {
    throw new PrintError('No printer is connected to this computer. Use Download to save it as a PDF.', 'no-printer');
  }
  const { win, cleanup } = await loadHidden(html, 'a4');
  try {
    return await new Promise<boolean>((resolve) => {
      win.webContents.print({ silent: false, printBackground: true, pageSize: 'A4' }, (success) => resolve(success));
    });
  } finally {
    cleanup();
  }
}
