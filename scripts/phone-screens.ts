// Phone screens with a MADE-UP shop, through the whole phone flow, no real Google, no real key:
//   1. a made-up shop (scripts/fake-shop.ts, "big": 10,000 more sales) is sent to the fake Google
//      server by the desktop's sync engine, as the shop laptop would send it to Drive;
//   2. the phone build (vite --mode screens) opens in a 390 x 844 window with a made-up phone
//      pass, joins as a phone, reads the whole history (progress bar), and is used; then every
//      screen at 360 and 412 wide (<folder>/360, <folder>/412) is checked for anything cut off,
//      off the edge or overlapping (scripts/phone-layout.ts);
//   3. ArsalSoft's list (signed here with a throwaway test key) turns the shop off: the phone locks;
//   4. a phone that never reached the list and is offline asks to connect once.
// Usage: npm run native:node && npx tsx scripts/phone-screens.ts <screens folder>
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { DataService } from '../src/db/data-service';
import { openDatabase } from '../src/db/open';
import { SyncEngine } from '../src/main/sync/engine';
import { endpointsAt, GoogleApi } from '../src/main/sync/google-api';
import { DriveLayout } from '../src/main/sync/layout';
import { SyncStore } from '../src/main/sync/sync-store';
import { TokenManager } from '../src/main/sync/tokens';
import { phonePassText } from '../src/shared/phone-pass';
import { FakeGoogle } from '../tests/fake-google';
import { widthTour } from './phone-layout';
import { addShop, EMPTY_LIST, signList, blockShop } from '../tools/license/shops-lib.mjs';

const outArg = process.argv[2];
if (!outArg) {
  console.error('Usage: npx tsx scripts/phone-screens.ts <screens folder>');
  process.exit(2);
}
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const ROOT = resolve(import.meta.dirname, '..');
const work = mkdtempSync(join(tmpdir(), 'phone-screens-'));
const log: string[] = [];
const note = (l: string) => {
  log.push(l);
  console.log(l);
};

// ------------------------------------------------- 1. made-up shop into fake Drive
const fake = await new FakeGoogle().start();
const shopDb = join(work, 'shop.db');
execFileSync('npx', ['tsx', 'scripts/fake-shop.ts', shopDb, join(work, 'ids.json'), 'normal', ...(process.env.PHONE_SCREENS_SMALL ? [] : ['big'])], { cwd: ROOT, stdio: 'inherit' });
const db = openDatabase(shopDb);
const ds = new DataService(db);
const endpoints = endpointsAt(fake.base);
const client = { clientId: 'made-up-client.apps.example', clientSecret: 'made-up-secret' };
const refreshToken = fake.issueRefreshToken();
const gapi = new GoogleApi({ endpoints, tokens: new TokenManager({ fetch: (u, i) => fetch(u, i), endpoints, client, refreshToken }) });
const store = new SyncStore(db);
const desktop = new SyncEngine({ db, ds, api: gapi, store, layout: new DriveLayout(gapi, store, () => 'Sample Traders'), deviceName: 'Shop laptop' });
let t = Date.now();
await desktop.syncOnce();
const unsent = () => (db.prepare('SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NULL').get() as { n: number }).n;
while (unsent() > 0) await desktop.syncOnce();
const sheet = store.fileId('sync_sheet')!;
const rowsInDrive = fake.tab(sheet, 'changes').length - 1;
note(`Desktop sent the made-up shop's history: ${rowsInDrive} changes in ${((Date.now() - t) / 1000).toFixed(1)} s`);

// the made-up phone pass, as the desktop makes it (src/main/sync/phone-pass-file.ts)
const pass = phonePassText({
  kind: 'arsalsoft-phone-pass', v: 1, shopId: 'shop99', shopName: 'Sample Traders', spreadsheetId: sheet, folderId: store.fileId('root')!,
  clientId: client.clientId, clientSecret: client.clientSecret, refreshToken, madeAt: new Date().toISOString(),
});

// ArsalSoft's list, signed with a throwaway test key (made here, never saved)
const keys = generateKeyPairSync('ed25519');
const privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const listDir = join(work, 'list');
mkdirSync(listDir);
let list = addShop(EMPTY_LIST, 'shop99', 'Sample Traders');
const publish = (l: typeof list) => {
  const signed = signList(l, privatePem);
  writeFileSync(join(listDir, 'shops.json'), signed.text);
  writeFileSync(join(listDir, 'shops.json.sig'), signed.sig);
  return signed.list;
};
list = publish(list);

// ------------------------------------------------ 2. the phone build and a server
execFileSync('npx', ['vite', 'build', '-c', 'vite.phone.config.ts', '--mode', 'screens', '--logLevel', 'warn'], {
  cwd: ROOT, stdio: 'inherit', env: { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true' },
});
const web = join(ROOT, 'dist-phone-screens');
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.sig': 'text/plain' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  const file = path.startsWith('/list/') ? join(listDir, path.slice(6)) : join(web, path === '/' ? 'index.html' : path);
  if (!file.startsWith(web) && !file.startsWith(listDir)) return void res.writeHead(403).end();
  if (!existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  createReadStream(file).pipe(res);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

async function openPhone(name: string, params: Record<string, string>) {
  const q = new URLSearchParams(params).toString();
  const app = await electron.launch({
    args: [join(ROOT, 'scripts/phone-window.cjs')],
    env: { ...process.env, PHONE_URL: `${base}/?${q}`, PHONE_PASS: pass, PHONE_USERDATA: join(work, `phone-${name}`) },
  });
  const page = await app.firstWindow();
  page.on('console', (m) => note(`  [phone ${name} ${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => note(`  [phone ${name} error] ${e.message}`));
  current = page;
  opened.push(app);
  return { app, page };
}
let current: Page | null = null;
const opened: ElectronApplication[] = [];
let shotNo = 0;
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(300);
  const file = join(out, `${String(++shotNo).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  note(`  screenshot ${file.split('/').pop()}`);
};
const tap = async (page: Page, text: string, within = 'body') => {
  await page.locator(within).getByRole('button', { name: text, exact: true }).first().click();
  await page.waitForTimeout(250);
};

const pk = publicPem;
try {
  // a slow network, so the first read shows its progress
  fake.delayMs = 60;
  t = Date.now();
  const { app, page } = await openPhone('a', { google: fake.base, list: `${base}/list`, pk });
  await page.waitForSelector('.first-sync, .home-screen', { timeout: 120_000 });
  // the progress shows while the history is read (a big shop: many pages); catch it if we can
  const caught = await page
    .waitForFunction(() => {
      const m = /([\d,]+) of ([\d,]+)/.exec(document.querySelector('.first-sync')?.textContent ?? '');
      return !!m && Number(m[1].replace(/,/g, '')) > 0;
    }, null, { timeout: 60_000 })
    .then(() => true, () => false);
  if (caught) await shot(page, 'first-open-getting-data');
  else note('  (the first read was too quick to catch its progress bar)');
  fake.delayMs = 0;
  await page.waitForSelector('.home-screen', { timeout: 300_000 });
  note(`Phone: joined and read ${rowsInDrive} changes in ${((Date.now() - t) / 1000).toFixed(1)} s (with a slow network at first)`);
  const devices = fake.tab(sheet, 'devices').slice(1).map((r) => `${r[1]} (${r[2]}, ${r[3]})`);
  note(`Devices tab: ${devices.join('; ')}`);
  await shot(page, 'home');

  // a sale on the phone
  await tap(page, 'New sale', '.tabbar');
  await page.waitForSelector('.sale-screen');
  await page.waitForTimeout(400);
  await shot(page, 'new-sale-empty');
  // nothing has the cursor when the bill opens: no keyboard, no party list until a box is tapped
  const quiet = await page.evaluate(() => {
    const a = document.activeElement;
    const typing = a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement;
    return !typing && !document.querySelector('.search-list');
  });
  note(`  New sale opens with the keyboard down (no box focused, no list open): ${quiet ? 'yes' : 'NO'}`);
  if (!quiet) process.exitCode = 1;
  await page.locator('.sale-screen .search-select input').first().click(); // the user taps the party box
  await page.keyboard.type('Test Customer One', { delay: 10 });
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await page.keyboard.type('Sample Rice', { delay: 10 });
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  await page.keyboard.type('2', { delay: 10 });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await shot(page, 'new-sale-filled');
  await page.keyboard.press('Control+s');
  await page.waitForSelector('.home-screen');
  // the phone's own bill (the made-up shop also has bills with later dates)
  const bill = await page.evaluate(async () => {
    const r = await window.shop.call('listBills', [{ txnType: 'sale', limit: 100000 }]);
    return r.ok ? ((r.value as { rows: { refNumber: string; id: string }[] }).rows.find((b) => /^M\d+-/.test(b.refNumber)) ?? null) : null;
  });
  note(`Sale saved on the phone: bill ${bill?.refNumber}`);
  await page.waitForTimeout(3000); // sent within a few seconds
  const fromPhone = fake.tab(sheet, 'changes').filter((r) => String(r[6] ?? '').length && String(r[3]) === bill?.id).length;
  note(`  in the Sync sheet: ${fromPhone ? 'yes' : 'NOT YET'}`);
  await desktop.syncOnce();
  const onDesktop = db.prepare('SELECT ref_number FROM transactions WHERE id = ?').get(bill?.id) as { ref_number: string } | undefined;
  note(`  on the desktop after its next sync: ${onDesktop ? onDesktop.ref_number : 'not there'}`);
  const billDate = (db.prepare('SELECT txn_date FROM transactions WHERE id = ?').get(bill?.id) as { txn_date: string } | undefined)?.txn_date;
  const daySheet = billDate ? store.fileId(`daysheet:${billDate}`) : null;
  const onDaySheet = daySheet ? fake.tab(daySheet, 'Sales').filter((r) => r[3] === bill?.refNumber).length : 0;
  note(`  on the desktop's Drive day sheet for ${billDate}: ${onDaySheet === 1 ? 'yes, once' : `${onDaySheet} rows`}`);
  if (onDaySheet !== 1) process.exitCode = 1;

  await tap(page, 'Parties', '.tabbar');
  await page.waitForSelector('table.list');
  await shot(page, 'parties');
  // a list with a card: the first tap only selects (the card shows), a tap on it again opens
  const partyRow = page.locator('.pane-left table.list tbody tr').filter({ hasText: 'Test Customer One' }).first();
  await partyRow.click();
  await page.waitForTimeout(600);
  const firstTap = await page.evaluate(() => ({
    list: !!document.querySelector('.panes .pane-left table.list'),
    selected: document.querySelector('.pane-left tbody tr.sel')?.textContent?.includes('Test Customer One') ?? false,
  }));
  note(`  Parties: the first tap on a party only selects it: ${firstTap.list && firstTap.selected ? 'yes' : `NO (${JSON.stringify(firstTap)})`}`);
  if (!(firstTap.list && firstTap.selected)) process.exitCode = 1;
  await shot(page, 'party');
  await partyRow.click();
  await page.waitForTimeout(600);
  const opened = (await page.locator('.page-header h1').first().textContent()) === 'Test Customer One' && !(await page.locator('.panes .pane-left table.list').count());
  note(`  Parties: a tap on the selected party opens it: ${opened ? 'yes' : 'NO'}`);
  if (!opened) process.exitCode = 1;
  await shot(page, 'party-opened');
  await tap(page, 'Items', '.tabbar');
  await page.waitForSelector('table.list');
  await shot(page, 'items');
  await tap(page, 'More', '.tabbar');
  await shot(page, 'more');
  await tap(page, 'Bills', '.more-menu');
  await page.waitForSelector('table.list');
  await shot(page, 'bills');
  // a list without a card: one tap opens the bill
  const firstBill = page.locator('table.list tbody tr').first();
  const firstNo = (await firstBill.locator('td').nth(1).textContent())?.trim();
  await firstBill.click();
  const billOpened = await page.waitForSelector('.sale-screen', { timeout: 5_000 }).then(() => true, () => false);
  note(`  Bills: one tap on bill ${firstNo} opens it: ${billOpened ? 'yes' : 'NO'}`);
  if (!billOpened) process.exitCode = 1;
  await shot(page, 'bill-one-tap');
  const quietBill = await page.evaluate(() => !(document.activeElement instanceof HTMLInputElement) && !document.querySelector('.search-list'));
  note(`  The opened bill shows with the keyboard down: ${quietBill ? 'yes' : 'NO'}`);
  if (!quietBill) process.exitCode = 1;
  await tap(page, 'More', '.tabbar');
  await tap(page, 'Reports', '.more-menu');
  await page.waitForTimeout(500);
  await shot(page, 'reports');
  await tap(page, 'More', '.tabbar');
  await tap(page, 'Settings', '.more-menu');
  await page.waitForTimeout(500);
  await shot(page, 'settings');

  // every screen at 360 and 412 wide: anything cut off, off the edge or overlapping
  const problems = await widthTour(app, page, out, note);
  note(problems ? `Layout: ${problems} problem(s) at 360 / 412 wide (listed above)` : 'Layout: nothing cut off or overlapping at 360 and 412 wide');
  if (problems) process.exitCode = 1;

  // 3. ArsalSoft turns the shop off
  list = publish(blockShop(list, 'shop99'));
  await tap(page, 'Home', '.tabbar');
  await page.evaluate(() => window.shop.license.checkNow());
  await page.waitForSelector('.lock-screen', { timeout: 15_000 });
  await shot(page, 'turned-off');
  await app.close();

  // 4. a new phone, offline, never reached the list
  const second = await openPhone('b', { pk });
  await second.page.waitForSelector('.lock-screen', { timeout: 30_000 });
  await shot(second.page, 'connect-once');
  await second.app.close();
} catch (err) {
  if (current) await current.screenshot({ path: join(out, 'FAILED-last-screen.png') }).catch(() => undefined);
  note(`FAILED: ${(err as Error).message.split('\n')[0]}`);
  process.exitCode = 1;
} finally {
  for (const a of opened) await a.close().catch(() => undefined);
  server.close();
  db.close();
  await fake.stop();
  writeFileSync(join(out, 'phone-screens-notes.txt'), `${log.join('\n')}\n`);
  rmSync(work, { recursive: true, force: true });
}
note(`Screens in ${out}`);
