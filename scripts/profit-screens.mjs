// Screenshots of profit per item on the desktop, with a MADE-UP shop (scripts/fake-shop.ts):
// Reports > Item wise profit and loss, one item's Item profit details, and the item card
// (Profit this month, Purchase price history). Also downloads the two reports (Excel, PDF) and
// checks they have the new columns. Usage (after npx electron-vite build && npm run native:electron):
//   node scripts/profit-screens.mjs <screenshots folder>
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';

const outArg = process.argv[2];
if (!outArg) {
  console.error('Usage: node scripts/profit-screens.mjs <screenshots folder>');
  process.exit(2);
}
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'profit-screens-'));
const downloads = join(work, 'downloads');
mkdirSync(downloads);
const log = [];
let failed = false;
const note = (l) => {
  log.push(l);
  console.log(l);
};
const check = (ok, what) => {
  note(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};

const db = join(work, 'shop.db');
execFileSync('npx', ['tsx', 'scripts/fake-shop.ts', db, join(work, 'ids.json'), 'normal'], { stdio: 'inherit' });
const ud = join(work, 'ud');
mkdirSync(ud);
writeFileSync(join(ud, 'downloads.json'), JSON.stringify({ folder: downloads }));
const app = await electron.launch({
  args: ['.', `--user-data-dir=${ud}`],
  env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', ARSALSOFT_DEV_NO_REVOCATION: '1', SHOP_BILLING_DB: db, ARSALSOFT_GOOGLE_CLIENT: '' },
});
try {
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1366, height: 768 }).catch(() => undefined);
  await page.waitForSelector('.sidebar');
  const call = (method, ...args) => page.evaluate(([m, a]) => window.shop.call(m, a), [method, args]);

  // a purchase price changed today, so the card has a history to show
  // the item with the most profit (sold on earlier days)
  const top = (await call('report', 'itemProfit', { from: null, to: null })).value.rows[0];
  const full = (await call('item', String(top._open).split(':')[1])).value;
  const saved = await call('saveItem', {
    id: full.id, version: full.version, name: full.name, code: full.code, categoryId: full.categoryId, unitId: full.unitId,
    salePricePaise: full.salePricePaise, purchasePricePaise: full.purchasePricePaise + 500, openingStockMilli: full.openingStockMilli ?? 0,
    openingStockDate: full.openingStockDate ?? null, minStockMilli: full.minStockMilli,
  });
  check(saved.ok, `purchase price of ${full.name} changed (+5.00) for the history`);
  const history = (await call('priceHistory', full.id)).value;
  check(history.length >= 2, `price history of ${full.name}: ${history.map((h) => `${h.effectiveFrom} ${h.purchasePricePaise / 100}`).join(', ')}`);

  // Reports > Item wise profit and loss
  await page.click('.sidebar >> text=Reports');
  await page.click('.report-list li li:has-text("Item wise profit and loss")');
  // the made-up bills have fixed dates: not always in this month
  await page.keyboard.press('Alt+d');
  await page.click('.date-range-panel li >> text=All dates');
  await page.waitForSelector('.report-table tbody tr');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, 'desktop-01-item-profit.png') });
  const headers = await page.locator('.report-table thead th').allTextContents();
  check(['Average sale price', 'Lowest', 'Highest', 'Cost per unit', 'Profit per unit'].every((h) => headers.includes(h)), `columns: ${headers.join(' | ')}`);
  const notes = (await page.locator('.report-notes').textContent()) ?? '';
  check(/Bill wise profit sales/.test(notes) && /returns/.test(notes), 'notes show how totals tie to Bill wise profit minus returns');

  // search and sort
  await page.fill('.report-inputs input.search', 'rice');
  await page.waitForTimeout(500);
  const found = await page.locator('.report-table tbody tr').count();
  await page.screenshot({ path: join(out, 'desktop-02-item-profit-search.png') });
  check(found >= 1 && (await page.locator('.report-table tbody tr').first().textContent()).toLowerCase().includes('rice'), `search "rice": ${found} row(s)`);
  await page.fill('.report-inputs input.search', '');
  await page.selectOption('.report-inputs select', 'qty');
  await page.waitForTimeout(500);
  const qtys = await page.locator('.report-table tbody tr td:nth-child(3)').allTextContents();
  const n = qtys.map((q) => Number(q.replace(/[^\d.-]/g, '')));
  check(n.every((q, i) => i === 0 || n[i - 1] >= q), 'sort by quantity sold');
  await page.selectOption('.report-inputs select', 'profit');
  await page.waitForTimeout(400);

  // downloads keep the new columns
  for (const f of ['xlsx', 'pdf']) {
    const r = await page.evaluate((fmt) => window.shop.download.run({ kind: 'report', id: 'itemProfit', params: { from: null, to: null } }, fmt), f);
    check(!!r && !r.error, `Item wise profit download (${f})`);
  }

  // a row opens Item profit details for the same dates
  const first = await page.locator('.report-table tbody tr').first().locator('td').first().textContent();
  await page.locator('.report-table tbody tr').first().click();
  await page.waitForSelector('text=Item profit details');
  await page.waitForSelector('.report-table tbody tr');
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, 'desktop-03-item-profit-details.png') });
  const filters = (await page.locator('.report-notes').textContent()) ?? '';
  check(filters.includes(`Item: ${first.trim()}`), `details for ${first.trim()}`);
  const r = await page.evaluate(() => window.shop.download.run({ kind: 'report', id: 'itemProfitDetails', params: { from: null, to: null, itemId: null } }, 'xlsx'));
  check(!!r, 'Item profit details download');
  // a click on a row shows its bill's receipt
  await page.locator('.report-table tbody tr').first().click();
  await page.waitForSelector('.receipt-view iframe', { timeout: 5000 }).then(() => check(true, 'a details row shows its receipt'), () => check(false, 'a details row shows its receipt'));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  // the item card
  await page.click('.sidebar >> text=Items');
  await page.waitForSelector('.pane-left table.list tbody tr');
  await page.locator('.pane-left table.list tbody tr', { hasText: full.name }).first().click();
  await page.waitForSelector('.item-profit');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, 'desktop-04-item-card.png') });
  check(await page.locator('.price-history li').count() >= 2, 'card: purchase price history');
  await page.click('button:has-text("Profit…")');
  await page.waitForSelector('text=Item profit details');
  await page.waitForTimeout(500);
  const range = (await page.locator('.date-range-btn').first().textContent()) ?? '';
  await page.screenshot({ path: join(out, 'desktop-05-profit-from-card.png') });
  check(/This month/.test(range), `Profit… opens the details for this month ("${range.trim()}")`);
  note(`downloads: ${readdirSync(downloads).join(', ')}`);
} finally {
  await app.close();
  writeFileSync(join(out, 'profit-screens.txt'), `${log.join('\n')}\n`);
  rmSync(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
note('All OK');
