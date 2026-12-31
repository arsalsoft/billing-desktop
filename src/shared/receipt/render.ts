import { BILL_KINDS } from '../bill-kinds';
// Turns a receipt into a self-contained HTML page with print CSS.
// Thermal: exact paper width, no margins, any length. A4 / A5: page margins, the
// lines table header repeats on every page. Shop details only; no software branding.

import { qtyText } from '../entry-items';
import { formatAmount, formatDate, formatPercent, formatQty, formatTime } from '../format';
import type { PaymentReceipt, Paper, ReceiptDoc, ReceiptSettings, SaleReceipt, StatementReceipt } from './types';
import { billTitleOf, isThermal } from './types';

export interface RenderOptions {
  paper: Paper;
  /** URLs of the Urdu-capable font (regular and bold). */
  fonts: { regular: string; bold: string };
}

const ARABIC_RANGE = 'U+0600-06FF, U+0750-077F, U+0870-08FF, U+200C-200E, U+FB50-FDFF, U+FE70-FEFF';

export function esc(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const rs = (paise: number) => `Rs ${formatAmount(paise)}`;
const amt = (paise: number) => formatAmount(paise);
/** Balance for the customer: plain when they owe, marked when it is in their favour. */
const bal = (paise: number) => (paise < 0 ? `${rs(-paise)} (advance)` : rs(paise));
/** Text that may be Urdu: its own direction inside its cell. */
const txt = (text: string | null | undefined, cls = 'tx') => `<span class="${cls}" dir="auto">${esc(text)}</span>`;
const when = (date: string, seconds: number | null) => `${formatDate(date)}${seconds !== null && seconds !== undefined ? ' ' + formatTime(seconds) : ''}`;

/** Text for a CSS string literal. */
const cssString = (t: string) =>
  `"${t.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/</g, '\\3C ').replace(/[\n\r]/g, ' ')}"`;

function css(paper: Paper, fonts: RenderOptions['fonts'], pageLabel = ''): string {
  const thermal = isThermal(paper);
  const widthMm = paper === 'thermal80' ? 80 : 58;
  const sidePad = paper === 'thermal80' ? 4 : 3;
  const page = paper === 'a4' ? 'size: A4; margin: 12mm 12mm 14mm;' : paper === 'a5' ? 'size: A5; margin: 8mm 8mm 10mm;' : 'margin: 0;';
  return `
@font-face { font-family: 'ReceiptUrdu'; src: url('${fonts.regular}') format('woff2'); font-weight: 400; unicode-range: ${ARABIC_RANGE}; }
@font-face { font-family: 'ReceiptUrdu'; src: url('${fonts.bold}') format('woff2'); font-weight: 700; unicode-range: ${ARABIC_RANGE}; }
@page { ${page}${
    thermal ? '' : ` @bottom-right { content: ${cssString(pageLabel ? pageLabel + ' · ' : '')} "Page " counter(page) " of " counter(pages); font-family: Arial, Helvetica, sans-serif; font-size: 9px; color: #444; }`
  } }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font-family: 'ReceiptUrdu', 'Segoe UI', Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.tx { unicode-bidi: isolate; overflow-wrap: anywhere; } /* with dir="auto": own direction, never flips the line */
.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.c { text-align: center; }
.muted { color: #333; }
.cancelled { border: 2px solid #000; text-align: center; font-weight: 700; letter-spacing: 3px; margin: 4px 0; padding: 2px; }
table { border-collapse: collapse; width: 100%; }
td, th { padding: 0; vertical-align: top; }
${
  thermal
    ? `
body { width: ${widthMm}mm; padding: 2mm ${sidePad}mm 6mm; font-size: 11px; line-height: 1.3; }
.logo { text-align: center; } .logo img { max-width: ${widthMm - 2 * sidePad - 10}mm; max-height: 18mm; filter: grayscale(1); }
.shop { text-align: center; font-size: 15px; font-weight: 700; margin-top: 1mm; }
.title { text-align: center; font-weight: 700; font-size: 13px; margin: 2mm 0 1mm; text-transform: uppercase; }
.cancelled { font-size: 16px; }
hr { border: 0; border-top: 1px dashed #000; margin: 1.5mm 0; }
.meta { display: flex; justify-content: space-between; gap: 2mm; }
.it { margin: 0.8mm 0; break-inside: avoid; }
.iname { display: flex; gap: 1.2mm; align-items: baseline; }
.iname .tx { flex: 1; min-width: 0; font-weight: 700; } /* item names stand out on faint thermal paper */
.irow { display: flex; justify-content: space-between; gap: 2mm; }
.sub { padding-left: 3mm; }
.sub .tx { flex: 1; min-width: 0; }
.st { font-weight: 700; }
.block { font-weight: 700; margin-top: 2mm; }
.ihead { display: flex; justify-content: space-between; font-weight: 700; }
.kv td { padding: 0.3mm 0; }
.kv td.num { padding-left: 2mm; }
.big td { font-size: 14px; font-weight: 700; padding-top: 1mm; }
.strong td { font-weight: 700; }
.save { text-align: center; font-weight: 700; margin-top: 1.5mm; }
.note { margin-top: 1.5mm; }
.terms { text-align: center; margin-top: 2mm; }
.footer { text-align: center; margin-top: 1mm; }
.cancelled-row td { text-decoration: line-through; }
`
    : `
body { font-size: ${paper === 'a4' ? 12 : 11}px; line-height: 1.35; }
.ph { display: flex; gap: 4mm; align-items: flex-start; border-bottom: 2px solid #000; padding-bottom: 3mm; }
.ph .logo img { max-height: ${paper === 'a4' ? 24 : 18}mm; max-width: ${paper === 'a4' ? 45 : 32}mm; }
.ph .shopblock { flex: 1; }
.shop { font-size: ${paper === 'a4' ? 22 : 17}px; font-weight: 700; }
.docblock { text-align: right; white-space: nowrap; }
.title { font-size: ${paper === 'a4' ? 18 : 15}px; font-weight: 700; text-transform: uppercase; }
.cancelled { font-size: 20px; margin: 3mm 0; }
.wm { position: fixed; top: 40%; left: 0; right: 0; text-align: center; font-size: 90px; font-weight: 700; color: rgba(0,0,0,0.08); transform: rotate(-25deg); }
.billto { margin: 3mm 0; }
.lines th { border-bottom: 1px solid #000; text-align: left; font-weight: 700; padding: 1.5mm 1.5mm; }
.lines th.num { text-align: right; }
.lines td { padding: 1.2mm 1.5mm; border-bottom: 1px solid #ccc; }
.lines thead { display: table-header-group; }
.lines tr { break-inside: avoid; }
.lines .no { width: 8mm; }
.bottom { display: flex; gap: 6mm; margin-top: 3mm; break-inside: avoid; }
.bottom .left { flex: 1; }
.totals { width: ${paper === 'a4' ? 80 : 62}mm; }
.totals td { padding: 0.8mm 0; }
.totals td.num { padding-left: 4mm; }
.big td { font-size: ${paper === 'a4' ? 16 : 14}px; font-weight: 700; border-top: 1px solid #000; padding-top: 1.5mm; }
.strong td { font-weight: 700; }
.save { font-weight: 700; margin-bottom: 2mm; }
.note { margin-bottom: 2mm; }
.terms { margin-top: 2mm; }
.sign { margin-top: 18mm; display: flex; justify-content: flex-end; break-inside: avoid; }
.sign div { border-top: 1px solid #000; width: 60mm; text-align: center; padding-top: 1mm; }
.footer { text-align: center; margin-top: 6mm; }
.lines .sub td { padding: 0 1.5mm 1.2mm; }
.lines .has-items td { border-bottom: 0; }
.block { font-weight: 700; margin: 4mm 0 1mm; }
.amount-big { font-size: 22px; font-weight: 700; }
.cancelled-row td { text-decoration: line-through; }
`
}`;
}

function page(paper: Paper, fonts: RenderOptions['fonts'], body: string, title: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${css(paper, fonts, title)}</style></head>
<body class="${isThermal(paper) ? 'thermal' : 'page'} paper-${paper}">
${body}
</body></html>`;
}

// ------------------------------------------------------------- shared blocks

function shopHeaderThermal(doc: ReceiptDoc, s: ReceiptSettings): string {
  const shop = doc.shop;
  return [
    s.show.shopLogo && shop.logoDataUrl ? `<div class="logo"><img src="${esc(shop.logoDataUrl)}" alt=""></div>` : '',
    `<div class="shop">${txt(shop.name)}</div>`,
    s.headerLine ? `<div class="c">${txt(s.headerLine)}</div>` : '',
    s.show.phone && shop.phone ? `<div class="c">${esc(shop.phone)}</div>` : '',
    s.show.address && shop.address ? `<div class="c">${txt(shop.address)}</div>` : '',
  ].join('');
}

function shopHeaderPage(doc: ReceiptDoc, s: ReceiptSettings, title: string, meta: string): string {
  const shop = doc.shop;
  return `<header class="ph">
${s.show.shopLogo && shop.logoDataUrl ? `<div class="logo"><img src="${esc(shop.logoDataUrl)}" alt=""></div>` : ''}
<div class="shopblock"><div class="shop">${txt(shop.name)}</div>
${s.headerLine ? `<div>${txt(s.headerLine)}</div>` : ''}
${s.show.phone && shop.phone ? `<div>${esc(shop.phone)}</div>` : ''}
${s.show.address && shop.address ? `<div>${txt(shop.address)}</div>` : ''}</div>
<div class="docblock"><div class="title">${esc(title)}</div>${meta}</div>
</header>`;
}

const cancelledBlock = (paper: Paper) =>
  `<div class="cancelled">CANCELLED</div>${isThermal(paper) ? '' : '<div class="wm">CANCELLED</div>'}`;

function closingBlocks(s: ReceiptSettings, paper: Paper, extraLeft = ''): string {
  const thermal = isThermal(paper);
  const parts = [
    extraLeft,
    s.show.terms && s.terms ? `<div class="terms">${txt(s.terms)}</div>` : '',
    !thermal && paper === 'a4' && s.show.signature ? `<div class="sign"><div>Authorized Signatory</div></div>` : '',
    s.footer ? `<div class="footer">${txt(s.footer)}</div>` : '',
  ];
  return parts.join('');
}

const row = (label: string, value: string, cls = '') => `<tr class="${cls}"><td>${label}</td><td class="num">${value}</td></tr>`;

// ------------------------------------------------------------------- sale

/** Purchase: balances from the shop's side (what we owe the supplier). */
const owe = (paise: number) => (paise < 0 ? `${rs(-paise)} (we owe)` : paise > 0 ? `${rs(paise)} (they owe us)` : rs(0));

function saleTotals(doc: SaleReceipt, s: ReceiptSettings): string {
  const info = BILL_KINDS[doc.billType];
  const supplier = info.side === 'supplier';
  const rows = [row('Subtotal', amt(doc.subtotalPaise))];
  if (doc.discountPaise !== 0) rows.push(row(`Discount (${esc(formatPercent(doc.discountPctMilli))}%)`, `-${amt(doc.discountPaise)}`));
  if (doc.roundOffPaise !== 0) rows.push(row('Round off', `${doc.roundOffPaise > 0 ? '+' : ''}${amt(doc.roundOffPaise)}`));
  rows.push(row('Total', rs(doc.totalPaise), 'big'));
  // An estimate, order or challan: no money taken, no balance.
  if (!info.money) return `<table class="kv totals">${rows.join('')}</table>`;
  const paidWord = doc.billType === 'purchase' ? 'Paid' : doc.billType === 'sale_return' ? 'Paid back' : doc.billType === 'purchase_return' ? 'Received back' : 'Received';
  rows.push(row(`${paidWord}${doc.paymentType ? ` (${esc(doc.paymentType)})` : ''}`, amt(doc.receivedPaise)));
  rows.push(row(info.returnOf ? 'Balance of this note' : 'Balance of this bill', bal(doc.billBalancePaise), 'strong'));
  if (doc.showBalances && s.show.previousBalance && doc.previousBalancePaise !== null && doc.totalBalancePaise !== null && !doc.cancelled) {
    if (supplier) {
      // Supplier side: balances as what the shop owes.
      rows.push(row('Previous balance', owe(doc.previousBalancePaise)));
      rows.push(row('Total balance now', owe(doc.totalBalancePaise), 'strong'));
    } else {
      rows.push(row('Previous balance', bal(doc.previousBalancePaise)));
      rows.push(row('Total balance now', bal(doc.totalBalancePaise), 'strong'));
    }
  }
  return `<table class="kv totals">${rows.join('')}</table>`;
}

const billTitle = (doc: SaleReceipt, s: ReceiptSettings) => billTitleOf(doc.billType, s);
const partyWord = (doc: SaleReceipt) => (BILL_KINDS[doc.billType].side === 'supplier' ? 'Supplier' : 'Customer');
const youSave = (doc: SaleReceipt, s: ReceiptSettings) => s.show.youSave && doc.billType === 'sale' && doc.discountPaise > 0;

function saleThermal(doc: SaleReceipt, s: ReceiptSettings, paper: Paper): string {
  const lines = doc.lines
    .map((l, i) => {
      const unit = s.show.unit && l.unit ? ` ${esc(l.unit)}` : '';
      return `<div class="it"><div class="iname"><span class="ino">${i + 1}.</span>${txt(l.name)}</div>
<div class="irow"><span>${formatQty(l.quantityMilli)}${unit} x ${amt(l.pricePaise)}</span><span class="num">${amt(l.amountPaise)}</span></div></div>`;
    })
    .join('');
  return [
    shopHeaderThermal(doc, s),
    `<div class="title">${esc(billTitle(doc, s))}</div>`,
    doc.cancelled ? cancelledBlock(paper) : '',
    `<div class="meta"><span>No. ${esc(doc.number)}</span><span>${when(doc.date, doc.timeSeconds)}</span></div>`,
    `<div>${partyWord(doc)}: ${txt(doc.customer.name)}${doc.customer.phone ? ` (${esc(doc.customer.phone)})` : ''}</div>`,
    '<hr>',
    `<div class="ihead"><span>Item</span><span>Amount</span></div>`,
    lines,
    '<hr>',
    saleTotals(doc, s),
    youSave(doc, s) ? `<div class="save">You save ${rs(doc.discountPaise)}</div>` : '',
    s.show.note && doc.note ? `<div class="note">Description: ${txt(doc.note)}</div>` : '',
    closingBlocks(s, paper),
  ].join('\n');
}

function salePage(doc: SaleReceipt, s: ReceiptSettings, paper: Paper): string {
  const unitCol = s.show.unit;
  const head = `<tr><th class="no">#</th><th>Item</th><th class="num">Qty</th>${unitCol ? '<th>Unit</th>' : ''}<th class="num">Price</th><th class="num">Amount</th></tr>`;
  const body = doc.lines
    .map(
      (l, i) =>
        `<tr><td class="no">${i + 1}</td><td>${txt(l.name)}</td><td class="num">${formatQty(l.quantityMilli)}</td>${
          unitCol ? `<td>${esc(l.unit ?? '')}</td>` : ''
        }<td class="num">${amt(l.pricePaise)}</td><td class="num">${amt(l.amountPaise)}</td></tr>`,
    )
    .join('');
  const meta = `<div>No. ${esc(doc.number)}</div><div>${when(doc.date, doc.timeSeconds)}</div>`;
  const left = [
    youSave(doc, s) ? `<div class="save">You save ${rs(doc.discountPaise)}</div>` : '',
    s.show.note && doc.note ? `<div class="note">Description: ${txt(doc.note)}</div>` : '',
    s.show.terms && s.terms ? `<div class="terms">${txt(s.terms)}</div>` : '',
  ].join('');
  return [
    shopHeaderPage(doc, s, billTitle(doc, s), meta),
    doc.cancelled ? cancelledBlock(paper) : '',
    `<div class="billto"><b>${BILL_KINDS[doc.billType].side === 'supplier' ? 'Supplier' : 'Bill to'}:</b> ${txt(doc.customer.name)}${doc.customer.phone ? ` · ${esc(doc.customer.phone)}` : ''}</div>`,
    `<table class="lines"><thead>${head}</thead><tbody>${body}</tbody></table>`,
    `<div class="bottom"><div class="left">${left}</div>${saleTotals(doc, s)}</div>`,
    closingBlocks({ ...s, show: { ...s.show, terms: false } }, paper),
  ].join('\n');
}

// ---------------------------------------------------------------- payment

function paymentBody(doc: PaymentReceipt, s: ReceiptSettings, paper: Paper): string {
  const thermal = isThermal(paper);
  const title = doc.direction === 'in' ? s.titles.paymentIn : s.titles.paymentOut;
  const who = doc.direction === 'in' ? 'Received from' : 'Paid to';
  const rows = [row('Amount', rs(doc.amountPaise), 'big')];
  if (doc.paymentType) rows.push(row('Payment type', esc(doc.paymentType)));
  if (s.show.previousBalance && !doc.cancelled) {
    rows.push(row('Previous balance', bal(doc.previousBalancePaise)));
    rows.push(row('Balance now', bal(doc.balanceAfterPaise), 'strong'));
  }
  const bills = doc.bills.length
    ? `<div class="note">Against bills: ${doc.bills.map((b) => `${esc(b.number)} (${amt(b.amountPaise)})`).join(', ')}</div>`
    : '';
  const note = s.show.note && doc.note ? `<div class="note">Note: ${txt(doc.note)}</div>` : '';
  const party = `${who}: ${txt(doc.party.name)}${doc.party.phone ? ` (${esc(doc.party.phone)})` : ''}`;
  if (thermal) {
    return [
      shopHeaderThermal(doc, s),
      `<div class="title">${esc(title)}</div>`,
      doc.cancelled ? cancelledBlock(paper) : '',
      `<div class="meta"><span>No. ${esc(doc.number)}</span><span>${when(doc.date, doc.timeSeconds)}</span></div>`,
      `<div>${party}</div>`,
      '<hr>',
      `<table class="kv">${rows.join('')}</table>`,
      bills,
      note,
      closingBlocks(s, paper),
    ].join('\n');
  }
  const meta = `<div>No. ${esc(doc.number)}</div><div>${when(doc.date, doc.timeSeconds)}</div>`;
  return [
    shopHeaderPage(doc, s, title, meta),
    doc.cancelled ? cancelledBlock(paper) : '',
    `<div class="billto">${party}</div>`,
    `<div class="bottom"><div class="left">${bills}${note}</div><table class="kv totals">${rows.join('')}</table></div>`,
    closingBlocks(s, paper),
  ].join('\n');
}

// -------------------------------------------------------------- statement

/** Number of bills, what was bought, returned and paid in the range. */
function statementTotals(doc: StatementReceipt): string {
  const t = doc.totals;
  const line = (label: string, x: { count: number; totalPaise: number }) => (x.count ? row(`${label} (${x.count})`, rs(x.totalPaise)) : '');
  return [
    row('Brought forward', bal(doc.openingPaise)),
    line('Bills', t.sales),
    line('Returned', t.saleReturns),
    line('Bought from them', t.purchases),
    line('Sent back to them', t.purchaseReturns),
    t.receivedPaise ? row('Received', rs(t.receivedPaise)) : '',
    t.paidPaise ? row('Paid to them', rs(t.paidPaise)) : '',
    row('Closing balance', bal(doc.closingPaise), 'big'),
  ].join('');
}

/** The per-item lists: what the party bought, and what the shop bought from them. */
const itemTotals = (doc: StatementReceipt) =>
  [
    { title: 'Items bought', rows: doc.items.filter((i) => i.side === 'sold') },
    { title: 'Items bought from them', rows: doc.items.filter((i) => i.side === 'bought') },
  ].filter((b) => b.rows.length);

const money = (paise: number | null) => (paise === null ? '' : amt(paise));

/** A discount on the whole bill (and round off): the items of an entry then add up to more than the entry. */
const offBill = (r: StatementReceipt['rows'][number]): number =>
  r.items.length && r.items.every((i) => i.totalPaise !== null) ? r.amountPaise - r.items.reduce((a, i) => a + i.totalPaise!, 0) : 0;

function statementBody(doc: StatementReceipt, s: ReceiptSettings, paper: Paper): string {
  const thermal = isThermal(paper);
  const period = `${formatDate(doc.from)} to ${formatDate(doc.to)}`;
  const party = `${txt(doc.party.name)}${doc.party.phone ? ` · ${esc(doc.party.phone)}` : ''}`;
  if (thermal) {
    const rows = doc.rows
      .map(
        (r) => `<div class="it"><div class="irow st"><span>${formatDate(r.date)} ${esc(r.label)} ${esc(r.number ?? '')}</span><span class="num">${amt(
          r.amountPaise,
        )}</span></div>${r.items
          .map((i) => `<div class="irow sub">${txt(i.name)}<span class="num">${esc(qtyText(i))}${i.totalPaise === null ? '' : ` = ${amt(i.totalPaise)}`}</span></div>`)
          .join('')}${offBill(r) ? `<div class="irow sub"><span>Discount</span><span class="num">${amt(offBill(r))}</span></div>` : ''}${r.paidPaise ? `<div class="irow sub"><span>Paid</span><span class="num">${amt(r.paidPaise)}</span></div>` : ''}${
          r.note ? `<div class="sub">${txt(r.note)}</div>` : ''
        }<div class="irow sub"><span>Balance</span><span class="num">${amt(r.runningPaise)}</span></div></div>`,
      )
      .join('');
    const bought = itemTotals(doc)
      .map(
        (b) => `<hr><div class="block">${b.title}</div>${b.rows
          .map((i) => `<div class="irow">${txt(i.name)}<span class="num">${esc(qtyText(i))} = ${amt(i.totalPaise)}</span></div>`)
          .join('')}`,
      )
      .join('');
    return [
      shopHeaderThermal(doc, s),
      `<div class="title">${esc(s.titles.statement)}</div>`,
      `<div>${party}</div><div>${period}</div><hr>`,
      `<table class="kv">${row('Brought forward', bal(doc.openingPaise))}</table>`,
      rows,
      bought,
      '<hr>',
      `<table class="kv">${statementTotals(doc)}</table>`,
      closingBlocks({ ...s, show: { ...s.show, terms: false } }, paper),
    ].join('\n');
  }
  const head = `<tr><th>Date</th><th>Entry</th><th>No.</th><th>Note</th><th class="num">Amount</th><th class="num">Paid</th><th class="num">Balance</th></tr>`;
  const body = [
    `<tr><td>${formatDate(doc.from)}</td><td colspan="5"><i>Balance brought forward</i></td><td class="num">${amt(doc.openingPaise)}</td></tr>`,
    ...doc.rows.map(
      (r) =>
        `<tr class="${r.items.length ? 'has-items' : ''}"><td>${formatDate(r.date)}</td><td>${esc(r.label)}</td><td>${esc(r.number ?? '')}</td><td>${txt(
          r.note ?? '',
        )}</td><td class="num">${amt(r.amountPaise)}</td><td class="num">${money(r.paidPaise)}</td><td class="num">${amt(r.runningPaise)}</td></tr>${
          r.items.length
            ? `<tr class="sub"><td></td><td colspan="6">${r.items
                .map((i) => `${txt(i.name)} ${esc(qtyText(i))}${i.pricePaise === null ? '' : ` x ${amt(i.pricePaise)} = ${money(i.totalPaise)}`}`)
                .join('<br>')}${offBill(r) ? `<br>Discount ${amt(offBill(r))}` : ''}</td></tr>`
            : ''
        }`,
    ),
  ].join('');
  const bought = itemTotals(doc)
    .map(
      (b) => `<div class="block">${b.title}</div><table class="lines"><thead><tr><th>Item</th><th class="num">Quantity</th><th class="num">Bills</th><th class="num">Last date</th><th class="num">Amount</th></tr></thead><tbody>${b.rows
        .map((i) => `<tr><td>${txt(i.name)}</td><td class="num">${esc(qtyText(i))}</td><td class="num">${i.bills}</td><td class="num">${formatDate(i.lastDate)}</td><td class="num">${amt(i.totalPaise)}</td></tr>`)
        .join('')}</tbody></table>`,
    )
    .join('');
  const meta = `<div>${period}</div>`;
  return [
    shopHeaderPage(doc, s, s.titles.statement, meta),
    `<div class="billto"><b>Party:</b> ${party}</div>`,
    `<table class="lines"><thead>${head}</thead><tbody>${body}</tbody></table>`,
    bought,
    `<div class="bottom"><div class="left"></div><table class="kv totals">${statementTotals(doc)}</table></div>`,
    closingBlocks({ ...s, show: { ...s.show, terms: false } }, paper),
  ].join('\n');
}

// ---------------------------------------------------------------- entry

export function renderReceiptHtml(doc: ReceiptDoc, settings: ReceiptSettings, opts: RenderOptions): string {
  const paper = opts.paper;
  let body: string;
  let title: string;
  if (doc.kind === 'sale') {
    body = isThermal(paper) ? saleThermal(doc, settings, paper) : salePage(doc, settings, paper);
    title = `${billTitle(doc, settings)} ${doc.number ?? ''}`;
  } else if (doc.kind === 'payment') {
    body = paymentBody(doc, settings, paper);
    title = `${doc.direction === 'in' ? settings.titles.paymentIn : settings.titles.paymentOut} ${doc.number ?? ''}`;
  } else {
    body = statementBody(doc, settings, paper);
    title = settings.titles.statement;
  }
  return page(paper, opts.fonts, body, title.trim());
}
