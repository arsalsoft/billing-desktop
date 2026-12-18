// A list or report as an A4 PDF page set: the shop's name and logo, the title, date range and
// filters, the table (its header repeats on every page), totals and page numbers.
// The shop only: no software branding (same rule as receipts).
import type { Cell, ExportColumn, ExportTable } from '../../db/exports';
import { formatAmount, formatDate, formatQty, formatTime } from '../format';
import { esc } from './render';
import type { ReceiptShop } from './types';

const ARABIC_RANGE = 'U+0600-06FF, U+0750-077F, U+0870-08FF, U+200C-200E, U+FB50-FDFF, U+FE70-FEFF';

export function cellText(c: ExportColumn, v: Cell): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'string' && c.type !== 'text' && c.type !== 'date') return v; // labels in totals rows
  switch (c.type) {
    case 'money':
      return formatAmount(Number(v));
    case 'qty':
      return formatQty(Number(v));
    case 'percent':
      return `${Number(v).toFixed(2)}%`;
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? formatDate(String(v)) : String(v);
    case 'time':
      return typeof v === 'number' ? formatTime(v) : String(v);
    default:
      return String(v);
  }
}

export const numeric = (c: ExportColumn) => c.type === 'money' || c.type === 'qty' || c.type === 'number' || c.type === 'percent';

export function renderReportHtml(t: ExportTable, shop: ReceiptShop, fonts: { regular: string; bold: string }): string {
  const label = `${t.title} · ${t.rangeText}`.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/</g, '\\3C ');
  const head = `<tr>${t.columns.map((c) => `<th class="${numeric(c) ? 'num' : ''}">${esc(c.header)}</th>`).join('')}</tr>`;
  const body = t.rows
    .map((r) => `<tr class="${typeof r._style === 'string' ? esc(r._style) : ''}">${t.columns.map((c) => `<td class="${numeric(c) ? 'num' : ''}"><span class="tx" dir="auto">${esc(cellText(c, r[c.key] ?? null))}</span></td>`).join('')}</tr>`)
    .join('\n');
  const totals = t.totals
    ? `<tfoot><tr>${t.columns.map((c) => `<td class="${numeric(c) ? 'num' : ''}">${esc(cellText(c, t.totals![c.key] ?? null))}</td>`).join('')}</tr></tfoot>`
    : '';
  const empty = t.rows.length === 0 ? `<tr><td colspan="${t.columns.length}" class="empty">Nothing in this range.</td></tr>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(t.title)}</title><style>
@font-face { font-family: 'ReceiptUrdu'; src: url('${fonts.regular}') format('woff2'); font-weight: 400; unicode-range: ${ARABIC_RANGE}; }
@font-face { font-family: 'ReceiptUrdu'; src: url('${fonts.bold}') format('woff2'); font-weight: 700; unicode-range: ${ARABIC_RANGE}; }
@page { size: A4 ${t.landscape ? 'landscape' : 'portrait'}; margin: 12mm 10mm 14mm;
  @bottom-right { content: "${label} · Page " counter(page) " of " counter(pages); font-family: Arial, sans-serif; font-size: 8px; color: #444; } }
* { box-sizing: border-box; }
body { margin: 0; font-family: 'ReceiptUrdu', 'Segoe UI', Arial, Helvetica, sans-serif; font-size: 10px; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.tx { unicode-bidi: isolate; }
.ph { display: flex; gap: 4mm; align-items: center; border-bottom: 2px solid #000; padding-bottom: 2.5mm; margin-bottom: 3mm; }
.ph img { max-height: 16mm; max-width: 40mm; }
.shop { font-size: 16px; font-weight: 700; }
.title { margin-left: auto; text-align: right; }
.title b { font-size: 14px; display: block; }
.filters { margin-bottom: 2mm; color: #333; }
table { border-collapse: collapse; width: 100%; }
thead { display: table-header-group; }
tfoot { display: table-row-group; }
th { text-align: left; border-bottom: 1px solid #000; padding: 1.2mm 1.2mm; font-weight: 700; background: #f0f0f0; }
td { padding: 0.9mm 1.2mm; border-bottom: 1px solid #ddd; vertical-align: top; }
tr { break-inside: avoid; }
.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
tfoot td { font-weight: 700; border-top: 1.5px solid #000; border-bottom: 0; }
.notes { margin-top: 3mm; display: flex; flex-wrap: wrap; gap: 2mm 6mm; font-weight: 600; }
.empty { text-align: center; color: #555; padding: 6mm; }
tr.section td { font-weight: 700; background: #f4f4f4; }
tr.total td { font-weight: 700; border-top: 1px solid #000; }
tr.indent td:first-child { padding-left: 6mm; }
</style></head><body>
<header class="ph">
  ${shop.logoDataUrl ? `<img src="${esc(shop.logoDataUrl)}" alt="">` : ''}
  <div><div class="shop"><span class="tx" dir="auto">${esc(shop.name)}</span></div>
  <div>${esc([shop.phone, shop.address].filter(Boolean).join(' · '))}</div></div>
  <div class="title"><b>${esc(t.title)}</b>${esc(t.rangeText)}</div>
</header>
${t.filters.length ? `<div class="filters">${t.filters.map((f) => `<span class="tx" dir="auto">${esc(f)}</span>`).join(' · ')}</div>` : ''}
<table><thead>${head}</thead><tbody>${body}${empty}</tbody>${totals}</table>
${t.notes.length ? `<div class="notes">${t.notes.map((n) => `<span>${esc(n)}</span>`).join('')}</div>` : ''}
</body></html>`;
}
