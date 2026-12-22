// Is a printer able to print right now? Best effort: a warning only, the job is still sent.
import { execFile } from 'node:child_process';

export type PrinterHealth = 'ok' | 'offline' | 'error' | 'unknown';

// Windows PRINTER_STATUS_* bits that mean the printer cannot print now.
const WIN_OFFLINE = 0x00000080 | 0x00400000 | 0x00001000; // offline, not available, server unknown
const WIN_ERROR = 0x00000002 | 0x00000008 | 0x00000010 | 0x00040000 | 0x00000001; // error, jam, paper out, no toner, paused

/**
 * Printers that only make a file (Microsoft Print to PDF, XPS, Fax, OneNote ...). Printing to one
 * opens a "save as" window instead of giving a receipt, so the app never prints to them.
 */
export const isVirtualPrinter = (name: string): boolean => /pdf|xps|onenote|\bfax\b|anydesk|teamviewer|document writer/i.test(name);

/** Status from the options Electron's printer list gives (keys differ per platform). */
export function healthFromOptions(options: Record<string, string> | undefined): PrinterHealth {
  const o = options ?? {};
  // CUPS (macOS / Linux): printer-state 3 idle, 4 printing, 5 stopped.
  const cups = o['printer-state'];
  if (cups === '5') return 'offline';
  if (cups === '3' || cups === '4') return 'ok';
  // Windows: a PRINTER_STATUS bit mask when present.
  const raw = o['printer-status'] ?? o['status'];
  if (raw !== undefined && /^\d+$/.test(raw)) {
    const bits = Number(raw);
    if (bits & WIN_OFFLINE) return 'offline';
    if (bits & WIN_ERROR) return 'error';
    return 'ok';
  }
  return 'unknown';
}

/** Get-Printer's PrinterStatus text ('Normal', 'Offline', 'Error', 'Paused', ...) to health. */
export function healthFromWindowsText(text: string): PrinterHealth {
  const t = text.trim().toLowerCase();
  if (!t) return 'unknown';
  if (t === 'normal' || t === 'printing' || t === 'idle' || t === 'warmup' || t === 'processing') return 'ok';
  if (t.includes('offline') || t.includes('notavailable') || t.includes('serverunknown')) return 'offline';
  if (t.includes('error') || t.includes('paperjam') || t.includes('paperout') || t.includes('paused') || t.includes('toner')) return 'error';
  return 'unknown';
}

/** Windows only: the name of the system's default printer (Electron does not say). null if unknown. */
export function windowsDefaultPrinter(timeoutMs = 4000): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_Printer -Filter "Default=TRUE").Name'],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout) => resolve(err ? null : String(stdout).trim() || null),
    );
  });
}

/** Windows only: ask the print spooler. The name goes in an environment variable, never into the command text. */
export function windowsPrinterHealth(name: string, timeoutMs = 4000): Promise<PrinterHealth> {
  if (process.platform !== 'win32') return Promise.resolve('unknown');
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-Printer -Name $env:ARSALSOFT_PRINTER -ErrorAction Stop).PrinterStatus'],
      { timeout: timeoutMs, windowsHide: true, env: { ...process.env, ARSALSOFT_PRINTER: name } },
      (err, stdout) => resolve(err ? 'unknown' : healthFromWindowsText(String(stdout))),
    );
  });
}
