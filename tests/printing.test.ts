import { describe, expect, it } from 'vitest';
import { healthFromOptions, healthFromWindowsText, isVirtualPrinter } from '../src/main/printer-status';
import { resetNoPrinterNotice, takeNoPrinterNotice } from '../src/renderer/src/printing';

describe('printer status', () => {
  it('reads CUPS and Windows status from the printer options', () => {
    expect(healthFromOptions({ 'printer-state': '3' })).toBe('ok');
    expect(healthFromOptions({ 'printer-state': '5' })).toBe('offline');
    expect(healthFromOptions({ 'printer-status': '0' })).toBe('ok');
    expect(healthFromOptions({ 'printer-status': String(0x80) })).toBe('offline');
    expect(healthFromOptions({ status: String(0x400000) })).toBe('offline');
    expect(healthFromOptions({ 'printer-status': String(0x2) })).toBe('error');
    expect(healthFromOptions({ 'printer-status': String(0x10) })).toBe('error'); // paper out
    expect(healthFromOptions({})).toBe('unknown');
    expect(healthFromOptions(undefined)).toBe('unknown');
  });
  it('reads the Windows spooler text', () => {
    expect(healthFromWindowsText('Normal\r\n')).toBe('ok');
    expect(healthFromWindowsText('Offline')).toBe('offline');
    expect(healthFromWindowsText('Error')).toBe('error');
    expect(healthFromWindowsText('PaperOut')).toBe('error');
    expect(healthFromWindowsText('')).toBe('unknown');
  });
});

describe('printers that only make a file', () => {
  it('are never printed to: Windows would ask for a folder and a file name on every receipt', () => {
    for (const p of ['Microsoft Print to PDF', 'Microsoft XPS Document Writer', 'Fax', 'OneNote (Desktop)', 'Send To OneNote 2016', 'AnyDesk Printer']) expect(isVirtualPrinter(p), p).toBe(true);
    for (const p of ['BlackCopper 80mm Series', 'EPSON TM-T20II Receipt', 'POS-80', 'HP LaserJet 1020', 'XP-58', 'XP-80C']) expect(isVirtualPrinter(p), p).toBe(false);
  });
});

describe('"no printer" message', () => {
  it('shows once per run for printing after save, every time when asked for', () => {
    resetNoPrinterNotice();
    expect(takeNoPrinterNotice(true)).toBe(true);
    expect(takeNoPrinterNotice(true)).toBe(false);
    expect(takeNoPrinterNotice(true)).toBe(false);
    expect(takeNoPrinterNotice(false)).toBe(true); // Ctrl+P / Print button
    resetNoPrinterNotice();
    expect(takeNoPrinterNotice(false)).toBe(true);
    expect(takeNoPrinterNotice(true)).toBe(false); // already said this run
  });
});
