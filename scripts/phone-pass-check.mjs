// Settings > Phones in the built desktop app, with a MADE-UP shop and the fake Google server (no
// real Google, no real pass): the phone pass is made by itself in the app's data folder
// (<userData>/phone-pass/<shop>-phone-pass.json) once Drive is connected and the first backup has
// made the folder and Sync sheet; it names them and holds a token the (fake) Google accepts.
// "Save a copy…" saves the same pass; a computer connected before this version makes it on its
// next start; Disconnect deletes it. Usage (after npx electron-vite build && npm run native:electron):
//   node scripts/phone-pass-check.mjs <screenshot folder>
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { _electron as electron } from 'playwright-core';

const outArg = process.argv[2];
if (!outArg) {
  console.error('Usage: node scripts/phone-pass-check.mjs <screenshot folder>');
  process.exit(2);
}
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'phone-pass-check-'));
const log = [];
const note = (l) => {
  log.push(l);
  console.log(l);
};
let failed = false;
const check = (ok, what) => {
  note(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};

const fake = spawn('npx', ['tsx', 'scripts/fake-google-server.ts', '0'], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: fake.stdout });
const nextLine = () => new Promise((r) => lines.once('line', (l) => r(JSON.parse(l))));
const { base } = await nextLine();

const db = join(work, 'shop.db');
execFileSync('npx', ['tsx', 'scripts/fake-shop.ts', db, join(work, 'ids.json'), 'normal'], { stdio: 'inherit' });
const clientFile = join(work, 'google-client.json');
writeFileSync(clientFile, JSON.stringify({ installed: { client_id: 'made-up-client.apps.example', client_secret: 'made-up-secret', redirect_uris: ['http://localhost'] } }));
const userData = join(work, 'ud');
mkdirSync(userData);
writeFileSync(join(userData, 'shop.json'), JSON.stringify({ shopId: 'shop99' })); // the shop code, as on setup day
const passFile = join(work, 'shop99-phone-pass.json');

const autoPass = join(userData, 'phone-pass', 'shop99-phone-pass.json');
const launch = () =>
  electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    env: {
      ...process.env, ARSALSOFT_DEV_UNLOCK: '1', ARSALSOFT_DEV_NO_REVOCATION: '1', SHOP_BILLING_DB: db,
      ARSALSOFT_GOOGLE_CLIENT: clientFile, ARSALSOFT_DEV_GOOGLE_BASE: base, ARSALSOFT_DEV_PASS_FILE: passFile,
    },
  });
let app = await launch();
try {
  let page = await app.firstWindow();
  const openPhones = async () => {
    await page.setViewportSize({ width: 1366, height: 768 }).catch(() => undefined);
    await page.waitForSelector('.sidebar');
    await page.keyboard.press('Alt+t');
    await page.waitForSelector('.tabs');
    await page.click('.tabs button:has-text("Phones")');
    await page.waitForSelector('text=Save a copy…');
  };
  const passLine = async (re) => {
    await page.waitForSelector(`text=${re}`, { timeout: 20000 }).catch(() => undefined);
    return ((await page.locator('p', { hasText: 'Phone pass:' }).first().textContent().catch(() => '')) ?? '').trim();
  };

  // before Drive is connected: waiting, no file
  await openPhones();
  const waiting = await passLine('/Phone pass: waiting/');
  await page.screenshot({ path: join(out, '01-phones-waiting.png') });
  check(waiting === 'Phone pass: waiting for Google Drive' && !existsSync(autoPass), `not connected: "${waiting}", no file`);

  // connect (fake sign-in) and wait for the first backup
  await page.click('.tabs button:has-text("Backup")');
  await page.click('button:has-text("Connect Google Drive")');
  await page
    .waitForFunction(() => document.querySelector('.backup-dot')?.textContent?.includes('Backed up'), null, { timeout: 60000 })
    .catch(async (err) => {
      await page.screenshot({ path: join(out, 'FAILED-connect.png') });
      note(`backup status: ${JSON.stringify(await page.evaluate(async () => (await window.shop.backup.status()).value))}`);
      throw err;
    });
  note('Drive connected, first backup done');

  await page.click('.tabs button:has-text("Phones")');
  const ready = await passLine('/Phone pass: ready/');
  await page.screenshot({ path: join(out, '02-phones-ready.png') });
  check(/^Phone pass: ready \(made \d\d\/\d\d\/\d{4} \d\d:\d\d\)$/.test(ready), `made by itself: "${ready}"`);
  check(existsSync(autoPass), `pass in the app's data folder: <userData>/phone-pass/${autoPass.split('/').pop()}`);
  const pass = JSON.parse(readFileSync(autoPass, 'utf8'));
  check(process.platform === 'win32' || (statSync(autoPass).mode & 0o077) === 0, 'pass file readable by its owner only');

  // "Save a copy…": the same pass where the owner picks (the dialog; scripts skip it)
  await page.click('button:has-text("Save a copy…")');
  await page.waitForSelector('text=Saved:', { timeout: 10000 });
  await page.screenshot({ path: join(out, '03-phone-pass-copy-saved.png') });
  const copy = existsSync(passFile) ? JSON.parse(readFileSync(passFile, 'utf8')) : null;
  check(!!copy && JSON.stringify({ ...copy, madeAt: '' }) === JSON.stringify({ ...pass, madeAt: '' }), 'the copy is the same pass');

  // the pass names the Drive files the desktop made, with the desktop's client
  fake.stdin.write('tree\n');
  const tree = await nextLine();
  check(pass.kind === 'arsalsoft-phone-pass' && pass.v === 1, 'pass kind and version');
  check(pass.shopId === 'shop99' && pass.shopName === 'Sample Traders', `shop: ${pass.shopId} / ${pass.shopName}`);
  check(pass.clientId === 'made-up-client.apps.example' && pass.clientSecret === 'made-up-secret', "the desktop's own Google client");
  check(tree.tree.some((l) => l.endsWith('/_sync/Sync')), 'the Sync sheet exists in Drive');
  const ids = await page.evaluate(async () => (await window.shop.backup.status()).value);
  check(pass.folderId === ids.folderId, 'pass folder = the shop folder in Drive');
  // the refresh token works against (fake) Google
  const tokenRes = await fetch(`${base}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: pass.refreshToken, client_id: pass.clientId, client_secret: pass.clientSecret }).toString(),
  });
  check(tokenRes.ok, 'the pass refresh token gives an access token');
  const sheetRes = await fetch(`${base}/v4/spreadsheets/${pass.spreadsheetId}/values/${encodeURIComponent('devices!A1:F5')}`, {
    headers: { Authorization: `Bearer ${(await tokenRes.json()).access_token}` },
  });
  const devices = sheetRes.ok ? (await sheetRes.json()).values ?? [] : [];
  check(devices.length >= 2 && devices[1][2] === 'desktop', `pass sheet = the Sync sheet (devices tab: ${devices.slice(1).map((d) => d[1]).join(', ')})`);

  // a computer connected before this version: the pass is made on the next start
  const made = pass.madeAt;
  await app.close();
  rmSync(join(userData, 'phone-pass'), { recursive: true, force: true });
  app = await launch();
  page = await app.firstWindow();
  await openPhones();
  const again = await passLine('/Phone pass: ready/');
  check(existsSync(autoPass) && /ready/.test(again), `next start of a connected computer: made again ("${again}")`);
  const restarted = JSON.parse(readFileSync(autoPass, 'utf8'));
  // and left alone while nothing changes (a backup round later)
  await page.evaluate(() => window.shop.backup.sendNow());
  check(JSON.parse(readFileSync(autoPass, 'utf8')).madeAt === restarted.madeAt && restarted.madeAt !== made, 'not written again while nothing changed');

  // Disconnect: the pass goes
  await page.click('.tabs button:has-text("Backup")');
  await page.click('button:has-text("Disconnect")');
  await page.click('.modal button:has-text("Disconnect")');
  await page.waitForTimeout(800);
  await page.click('.tabs button:has-text("Phones")');
  const gone = await passLine('/Phone pass: waiting/');
  await page.screenshot({ path: join(out, '04-phones-after-disconnect.png') });
  check(!existsSync(autoPass) && gone === 'Phone pass: waiting for Google Drive', `disconnected: file deleted, "${gone}"`);
} finally {
  await app.close();
  fake.stdin.write('stop\n');
  writeFileSync(join(out, 'phone-pass-check.txt'), `${log.join('\n')}\n`);
  rmSync(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
note('All OK');
