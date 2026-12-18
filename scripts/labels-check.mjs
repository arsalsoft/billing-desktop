// Checks the key labels on every main screen of the built app: none with the setting off
// (the default), all back with it on. Also tooltips and button heights.
//   npx electron-vite build && npm run native:electron && node scripts/labels-check.mjs <copy .db> <screenshot folder>
// Works on a copy of a database only; changes nothing in it (no entry is saved).
import { _electron as electron } from 'playwright-core';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [dbPath, outDir] = process.argv.slice(2);
if (!dbPath || !outDir) {
  console.error('Usage: node scripts/labels-check.mjs <copy .db> <screenshot folder>');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const app = await electron.launch({
  args: ['.', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'labels-'))}`],
  env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', SHOP_BILLING_DB: dbPath, ARSALSOFT_GOOGLE_CLIENT: '' },
});
const page = await app.firstWindow();
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
await page.waitForSelector('.home-cards');

const SCREENS = [
  ['Home', 'Alt+h', '.home-screen'],
  ['Sale', 'Alt+s', '.sale-screen'],
  ['Purchase', 'Alt+u', '.sale-screen'],
  ['Payment', 'Alt+p', '.payment-screen'],
  ['Expense', 'Alt+x', '.screen'],
  ['Records', 'Alt+e', '.screen'],
  ['Bills', 'Alt+b', '.sum-boxes, .list-screen'],
  ['Parties', 'Alt+n', '.panes'],
  ['Items', 'Alt+i', '.panes'],
  ['Reports', 'Alt+r', '.report-list'],
  ['Settings', 'Alt+t', '.tabs'],
  ['Documents', 'Alt+q', '.tabs'],
  ['Cash & bank', 'Alt+k', '.panes'],
];
const count = async () => {
  const out = {};
  for (const [name, key, sel] of SCREENS) {
    await page.keyboard.press(key);
    await page.waitForSelector(sel);
    await page.waitForTimeout(400);
    out[name] = { kbd: await page.locator('kbd').count(), bar: await page.locator('.shortcut-bar').count() };
  }
  await page.keyboard.press('Alt+h');
  await page.waitForSelector('.home-cards');
  return out;
};
/** Heights of a big button, a small button, a sidebar item and a tab (Parties screen, Settings tabs). */
const heights = async () => {
  const h = (sel) => page.locator(sel).first().evaluate((b) => Math.round(b.getBoundingClientRect().height * 10) / 10);
  await page.keyboard.press('Alt+n');
  await page.waitForSelector('.party-card');
  const out = { button: await h('.page-header .btn-primary'), small: await h('.pc-actions .btn-small'), sidebar: await h('.sidebar li button') };
  await page.keyboard.press('Alt+t');
  await page.waitForSelector('.tabs');
  out.tab = await h('.tabs button');
  await page.keyboard.press('Alt+h');
  await page.waitForSelector('.home-cards');
  out.home = await h('.home-actions .btn-primary');
  return out;
};

let failed = false;
const check = (ok, text) => {
  console.log(`${ok ? 'OK   ' : 'WRONG'} ${text}`);
  if (!ok) failed = true;
};

// ---- off (default)
const off = await count();
for (const [name, c] of Object.entries(off)) check(c.kbd === 0 && c.bar === 0, `off: ${name}: ${c.kbd} key labels, ${c.bar} key bar`);
const tip = await page.locator('.sidebar li button', { hasText: 'New sale' }).getAttribute('title');
check(tip === 'New sale (Alt+S)', `tooltip of the sidebar "New sale": "${tip}"`);
const homeTip = await page.locator('.home-actions .btn-primary').getAttribute('title');
check(homeTip === 'New sale (Alt+S)', `tooltip of Home "New sale" button: "${homeTip}"`);
const hOff = await heights();
await page.screenshot({ path: join(outDir, '01-home-labels-off.png') });
await page.keyboard.press('Alt+s');
await page.waitForSelector('.sale-screen');
await page.waitForTimeout(500);
await page.screenshot({ path: join(outDir, '02-sale-labels-off.png') });
await page.keyboard.press('Alt+n');
await page.waitForSelector('.panes');
await page.waitForTimeout(500);
await page.screenshot({ path: join(outDir, '03-parties-labels-off.png') });
// keys still work with the labels off (Alt+n above, and Alt+6 / Ctrl+... below)

// ---- on: Settings > General
await page.keyboard.press('Alt+t');
await page.waitForSelector('.tabs');
await page.keyboard.press('Alt+6');
await page.getByLabel('Show keyboard shortcuts on screen').check();
await page.waitForTimeout(300);
const on = await count();
for (const [name, c] of Object.entries(on)) check(c.kbd > 0 && c.bar === 1, `on: ${name}: ${c.kbd} key labels, ${c.bar} key bar`);
const hOn = await heights();
for (const k of Object.keys(hOff)) check(Math.abs(hOn[k] - hOff[k]) < 0.5, `${k} height the same: ${hOff[k]}px off, ${hOn[k]}px on`);
await page.screenshot({ path: join(outDir, '04-home-labels-on.png') });

// ---- back to off, remembered after a restart is the default store (localStorage)
await page.keyboard.press('Alt+t');
await page.waitForSelector('.tabs');
await page.keyboard.press('Alt+6');
await page.getByLabel('Show keyboard shortcuts on screen').uncheck();
await page.keyboard.press('Alt+h');
await page.waitForSelector('.home-cards');
check((await page.locator('kbd').count()) === 0, 'off again: no key labels on Home');

await app.close();
process.exit(failed ? 1 : 0);
