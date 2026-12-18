// Excel and CSV files from an export table. Excel: real numbers and dates, Urdu kept.
import ExcelJS from 'exceljs';
import type { Cell, ExportColumn, ExportTable } from '../../db/exports';
import { cellText } from '../../shared/receipt/report-render';

/** The value Excel gets: numbers as numbers (rupees, quantities), dates as dates. */
export function excelValue(c: ExportColumn, v: Cell): string | number | Date | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string' && c.type !== 'text' && c.type !== 'date') return v; // a label in a totals row
  switch (c.type) {
    case 'money':
      return Number(v) / 100;
    case 'qty':
      return Number(v) / 1000;
    case 'number':
      return Number(v);
    case 'percent':
      return Number(v) / 100;
    case 'date': {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
      return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : String(v);
    }
    case 'time':
      return typeof v === 'number' ? cellText(c, v) : String(v);
    default:
      return String(v);
  }
}

/**
 * Excel keeps real numbers; these show them in lakh / crore (1,23,45,678.00).
 * Excel allows two conditions, so a negative below -1 lakh shows 3-digit groups.
 */
export const INDIAN_MONEY_FORMAT = '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00';
export const INDIAN_QTY_FORMAT = '[>=10000000]##\\,##\\,##\\,##0.00#;[>=100000]##\\,##\\,##0.00#;##,##0.00#';

const FORMATS: Partial<Record<ExportColumn['type'], string>> = {
  money: INDIAN_MONEY_FORMAT,
  qty: INDIAN_QTY_FORMAT,
  number: '0',
  percent: '0.00%',
  date: 'dd/mm/yyyy',
};

/** Excel sheet names: at most 31 characters, no []:*?/\ */
const sheetName = (title: string) => title.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31) || 'Sheet';

export async function tableToXlsx(t: ExportTable, shopName: string, progress?: (done: number, total: number) => void): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const ws = wb.addWorksheet(sheetName(t.title));
  ws.addRow([`${shopName} · ${t.title}`]).font = { bold: true, size: 14 };
  ws.addRow([t.rangeText]);
  ws.addRow([t.filters.join(' · ')]);
  ws.addRow([]);
  const headerRow = ws.addRow(t.columns.map((c) => c.header));
  headerRow.font = { bold: true };
  headerRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF2F7' } };
    cell.border = { bottom: { style: 'thin' } };
  });
  t.columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.width ?? 14;
    if (FORMATS[c.type]) col.numFmt = FORMATS[c.type]!;
  });
  ws.views = [{ state: 'frozen', ySplit: 5 }];
  ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: t.columns.length } };

  const total = t.rows.length;
  for (let i = 0; i < total; i++) {
    const r = t.rows[i];
    const row = ws.addRow(t.columns.map((c) => excelValue(c, r[c.key] ?? null)));
    if (r._style === 'section' || r._style === 'total') row.font = { bold: true };
    if (i % 1000 === 999) {
      progress?.(i + 1, total);
      await new Promise((res) => setImmediate(res)); // keep the app answering
    }
  }
  if (t.totals) {
    const tr = ws.addRow(t.columns.map((c) => excelValue(c, t.totals![c.key] ?? null)));
    tr.font = { bold: true };
    tr.eachCell((cell) => (cell.border = { top: { style: 'thin' } }));
  }
  if (t.notes.length) {
    ws.addRow([]);
    for (const n of t.notes) ws.addRow([n]).font = { bold: true };
  }
  progress?.(total, total);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const csvCell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** CSV with plain numbers (no grouping) and ISO dates; a byte-order mark keeps Urdu right in Excel. */
export function tableToCsv(t: ExportTable): Buffer {
  const plain = (c: ExportColumn, v: Cell): string => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string' && c.type !== 'text' && c.type !== 'date') return v;
    if (c.type === 'money') return (Number(v) / 100).toFixed(2);
    if (c.type === 'qty') return String(Number(v) / 1000);
    if (c.type === 'time') return cellText(c, v);
    return String(v);
  };
  const lines = [t.columns.map((c) => csvCell(c.header)).join(',')];
  for (const r of t.rows) lines.push(t.columns.map((c) => csvCell(plain(c, r[c.key] ?? null))).join(','));
  if (t.totals) lines.push(t.columns.map((c) => csvCell(plain(c, t.totals![c.key] ?? null))).join(','));
  return Buffer.from('\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');
}
