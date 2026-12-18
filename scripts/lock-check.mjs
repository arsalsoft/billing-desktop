// Checks the activation lock in the built app with a MADE-UP shop and made-up machine codes,
// and takes screenshots. Usage:
//   node scripts/lock-check.mjs <screenshot folder> <test private.pem (outside the repo)>
// The private key must match the public key in src/main/license/public-key.ts (the real one
// is Arslan's; to run this without it, put a test public key there temporarily and do not commit it).
// Run `npx electron-vite build` first. Never contacts the revocation list (dev switch).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { makeLicense } from '../tools/license/lib.mjs';

const [outArg, privArg] = process.argv.slice(2);
if (!outArg || !privArg) {
  console.error('Usage: node scripts/lock-check.mjs <screenshot folder> <test private.pem>');
  process.exit(2);
}
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const privatePem = readFileSync(resolve(privArg), 'utf8');
const work = mkdtempSync(join(tmpdir(), 'lock-check-'));
const log = [];
const note = (l) => {
  log.push(l);
  console.log(l);
};
const hash = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');

const CODE_A = '7F3A-91C2-0B5E-44D8';
const CODE_B = '2C4E-6A8B-0D1F-3E5C';

const db = join(work, 'shop.db');
execFileSync('npx', ['tsx', 'scripts/fake-shop.ts', db, join(work, 'ids.json'), 'normal'], { stdio: 'inherit' });

async function launch(userData, code) {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    env: { ...process.env, SHOP_BILLING_DB: db, ARSALSOFT_DEV_MACHINE_CODE: code, ARSALSOFT_DEV_NO_REVOCATION: '1', ARSALSOFT_DEV_UNLOCK: '' },
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.lock-screen, .sidebar');
  return { app, page };
}
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`) });
const paste = async (page, key) => {
  await page.fill('.lock-card textarea', key);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
};

// 1. First run on computer A: locked; data untouched
const udA = join(work, 'userdata-A');
const before = hash(db);
{
  const { app, page } = await launch(udA, CODE_A);
  note(`First run: lock screen shown: ${await page.isVisible('.lock-screen')}`);
  note(`Machine code on screen: ${await page.textContent('.code-row code')}`);
  await shot(page, '01-locked-first-run');
  const blocked = await page.evaluate(() => window.shop.call('dashboard', []));
  note(`Data request while locked: ${JSON.stringify(blocked)}`);
  const print = await page.evaluate(() => window.shop.receipt.pdf({ kind: 'sale', id: 'x' }, { filePath: '/tmp/never.pdf' }));
  note(`Receipt request while locked: ${JSON.stringify(print)}`);
  note(`Database unchanged and not opened while locked: ${hash(db) === before && !existsSync(db + '-wal')}`);

  await paste(page, 'not-a-key');
  note(`Bad key message: ${await page.textContent('.lock-error')}`);
  await shot(page, '02-locked-bad-key');
  await paste(page, makeLicense({ privatePem, shopId: 'sample', shopName: 'Sample Traders', machine: CODE_B }));
  note(`Key for another computer: ${await page.textContent('.lock-error')}`);
  await paste(page, makeLicense({ privatePem, shopId: 'sample', shopName: 'Sample Traders', machine: CODE_A, expires: '2026-01-01' }));
  note(`Expired key: ${await page.textContent('.lock-error')}`);

  await paste(page, makeLicense({ privatePem, shopId: 'sample', shopName: 'Sample Traders', machine: CODE_A }));
  await page.waitForSelector('.sidebar', { timeout: 10000 });
  note(`Valid key: app opened: ${await page.isVisible('.home-screen')}`);
  await page.waitForTimeout(500);
  await shot(page, '03-activated-home');
  await app.close();
}

// 2. Restart: still activated
{
  const { app, page } = await launch(udA, CODE_A);
  note(`Restart on the same computer: opens without asking: ${await page.isVisible('.sidebar')}`);
  await app.close();
}

// 3. App data folder copied to computer B: locked; the database there is not touched
const udB = join(work, 'userdata-B');
cpSync(udA, udB, { recursive: true });
const dbHashB = hash(db);
{
  const { app, page } = await launch(udB, CODE_B);
  note(`Copied folder on another computer: locked: ${await page.isVisible('.lock-screen')}, title: ${await page.textContent('.lock-card h1')}`);
  await shot(page, '04-copied-to-another-computer');
  await app.close();
  note(`Database unchanged after the locked start: ${hash(db) === dbHashB}`);
}

// 4. A key that ends in 10 days: warning banner
const udC = join(work, 'userdata-C');
{
  const { app, page } = await launch(udC, CODE_A);
  const tenDays = new Date(Date.now() + 10 * 864e5);
  const ymd = `${tenDays.getFullYear()}-${String(tenDays.getMonth() + 1).padStart(2, '0')}-${String(tenDays.getDate()).padStart(2, '0')}`;
  await paste(page, makeLicense({ privatePem, shopId: 'sample', shopName: 'Sample Traders', machine: CODE_A, expires: ymd }));
  await page.waitForSelector('.sidebar');
  await page.waitForTimeout(500);
  note(`Expiring key banner: ${await page.textContent('.license-banner')}`);
  await shot(page, '05-expires-in-10-days');
  await app.close();
}

writeFileSync(join(out, 'lock-check-log.txt'), log.join('\n') + '\n');
rmSync(work, { recursive: true, force: true });
