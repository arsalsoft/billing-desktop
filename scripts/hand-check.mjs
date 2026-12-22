// Drives the built app with the keyboard against a COPY of a database and takes screenshots.
// Usage: node scripts/hand-check.mjs <database copy> <screenshot folder>
// Run `npx electron-vite build` first. Never point it at the only copy of real data.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';

const [dbArg, outArg] = process.argv.slice(2);
if (!dbArg || !outArg) {
  console.error('Usage: node scripts/hand-check.mjs <database copy> <screenshot folder>');
  process.exit(2);
}
const dbPath = resolve(dbArg);
const outDir = resolve(outArg);
mkdirSync(outDir, { recursive: true });

// First start: switch off "print right after save" so the check never prints, then start again.
{
  const first = await electron.launch({ args: ['.'], env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', SHOP_BILLING_DB: dbPath } });
  const w = await first.firstWindow();
  await w.waitForSelector('.sidebar');
  await w.evaluate(async () => {
    const r = await window.shop.call('receiptSettings', []);
    await window.shop.call('saveReceiptSettings', [{ ...r.value, printAfterSave: false, showAfterSave: false }]);
  });
  await first.close();
}

const app = await electron.launch({ args: ['.'], env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', SHOP_BILLING_DB: dbPath } });
const page = await app.firstWindow();
await page.setViewportSize({ width: 1366, height: 768 }).catch(() => undefined);
await page.waitForSelector('.sidebar');
await page.waitForSelector('.home-cards');

const call = (method, ...args) =>
  page.evaluate(
    async ([m, a]) => {
      const r = await window.shop.call(m, a);
      if (!r.ok) throw new Error(r.error);
      return r.value;
    },
    [method, args],
  );
const shot = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
};
const key = (k) => page.keyboard.press(k);
const type = async (text) => {
  await page.keyboard.type(text, { delay: 15 });
  await page.waitForTimeout(250); // search results
};
const log = [];
const note = (line) => {
  log.push(line);
  console.log(line);
};
const rs = (p) => (p / 100).toFixed(2);

// ---------------------------------------------------------------- pick data
const parties = await call('listParties', '', 'balance');
let rateParty = null;
let rateItem = null;
const allItems = await call('listItems', '', false);
for (const p of parties) {
  const d = await call('party', p.id);
  // A special rate that differs from the item's own price, so the check means something.
  const r = d.rates.find((x) => allItems.find((i) => i.id === x.itemId)?.salePricePaise !== x.salePricePaise);
  if (r) {
    rateParty = d;
    rateItem = r;
    break;
  }
}
const creditParty = parties.find((p) => p.balancePaise > 0 && p.id !== rateParty?.id && parties.filter((x) => x.name.startsWith(p.name)).length === 1);
const items = allItems;
const plainItem = items.find((i) => i.stockMilli >= 10000 && i.salePricePaise > 0 && items.filter((x) => x.name.startsWith(i.name)).length === 1);
if (!creditParty || !rateParty || !plainItem) throw new Error('could not pick test data');
const rateItemFull = items.find((i) => i.id === rateItem.itemId);

const before = {
  credit: (await call('party', creditParty.id)).balancePaise,
  rate: (await call('party', rateParty.id)).balancePaise,
  plainStock: (await call('item', plainItem.id)).stockMilli,
  rateStock: (await call('item', rateItem.itemId)).stockMilli,
  sales: (await call('listBills', { txnType: 'sale', limit: 1 })).count,
};
note(`Before: credit party balance ${rs(before.credit)}, special-rate party balance ${rs(before.rate)}, item A stock ${before.plainStock / 1000}, item B stock ${before.rateStock / 1000}, sales ${before.sales}`);
note(`Item A price ${rs(plainItem.salePricePaise)}; item B default ${rs(rateItemFull.salePricePaise)}, special rate for the party ${rs(rateItem.salePricePaise)}`);

await shot('01-home');

/** New sales load the counter party first; wait for it so keys go where they should. */
const saleReady = async (counter = false) => {
  await page.waitForSelector('.sale-screen');
  if (counter) await page.waitForSelector('.tag-counter', { timeout: 3000 }).catch(() => undefined);
  await page.waitForTimeout(150);
};
/** Cash / Credit is remembered on this computer: set the one wanted. */
const saleMode = async (mode) => {
  const on = (await page.textContent('.mode-switch button.on'))?.trim().toLowerCase();
  if (on !== mode) {
    await key('Alt+c');
    await page.waitForTimeout(300);
  }
};
const pickParty = async (name) => {
  await key('Alt+a'); // new sales start on the counter party; go to the party box (its text is selected)
  await type(name);
  await key('Enter');
  await page.waitForTimeout(300);
};
const addItem = async (name, qty) => {
  await type(name);
  await key('Enter'); // pick item -> quantity
  await page.waitForTimeout(150);
  await type(qty);
  await key('Enter'); // -> price
  await key('Enter'); // -> next line
  await page.waitForTimeout(150);
};
const rowWithNumber = (n) => page.locator('tbody tr', { has: page.locator('td:nth-child(2)', { hasText: new RegExp(`^${n}$`) }) }).first();
/** One click on a bill shows its receipt; "Open to change" there opens the bill. */
const openBill = async (n) => {
  await rowWithNumber(n).click();
  await page.waitForSelector('.receipt-view iframe');
  await page.click('.receipt-view button:has-text("Open to change")');
  await page.waitForSelector('.sale-screen');
  await page.waitForTimeout(300);
};
const lastBill = async () => (await call('listBills', { txnType: 'sale', limit: 1 })).rows[0];

// -------------------------------------------- sale 1: credit party, 6.666 %
let t0 = Date.now();
await key('Alt+s');
await saleReady();
const openMs = Date.now() - t0;
await saleMode('credit'); // the cursor is in the party box
await key('Alt+a');
await type(creditParty.name);
await key('Enter');
await page.waitForTimeout(300);
await addItem(plainItem.name, '4');
await key('Enter'); // empty item line -> discount %
await type('6.666');
await shot('02-sale-credit-party');
t0 = Date.now();
await key('Control+s');
await page.waitForSelector('.home-screen');
const saveMs = Date.now() - t0;
const sale1 = await call('bill', (await lastBill()).id);
note(`Sale 1 (credit party): bill ${sale1.refNumber}, subtotal ${rs(sale1.subtotalPaise)}, discount ${rs(sale1.discountPaise)} (${sale1.discountPctMilli / 1000}%), round off ${rs(sale1.roundOffPaise)}, total ${rs(sale1.totalPaise)}, received ${rs(sale1.paidPaise)}, party ok ${sale1.partyId === creditParty.id}`);
note(`Timing: sale screen opened in ${openMs} ms, save to back on Home in ${saveMs} ms`);

// ---------------------------------------------- sale 2: walk-in, save and new
await key('Alt+s');
await saleReady();
await saleMode('cash'); // counter sale (remembered for the next bills)
await saleReady(true);
await pickParty('Walk-in Test Buyer');
await addItem(plainItem.name, '1');
await shot('03-sale-walk-in');
await key('Control+Enter'); // save and new
await page.waitForTimeout(600);
const sale2 = await call('bill', (await lastBill()).id);
note(`Sale 2 (walk-in name): bill ${sale2.refNumber}, name on bill "${sale2.partyName}", on the counter party: ${sale2.partyId !== null}, total ${rs(sale2.totalPaise)}, received ${rs(sale2.paidPaise)}, status ${sale2.status}`);

// ----------------------- sale 3 (same fresh form): special rate, double save
await pickParty(rateParty.name);
await addItem(rateItemFull.name, '2');
await shot('04-sale-special-rate');
await page.keyboard.down('Control');
await page.keyboard.press('s');
await page.keyboard.press('s'); // second press straight away
await page.keyboard.up('Control');
await page.waitForTimeout(800);
const sale3 = await call('bill', (await lastBill()).id);
note(`Sale 3 (special rate): bill ${sale3.refNumber}, line price ${rs(sale3.lines[0].pricePaise)} (special ${rs(rateItem.salePricePaise)}), total ${rs(sale3.totalPaise)}`);
note(`Sales after 3 new bills with a double Ctrl+S: ${(await call('listBills', { txnType: 'sale', limit: 1 })).count} (was ${before.sales})`);
await key('Escape'); // back from the now-empty sale form, if still there
await page.waitForTimeout(300);

// ------------------------------------- payment in: credit party, oldest first
await key('Alt+h');
await page.waitForTimeout(200);
await key('Alt+p');
await page.waitForSelector('.payment-screen');
await pickParty(creditParty.name);
const payAmount = 50000; // Rs 500.00
await type(String(payAmount / 100));
await page.waitForTimeout(300);
await shot('05-payment-in');
await key('Control+s');
await page.waitForTimeout(600);
const pays = await call('listBills', { txnType: 'payment_in', limit: 1 });
const pay = await call('payment', pays.rows[0].id);
note(`Money received: no. ${pay.refNumber}, amount ${rs(pay.amountPaise)}, linked to ${pay.links.length} bill(s) oldest first: ${pay.links.map((l) => `${l.refNumber} ${rs(l.amountPaise)}`).join(', ')}`);

// ----------------------------------------- edit sale 1: quantity 3 -> 5
await key('Alt+b');
await page.waitForSelector('.tabs');
await page.waitForTimeout(300);
await openBill(sale1.refNumber);
await page.getByLabel('Quantity line 1').focus();
await type('5');
await shot('06-sale-edit');
await key('Control+s');
await page.waitForTimeout(600);
const sale1b = await call('bill', sale1.id);
note(`Edit sale 1: quantity now ${sale1b.lines[0].quantityMilli / 1000}, total ${rs(sale1b.totalPaise)} (was ${rs(sale1.totalPaise)}), status ${sale1b.status}`);

// ------------------------------------------------- delete sale 2 (walk-in)
await openBill(sale2.refNumber);
await key('Alt+Delete');
await page.waitForSelector('.modal');
await shot('07-delete-confirm');
await key('Enter');
await page.waitForTimeout(600);
await key('Alt+4');
await page.waitForTimeout(400);
await shot('08-bills-deleted');
await key('Alt+1');
await page.waitForTimeout(400);
await shot('09-bills-sales');

// ------------------------------------------------ reprint and PDF (no real printing)
await key('Alt+1');
await page.waitForTimeout(300);
await rowWithNumber(sale1.refNumber).click();
await page.waitForSelector('.receipt-view iframe');
await page.waitForTimeout(300);
await key('Control+p'); // reprint from the list: this computer has no printer -> clear message
await page.waitForTimeout(800);
await shot('09b-bills-print-message');
const printers = await page.evaluate(() => window.shop.receipt.printers());
note(`Printers on this computer: ${printers.length ? printers.map((p) => p.displayName).join(', ') : 'none'}`);
const toastText = await page.locator('.toast').allTextContents();
note(`Reprint message: ${toastText.join(' | ')}`);
await key('Escape');
const pdfDir = process.env.HANDCHECK_PDF_DIR;
if (pdfDir) {
  for (const paper of ['thermal80', 'a4']) {
    const res = await page.evaluate(([id, p, f]) => window.shop.receipt.pdf({ kind: 'sale', id }, { paper: p, filePath: f }), [sale1.id, paper, join(pdfDir, `real-sale-${paper}.pdf`)]);
    note(`PDF of sale ${sale1.refNumber} (${paper}): ${res.ok ? 'ok' : res.error}`);
  }
}

// --------------------------------------------------------- after numbers
const after = {
  credit: (await call('party', creditParty.id)).balancePaise,
  rate: (await call('party', rateParty.id)).balancePaise,
  plainStock: (await call('item', plainItem.id)).stockMilli,
  rateStock: (await call('item', rateItem.itemId)).stockMilli,
  sales: (await call('listBills', { txnType: 'sale', limit: 1 })).count,
};
const expect = {
  credit: before.credit + sale1b.totalPaise - payAmount,
  rate: before.rate + sale3.totalPaise,
  plainStock: before.plainStock - 5000, // sale 1 now 5, sale 2 deleted
  rateStock: before.rateStock - 2000,
  sales: before.sales + 2,
};
for (const k of Object.keys(expect)) {
  note(`${k}: before ${before[k]}, after ${after[k]}, expected ${expect[k]} -> ${after[k] === expect[k] ? 'OK' : 'WRONG'}`);
}

// ------------------------------------------------------- the other screens
await key('Alt+n');
await page.waitForSelector('.list-screen');
await page.waitForTimeout(400);
await shot('10-parties');
await page.locator('tbody tr', { hasText: creditParty.name }).first().dblclick();
await page.waitForTimeout(400);
await key('Control+a');
await page.waitForTimeout(400);
await shot('11-party-statement');
await key('F2');
await page.waitForTimeout(400);
await shot('12-party-edit');
await key('Escape');
await page.waitForTimeout(200);
await key('Alt+i');
await page.waitForTimeout(400);
await shot('13-items');
await page.locator('tbody tr', { hasText: plainItem.name }).first().dblclick();
await page.waitForTimeout(400);
await shot('14-item-history');
await key('Control+j');
await page.waitForTimeout(300);
await shot('15-stock-adjust');
await key('Escape');
await key('Alt+r');
await page.waitForSelector('.report-list');
const openReport = async (title, shotName) => {
  await page.locator('.report-list li li', { hasText: new RegExp(`^${title}`) }).first().click();
  await page.waitForTimeout(600);
  await shot(shotName);
};
await openReport('Sale', '16-report-sale');
await openReport('All parties', '17-report-all-parties');
await openReport('Stock summary', '18-report-stock');
await openReport('Day book', '19-report-day-book');
await key('Alt+t');
await page.waitForTimeout(400);
await shot('20-settings');
await key('Alt+3');
await page.waitForTimeout(1200);
await shot('20b-settings-receipt-preview');
await key('Alt+4');
await page.waitForTimeout(400);
await shot('20c-settings-data');
await key('Alt+h');
await page.waitForTimeout(400);
await shot('21-home-after');

const range = await call('dateRange');
const totals = (await call('salesByDay', range.from, range.to)).totals;
note(`Sales report all dates after the check: ${totals.count} bills, total ${rs(totals.totalPaise)}, received ${rs(totals.receivedPaise)}, unpaid ${rs(totals.unpaidPaise)}`);

writeFileSync(join(outDir, 'hand-check-log.txt'), log.join('\n') + '\n');
await app.close();
