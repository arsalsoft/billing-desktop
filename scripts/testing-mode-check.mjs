// Testing mode in the built desktop app (ArsalSoft's switch, src/main/shop-mode.ts), with the fake
// Google server (no real Google): the shop is live and backed up; ArsalSoft turns testing on while
// a bill is being typed (it waits); bills and items made while testing stay out of the shop's own
// database and Google Drive, also after a restart; testing off opens the shop's own data as it was
// left. Uses a made-up shop, or a copy of the database given. Usage (after npx electron-vite build
// && npm run native:electron):
//   node scripts/testing-mode-check.mjs <screenshot folder> [db to copy]
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { _electron as electron } from 'playwright-core';

const [outArg, dbArg] = process.argv.slice(2);
if (!outArg) {
  console.error('Usage: node scripts/testing-mode-check.mjs <screenshot folder> [db to copy]');
  process.exit(2);
}
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'testing-mode-check-'));
let failed = false;
const note = (l) => console.log(l);
const check = (ok, what) => {
  note(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};

const fake = spawn('npx', ['tsx', 'scripts/fake-google-server.ts', '0'], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: fake.stdout });
const nextLine = () => new Promise((r) => lines.once('line', (l) => r(JSON.parse(l))));
const { base } = await nextLine();
const drive = async () => {
  fake.stdin.write('tree\n');
  return nextLine();
};

const db = join(work, 'shop.db');
if (dbArg) copyFileSync(resolve(dbArg), db);
else execFileSync('npx', ['tsx', 'scripts/fake-shop.ts', db, join(work, 'ids.json'), 'normal'], { stdio: 'inherit' });
const testDb = join(work, 'testing', 'shop.db');
const clientFile = join(work, 'google-client.json');
writeFileSync(clientFile, JSON.stringify({ installed: { client_id: 'made-up-client.apps.example', client_secret: 'made-up-secret', redirect_uris: ['http://localhost'] } }));
const userData = join(work, 'ud');
mkdirSync(userData);
const backupFolder = join(work, 'usb');
mkdirSync(backupFolder);
writeFileSync(join(userData, 'local-backup.json'), JSON.stringify({ folder: backupFolder, lastAt: null, lastFile: null, lastError: null }));
const modeFile = join(work, 'mode.txt');
const setMode = (m) => writeFileSync(modeFile, m);
setMode('live');

const appLog = [];
let app;
let page;
async function launch() {
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    env: {
      ...process.env, ARSALSOFT_DEV_UNLOCK: '1', ARSALSOFT_DEV_NO_REVOCATION: '1', SHOP_BILLING_DB: db, ARSALSOFT_DEV_MODE_FILE: modeFile,
      ARSALSOFT_GOOGLE_CLIENT: clientFile, ARSALSOFT_DEV_GOOGLE_BASE: base, ARSALSOFT_DEV_PASS_FILE: join(work, 'pass.json'),
    },
  });
  app.process().stdout.on('data', (d) => appLog.push(String(d)));
  app.process().stderr.on('data', (d) => appLog.push(String(d)));
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1366, height: 768 }).catch(() => undefined);
  await page.waitForSelector('.home-cards');
}
const shot = async (name) => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `${name}.png`) });
};
const call = (method, ...args) =>
  page.evaluate(
    async ([m, a]) => {
      const r = await window.shop.call(m, a);
      if (!r.ok) throw new Error(r.error);
      return r.value;
    },
    [method, args],
  );
const state = () => page.evaluate(() => window.shop.license.status());
const checkNow = () => page.evaluate(() => window.shop.license.checkNow());
const sales = async () => (await call('listBills', { txnType: 'sale', limit: 1 })).count;
/** Backed up and nothing waiting. */
const sentAll = () =>
  page.waitForFunction(
    async () => {
      const r = await window.shop.backup.status();
      return r.ok && r.value.state === 'idle' && r.value.waiting === 0 && !!r.value.lastSentAt;
    },
    null,
    { timeout: 180_000, polling: 1000 },
  );
/** A cash sale of the first item in stock, typed like the shop does. */
const typeSale = async (itemName) => {
  await page.keyboard.press('Alt+s');
  await page.waitForSelector('.sale-screen');
  await page.waitForSelector('.tag-counter', { timeout: 3000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  if ((await page.textContent('.mode-switch button.on'))?.trim().toLowerCase() !== 'cash') {
    await page.keyboard.press('Alt+c');
    await page.waitForTimeout(300);
  }
  await page.getByLabel('Item line 1').focus().catch(() => undefined);
  await page.keyboard.type(itemName, { delay: 10 });
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
};
const save = async () => {
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(900);
  // the receipt of the saved bill is on the screen
  if (await page.locator('.receipt-view').count()) await page.keyboard.press('Escape');
};
const bannerShows = () => page.locator('.banner-testing').count().then((n) => n === 1);

try {
  await launch();
  await call('saveSettings', { printAfterSave: false }).catch(() => undefined);
  await page.evaluate(() => window.shop.backup.connect());
  await sentAll();
  const items = await call('listItems', '', false);
  const item = items.find((i) => i.stockMilli >= 10_000 && i.salePricePaise > 0 && items.filter((x) => x.name.startsWith(i.name)).length === 1);

  // -------------------------------------------------- live: one real sale
  const start = await sales();
  await typeSale(item.name);
  await save();
  check((await sales()) === start + 1, `live: a sale is saved (${start} -> ${await sales()})`);
  await page.waitForTimeout(3000);
  await sentAll();
  const driveLive = (await drive()).changeRows;
  check(!(await bannerShows()) && (await state()).mode === 'live', 'live: no testing banner');
  const liveStock = (await call('item', item.id)).stockMilli;

  // ------------------------------------- testing turned on during an open bill
  await typeSale(item.name);
  setMode('testing');
  await checkNow();
  await page.waitForTimeout(3500);
  const waiting = await state();
  check(waiting.mode === 'live' && waiting.modePending === 'testing' && (await page.locator('.sale-screen').count()) === 1, 'testing turned on while a bill is typed: the bill stays, the change waits');
  await shot('01-waiting-for-the-open-bill');
  await save(); // this bill was started in the shop's own data: it is saved there
  await page.waitForFunction(async () => (await window.shop.license.status()).mode === 'testing', null, { timeout: 60_000 });
  await page.waitForSelector('.home-cards, .sale-screen');
  await page.waitForSelector('.banner-testing');
  await shot('02-testing-home');
  check(existsSync(testDb), 'testing data is its own file in the "testing" folder');
  check((await sales()) === start + 2, 'testing starts with all the shop data, the bill just saved too');
  const driveAtSwitch = (await drive()).changeRows;
  check(driveAtSwitch >= driveLive, `Drive had ${driveAtSwitch} changes when testing started`);

  // ------------------------------------------ bills and items while testing
  await typeSale(item.name);
  await shot('03-testing-sale');
  await save();
  const unit = (await call('item', item.id)).unitId;
  const newItem = await page.evaluate(() => crypto.randomUUID());
  await call('saveItem', { id: newItem, name: 'ZZ Practice Item', code: null, categoryId: null, unitId: unit, salePricePaise: 5000, purchasePricePaise: 4000, openingStockMilli: 0, openingStockDate: null, minStockMilli: 0 });
  check((await sales()) === start + 3, 'testing: a sale is saved in the testing data');
  await page.keyboard.press('Alt+t');
  await page.waitForSelector('.tabs');
  await page.click('.tabs button:has-text("Backup")');
  await page.waitForSelector('text=Backup is off while testing.');
  await shot('04-testing-backup-tab');
  await page.click('.tabs button:has-text("Phones")');
  await shot('05-testing-phones-tab');
  const refused = await page.evaluate(async () => {
    const s = await window.shop.backup.sendNow();
    const c = await window.shop.backup.connect();
    return [s, c].map((r) => (r.ok ? 'ALLOWED' : r.error));
  });
  check(refused.every((e) => e.startsWith('Not while testing')), `Google Drive actions are refused: ${refused[0]}`);

  // ------------------------------------------------ closed and opened again
  await app.close();
  await launch();
  check((await bannerShows()) && (await sales()) === start + 3, 'closed and opened: still testing, with the testing bill');
  await page.waitForTimeout(7000); // the day's second backup would be made 5 s after the start
  const usb = readdirSync(backupFolder);
  check(usb.length <= 1, `second backup folder: ${usb.length ? usb.join(', ') : 'nothing'} (none made while testing)`);
  const driveTesting = (await drive()).changeRows;
  check(driveTesting === driveAtSwitch, `Drive got nothing while testing (${driveAtSwitch} -> ${driveTesting} changes)`);

  // -------------------------------------------------------- testing turned off
  setMode('live');
  await checkNow();
  await page.waitForFunction(async () => (await window.shop.license.status()).mode === 'live', null, { timeout: 60_000 });
  await page.waitForSelector('.home-cards');
  await shot('06-live-again');
  check(!(await bannerShows()), 'testing off: no banner');
  check((await sales()) === start + 2, `the shop's own data has only its own ${start + 2} sales`);
  check(!(await call('listItems', 'ZZ Practice', false)).length, 'the practice item is not in the shop data');
  check((await call('item', item.id)).stockMilli === liveStock - 1000, 'stock is as after the last real sale');
  const old = readdirSync(join(work, 'testing', 'old')).filter((f) => f.endsWith('.db'));
  check(!existsSync(testDb) && old.length === 1, `the testing data was put aside: ${old.join(', ')}`);

  await sentAll();
  await typeSale(item.name);
  await save();
  await page.waitForTimeout(3000);
  await sentAll();
  const driveEnd = (await drive()).changeRows;
  check(driveEnd > driveAtSwitch, `Google Drive backup goes on by itself (${driveAtSwitch} -> ${driveEnd} changes)`);
  await page.waitForTimeout(500);
  await shot('07-live-backup-goes-on');

  // -------------------------------- testing cannot start: never the shop's own data
  const own = await sales();
  await app.close();
  rmSync(join(work, 'testing'), { recursive: true, force: true });
  writeFileSync(join(work, 'testing'), 'a file where the folder should be');
  setMode('testing');
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', ARSALSOFT_DEV_NO_REVOCATION: '1', SHOP_BILLING_DB: db, ARSALSOFT_DEV_MODE_FILE: modeFile, ARSALSOFT_GOOGLE_CLIENT: clientFile, ARSALSOFT_DEV_GOOGLE_BASE: base },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1366, height: 768 }).catch(() => undefined);
  const said = await page.waitForSelector('text=/Testing could not be started/', { timeout: 20_000 }).then(() => true, () => false);
  await shot('08-testing-could-not-start');
  check(said && !(await page.locator('.home-cards').count()), 'testing cannot start: the app says so and opens nothing');
  setMode('live');
  await checkNow();
  await page.waitForSelector('.home-cards', { timeout: 20_000 });
  check((await sales()) === own, "turned back to live: the shop's own data opens");
} catch (err) {
  await page?.screenshot({ path: join(out, 'FAILED.png') }).catch(() => undefined);
  note(`FAIL ${err.message.split('\n').slice(0, 3).join(' ')}`);
  note(appLog.join('').split('\n').slice(-25).join('\n'));
  failed = true;
} finally {
  await app?.close().catch(() => undefined);
  fake.stdin.write('stop\n');
  rmSync(work, { recursive: true, force: true });
}
note(failed ? 'SOMETHING FAILED' : 'All good');
process.exitCode = failed ? 1 : 0;
