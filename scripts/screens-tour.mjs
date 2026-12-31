// Opens every main screen on a COPY of a database at the shop laptop's size, checks what the shop
// asked for (menu order, privacy, item names, on-screen receipt, batches, expenses) and takes
// screenshots. Usage: node scripts/screens-tour.mjs <database copy> <screenshot folder>
// Run `npx electron-vite build && npm run native:electron` first. Never the only copy of real data.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';

const [dbArg, outArg] = process.argv.slice(2);
if (!dbArg || !outArg) {
  console.error('Usage: node scripts/screens-tour.mjs <database copy> <screenshot folder>');
  process.exit(2);
}
const outDir = resolve(outArg);
mkdirSync(outDir, { recursive: true });
const app = await electron.launch({ args: ['.'], env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', SHOP_BILLING_DB: resolve(dbArg) } });
const page = await app.firstWindow();
const problems = [];
page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
// what the shop's 1366 x 768 screen leaves after the title bar and the taskbar
await page.setViewportSize({ width: 1366, height: 697 });
await page.waitForSelector('.home-cards');

const call = (method, ...args) =>
  page.evaluate(
    async ([m, a]) => {
      const r = await window.shop.call(m, a);
      if (!r.ok) throw new Error(`${m}: ${r.error}`);
      return r.value;
    },
    [method, args],
  );
const wait = (ms) => page.waitForTimeout(ms);
const shot = async (name) => {
  await wait(300);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
};
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) problems.push(what);
};
const menu = async (label) => {
  await page.click(`.sidebar li button:has-text("${label}")`);
  await wait(500);
};
const receiptOpen = () => page.waitForSelector('.receipt-view iframe', { timeout: 4000 }).then(() => true, () => false);
const receiptText = async () => (await page.frameLocator('.receipt-view iframe').locator('body').innerText()).replace(/\s+/g, ' ');
const closeReceipt = async () => {
  await page.keyboard.press('Escape');
  await page.waitForSelector('.receipt-view', { state: 'detached' });
};
const receiptSettings = await call('receiptSettings');
await call('saveReceiptSettings', { ...receiptSettings, printAfterSave: false });

// ---------------------------------------------------------------- menu
const labels = (await page.$$eval('.sidebar li button', (b) => b.map((x) => x.childNodes[0].textContent.trim())));
check(labels.slice(0, 5).join(',') === 'Home,New sale,Items,Parties,Records', `menu starts ${labels.slice(0, 5).join(', ')}`);
check((await page.$$('.sidebar li.after-line')).length === 1, 'one line in the menu');
check(await page.evaluate(() => { const u = document.querySelector('.sidebar ul'); return u.scrollHeight <= u.clientHeight; }), 'the whole menu fits without scrolling');
check((await page.title()) === 'BillNest', 'window title');
await shot('01-home');

// ---------------------------------------------------------------- new sale
const items = await call('listItems', '', false);
const parties = await call('listParties', '', 'balance');
const item = items.find((i) => i.stockMilli >= 5000 && i.salePricePaise > 0) ?? items[0];
const stamp = String(Date.now()).slice(-5);
await menu('New sale');
await page.waitForSelector('.sale-screen');
await wait(600);
await page.keyboard.press('Alt+a');
await page.keyboard.type(parties[0].name, { delay: 10 });
await wait(500);
await page.keyboard.press('Enter');
await wait(400);
await page.keyboard.type(item.name, { delay: 10 });
await wait(500);
await page.keyboard.press('Enter');
await wait(400);
await shot('02-new-sale');

// the item list: every item, tall, over the page (nothing cuts it off), and its scroll bar works
await page.click('.lines-card .btn-link');
await page.click('input[aria-label="Item line 2"]');
await page.waitForSelector('.search-list');
await wait(400);
await shot('02a-item-list');
const openList = await page.evaluate(() => {
  const list = document.querySelector('.search-list');
  if (!list) return null;
  const r = list.getBoundingClientRect();
  const on = (y) => !!document.elementFromPoint(r.left + 40, y)?.closest('.search-list');
  return { rows: list.children.length, height: Math.round(r.height), inside: r.bottom <= innerHeight && r.top >= 0, onTop: on(r.top + 12) && on(r.bottom - 12), x: r.right - 8, y: r.top + 40 };
});
check(openList?.rows === items.length, `the item list has every item (${openList?.rows} of ${items.length})`);
check(!!openList && openList.height >= 250 && openList.inside && openList.onTop, `the item list is tall and not cut off (${openList?.height} px)`);
if (openList) {
  await page.mouse.move(openList.x, openList.y);
  await page.mouse.down();
  await page.mouse.move(openList.x, openList.y + 120, { steps: 5 });
  await page.mouse.up();
  await wait(300);
  const after = await page.evaluate(() => document.querySelector('.search-list')?.scrollTop ?? -1);
  check(after > 0, `the scroll bar of the list can be pulled, the list stays open (${after})`);
}
await shot('02b-item-list-scrolled');
const last = items.at(-1).name.trim();
await page.locator('.search-list li').last().scrollIntoViewIfNeeded();
await page.locator('.search-list li').last().click();
await wait(300);
check((await page.inputValue('input[aria-label="Item line 2"]')).trim() === last, 'the last item of the list can be picked');
await page.keyboard.press('Control+Delete');
await wait(200);
check(!/\bNote\b/.test(await page.innerText('.sale-screen')), 'no Note box in New sale');
await page.fill('.desc-line textarea', `Description ${stamp}`);
/** The main button of a form is at the bottom right of the window. */
const saveAtBottomRight = async (name) => {
  const b = await page.locator('.form-actions .btn-primary').boundingBox();
  const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  check(!!b && b.x + b.width > size.w - 40 && b.y + b.height > size.h - 40 && (await page.locator('.page-header .btn-primary').count()) === 0, `Save is at the bottom right: ${name}`);
};
await saveAtBottomRight('New sale');
await shot('02c-new-sale-description');
await page.keyboard.press('Control+h');
await shot('03-new-sale-privacy');
check((await page.$('.content.privacy-on')) !== null, 'privacy in New sale');
await page.keyboard.press('Control+h');
await page.keyboard.press('F9');
await wait(200);
if (!(await receiptOpen())) await page.keyboard.press('Control+s');
check(await receiptOpen(), 'the receipt opens on the screen after saving a sale');
await wait(400);
await shot('04-receipt-after-sale');
const text = await receiptText();
check(text.includes(`Description ${stamp}`), 'the description is on the receipt');
check(text.toLowerCase().includes(item.name.trim().toLowerCase().slice(0, 12)), 'the receipt lists the item');
check(!/billnest|arsalsoft/i.test(text), 'no software name on the receipt');
check((await page.frameLocator('.receipt-view iframe').locator('img').count()) === 0, 'no logo on the receipt');
await closeReceipt();

// ---------------------------------------------------------------- items and batches
await menu('Items');
await shot('05-items');
await page.keyboard.press('Control+n');
await page.waitForSelector('.batch-card');
const brand = `Test brand ${stamp}`;
await page.keyboard.type(brand);
await page.fill('.batch-row input[aria-label="Batch number 1"]', `B-${stamp}`);
const dates = page.locator('.batch-row input.date');
await dates.nth(0).fill('01/12/2026');
await dates.nth(1).fill('01/2027');
await dates.nth(1).blur();
await shot('06-item-form');
const names = await page.locator('.form-scroll .field > span').allInnerTexts();
check(names.slice(0, 9).map((n) => n.split(' (')[0].replace(' *', '')).join(', ') === 'Brand name, Code, Unit, Category, Opening stock, As of date, Minimum stock, Sale price, Purchase price', `item form order: ${names.slice(0, 9).join(', ')}`);
await saveAtBottomRight('New item');
check(await page.evaluate(() => { const f = document.querySelector('.form-scroll'); return !!f && f.scrollHeight <= f.clientHeight + 1; }), 'the whole item form fits without scrolling');
await page.click('.form-actions .btn-primary');
await wait(700);
const saved = (await call('listItems', `B-${stamp}`, false))[0];
check(saved?.name === brand && saved.expiryDate === '2027-01-31', `item found by its batch number, expiry ${saved?.expiryDate}`);
await menu('Items');
await page.fill('.pane-left .search', `B-${stamp}`);
await wait(600);
await shot('07-items-batch');
await page.fill('.pane-left .search', '');
await wait(400);
await page.click('.privacy-btn');
await shot('08-items-privacy');
await page.click('.privacy-btn');

// ---------------------------------------------------------------- parties
await menu('Parties');
await page.selectOption('.pane-left select', 'balance');
await wait(800);
await shot('09-parties');
await page.click('.pane-right .mode-switch button:nth-child(2)');
await shot('10-party-items');
await page.click('.pane-right .pc-actions button:has-text("Full record")');
await page.waitForSelector('.record-sums');
await wait(400);
await shot('11-party-full-record');
await page.click('.statement-actions button:has-text("Show receipt")');
check(await receiptOpen(), 'the whole party record as a receipt');
await wait(500);
await shot('12-party-receipt');
await closeReceipt();

// ---------------------------------------------------------------- reports, payments
await menu('Reports');
await shot('13-reports');
await menu('Payments');
await wait(400);
await saveAtBottomRight('Payments');
await shot('14-payment-received');
await page.click('.pay-out');
await wait(300);
check((await page.textContent('.payment-main .field span')).includes('Paid to'), 'Money paid asks who was paid');
await shot('15-payment-paid');

// ---------------------------------------------------------------- expenses
await menu('Expenses');
await page.keyboard.press('Control+n');
await wait(500);
const expense = `Tea ${stamp}`;
await page.keyboard.type(expense);
await wait(400);
await shot('16-expense-new-name');
await page.keyboard.press('Enter');
await wait(300);
await page.keyboard.type('250');
await saveAtBottomRight('New expense');
await page.click('.form-actions .btn-primary');
await page.waitForSelector('.expense-sum');
await wait(500);
check((await page.textContent('table[aria-label="Expenses"] tbody')).includes(expense), 'a saved expense is in the Expenses screen');
await shot('17-expenses');
for (const chip of ['2 days', '1 week', '2 months']) {
  await page.click(`.chips .chip:has-text("${chip}")`);
  await wait(250);
}
await shot('18-expenses-2-months');

// ---------------------------------------------------------------- records, documents, bills
await menu('Records');
await page.waitForSelector('.items-cell');
await wait(500);
await shot('19-records');
check((await page.$$('.entry-items li')).length > 0, 'Records shows item names');
await page.click('.list tbody tr:has(.entry-items)');
check(await receiptOpen(), 'one click on a record shows its receipt');
await wait(400);
await shot('20-record-receipt');
await closeReceipt();
await page.keyboard.press('Control+h');
await shot('21-records-privacy');
await page.keyboard.press('Control+h');
await menu('Documents');
await wait(500);
check((await page.textContent('.tabs button.active')).includes('Sale bills'), 'Documents opens on the sale bills');
check((await page.$$('.table-card tbody tr:not(:has(.empty))')).length > 0, 'Documents lists bills');
await shot('22-documents');
await menu('Bills');
await shot('23-bills');
await menu('Cash & bank');
await shot('24-cash-bank');
await menu('Settings');
await page.keyboard.press('Alt+3');
await shot('25-receipt-settings');
await page.keyboard.press('Alt+6');
await shot('26-general');

await app.close();
if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('\nall ok');
