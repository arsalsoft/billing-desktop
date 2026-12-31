// Walks every main screen, tab, report and the main dialogs of the built app and lists the
// text shown (text, placeholders, tooltips). Used to check the Urdu screens: with
// --lang ur it lists English words still on screen.
//   npx electron-vite build && npm run native:electron && node scripts/ui-texts.mjs <made-up shop .db> <out .json> [--lang ur]
import { _electron as electron } from 'playwright-core';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [dbPath, outFile, , lang = 'en'] = process.argv.slice(2);
const app = await electron.launch({
  args: ['.', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'texts-'))}`],
  env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', SHOP_BILLING_DB: dbPath, ARSALSOFT_GOOGLE_CLIENT: '' },
});
const page = await app.firstWindow();
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
await page.waitForSelector('.home-cards');
if (lang === 'ur') {
  await page.evaluate(() => localStorage.setItem('ui.lang', 'ur'));
  await page.reload();
  await page.waitForSelector('.home-cards');
}
const found = new Map(); // text -> where
const grab = async (where) => {
  await page.waitForTimeout(500);
  const texts = await page.evaluate(() => {
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (!p || p.closest('script,style,[hidden],.dev-banner')) continue;
      const t = n.data.replace(/\s+/g, ' ').trim();
      if (t) out.push(t);
    }
    for (const el of document.querySelectorAll('[placeholder],[title],[aria-label]')) {
      for (const a of ['placeholder', 'title', 'aria-label']) {
        const v = el.getAttribute(a);
        if (v && v.trim()) out.push(v.trim());
      }
    }
    for (const o of document.querySelectorAll('option')) if (o.textContent.trim()) out.push(o.textContent.trim());
    return out;
  });
  for (const t of texts) if (!found.has(t)) found.set(t, where);
};
const key = async (k, where, wait = 0) => {
  await page.keyboard.press(k);
  if (wait) await page.waitForTimeout(wait);
  if (where) await grab(where);
};
const tabs = async (screen, n) => {
  for (let i = 1; i <= n; i++) await key(`Alt+${i}`, `${screen} tab ${i}`);
};

await grab('home');
await page.getByRole('button', { name: /Close the day|دن/ }).first().click();
await grab('close day dialog');
await page.keyboard.press('Escape');
await key('Alt+s', 'sale');
await key('Alt+c', 'sale cash');
await key('Alt+u', 'purchase');
await key('Alt+p', 'money received');
await key('Alt+o', 'money paid');
await key('Alt+x', 'expenses');
await key('Control+n', 'expense');
await key('Alt+q', 'documents');
await tabs('documents', 8);
await key('Alt+1');
// the made-up bills have fixed dates: not always in this month
await key('Alt+d');
await page.locator('.date-range-panel li', { hasText: /^(All dates|تمام تاریخیں)$/ }).click();
await page.waitForTimeout(500);
await page.locator('.table-card tbody tr').first().click();
await page.waitForSelector('.receipt-view iframe');
await grab('receipt');
await page.keyboard.press('Escape');
await key('Alt+3');
await key('Control+n', 'new document');
await key('Alt+q');
await key('Alt+7', 'returns');
await key('Control+n', 'new return');
await key('Alt+k', 'cash bank');
await key('Control+j', 'cash dialog');
await page.keyboard.press('Escape');
await key('Control+t', 'transfer dialog');
await page.keyboard.press('Escape');
await key('Control+n', 'bank dialog');
await page.keyboard.press('Escape');
await key('Alt+2', 'cheques');
await key('Alt+e', 'records');
await key('Alt+b', 'bills');
await tabs('bills', 5);
await key('Alt+1');
await key('Control+g', 'bills chart');
await page.keyboard.press('Escape');
await key('Alt+n', 'parties');
await page.locator('.pane-list').focus();
await key('ArrowDown', 'party pane');
await page.locator('.pane-right .mode-switch button').nth(1).click();
await grab('party items');
await page.locator('.pane-list').focus();
await key('Enter', 'party full record');
await page.keyboard.press('Escape');
await page.getByRole('button', { name: /Reminders|یاد/ }).first().click();
await grab('reminders dialog');
await page.keyboard.press('Escape');
await key('Control+n', 'party form');
await key('Alt+i', 'items');
await page.locator('.pane-list').focus();
await key('ArrowDown', 'item pane');
await key('Control+j', 'adjust dialog');
await page.keyboard.press('Escape');
await key('Alt+2', 'categories');
await key('Alt+3', 'units');
await key('Alt+1');
await key('Control+n', 'item form');
await key('Alt+r', 'reports');
const reports = await page.locator('.report-list li li').count();
for (let i = 0; i < reports; i++) {
  const li = page.locator('.report-list li li').nth(i);
  if ((await li.locator('small').count()) > 0) continue; // opens Records (in any language)
  await li.click();
  await grab(`report ${i}`);
}
await key('Alt+t', 'settings');
await tabs('settings', 8);
await key('Alt+h', 'home again');
const list = [...found.entries()].map(([text, where]) => ({ text, where }));
writeFileSync(outFile, JSON.stringify(list, null, 1));
console.log(`${list.length} texts`);
await app.close();
