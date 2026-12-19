// Settings > Phones > "Make phone pass" in the built desktop app, with a MADE-UP shop and the
// fake Google server (no real Google, no real pass): refused before Drive is connected; after the
// first backup it saves a pass that names the shop's Sync sheet and Drive folder and holds a token
// the (fake) Google accepts. Usage (after npx electron-vite build && npm run native:electron):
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

const app = await electron.launch({
  args: ['.', `--user-data-dir=${userData}`],
  env: {
    ...process.env, ARSALSOFT_DEV_UNLOCK: '1', ARSALSOFT_DEV_NO_REVOCATION: '1', SHOP_BILLING_DB: db,
    ARSALSOFT_GOOGLE_CLIENT: clientFile, ARSALSOFT_DEV_GOOGLE_BASE: base, ARSALSOFT_DEV_PASS_FILE: passFile,
  },
});
try {
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1366, height: 768 }).catch(() => undefined);
  await page.waitForSelector('.sidebar');
  const openPhones = async () => {
    await page.keyboard.press('Alt+t');
    await page.waitForSelector('.tabs');
    await page.click('.tabs button:has-text("Phones")');
    await page.waitForSelector('text=Make phone pass');
  };

  // before Drive is connected: refused, nothing written
  await openPhones();
  await page.click('button:has-text("Make phone pass")');
  await page.waitForSelector('.toast');
  const refused = (await page.locator('.toast').last().textContent()) ?? '';
  check(/Connect Google Drive first/.test(refused) && !existsSync(passFile), `not connected: refused ("${refused.trim()}"), no file`);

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

  await openPhones();
  await page.screenshot({ path: join(out, '01-settings-phones.png') });
  await page.click('button:has-text("Make phone pass")');
  await page.waitForSelector('text=Saved:', { timeout: 10000 });
  await page.screenshot({ path: join(out, '02-phone-pass-saved.png') });
  check(existsSync(passFile), 'pass saved to the chosen file');
  const pass = JSON.parse(readFileSync(passFile, 'utf8'));
  check(process.platform === 'win32' || (statSync(passFile).mode & 0o077) === 0, 'pass file readable by its owner only');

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
} finally {
  await app.close();
  fake.stdin.write('stop\n');
  writeFileSync(join(out, 'phone-pass-check.txt'), `${log.join('\n')}\n`);
  rmSync(work, { recursive: true, force: true });
}
if (failed) process.exit(1);
note('All OK');
