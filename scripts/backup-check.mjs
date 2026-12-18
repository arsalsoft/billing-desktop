// Screenshots of Settings > Backup against the FAKE Google server (never real Google).
// Usage: node scripts/backup-check.mjs <screenshot folder> [copy of an imported database for the first-upload shot]
// Run `npx electron-vite build` first.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { _electron as electron } from 'playwright-core';

const [outArg, realDb] = process.argv.slice(2);
if (!outArg) {
  console.error('Usage: node scripts/backup-check.mjs <screenshot folder> [database copy]');
  process.exit(2);
}
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'backup-check-'));
const log = [];
const note = (l) => {
  log.push(l);
  console.log(l);
};

function startFake(delayMs) {
  const p = spawn('npx', ['tsx', 'scripts/fake-google-server.ts', String(delayMs)], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: p.stdout });
  const next = () => new Promise((r) => lines.once('line', (l) => r(JSON.parse(l))));
  return {
    ready: next(),
    tree: async () => {
      const w = next();
      p.stdin.write('tree\n');
      return w;
    },
    stop: () => {
      p.stdin.write('stop\n');
    },
  };
}

async function launch(db, userData, extraEnv) {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`],
    env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', ARSALSOFT_DEV_NO_REVOCATION: '1', SHOP_BILLING_DB: db, ARSALSOFT_GOOGLE_CLIENT: '', ...extraEnv },
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.sidebar');
  await page.keyboard.press('Alt+t');
  await page.waitForTimeout(300);
  await page.keyboard.press('Alt+5');
  await page.waitForTimeout(800);
  return { app, page };
}

// A made-up shop (no real data)
const fakeDb = join(work, 'shop.db');
execFileSync('npx', ['tsx', 'scripts/fake-shop.ts', fakeDb, join(work, 'ids.json'), 'normal'], { stdio: 'inherit' });
// A made-up Google client file (the real one never goes in the repo or the reports)
const clientFile = join(work, 'google-client.json');
writeFileSync(clientFile, JSON.stringify({ installed: { client_id: 'made-up-client.apps.example', client_secret: 'made-up-secret', redirect_uris: ['http://localhost'] } }));

// 1. Not set up: no client file
{
  const { app, page } = await launch(fakeDb, join(work, 'ud1'), {});
  note(`Not set up: ${await page.textContent('.backup-state')}`);
  note(`Sidebar light: ${await page.textContent('.backup-dot')}`);
  await page.screenshot({ path: join(out, '01-backup-not-set-up.png') });
  note(`The rest of the app works: ${await page.evaluate(async () => (await window.shop.call('dashboard', [])).ok)}`);
  await app.close();
}

// 2. Set up, not connected -> Connect (fake sign-in) -> connected
{
  const fake = startFake(0);
  const { base } = await fake.ready;
  const { app, page } = await launch(fakeDb, join(work, 'ud2'), { ARSALSOFT_GOOGLE_CLIENT: clientFile, ARSALSOFT_DEV_GOOGLE_BASE: base });
  note(`Before connecting: ${await page.textContent('.backup-state')}`);
  await page.screenshot({ path: join(out, '02-backup-not-connected.png') });
  await page.click('text=Connect Google Drive');
  await page.waitForSelector('text=Send now', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.backup-dot')?.textContent?.includes('Backed up'), null, { timeout: 30000 });
  await page.waitForTimeout(500);
  note(`Connected: ${await page.textContent('.backup-state')} / ${await page.textContent('.backup-facts')}`);
  await page.screenshot({ path: join(out, '03-backup-connected.png') });
  const t = await fake.tree();
  note(`Drive (fake) after the first upload: ${t.changeRows} rows in the sync log; devices: ${t.devices.join(', ')}`);
  for (const l of t.tree) note(`  ${l}`);
  await app.close();
  fake.stop();
}

// 3. First upload of a big history: progress bar (needs a database copy; counts only on screen)
if (realDb) {
  const fake = startFake(150);
  const { base } = await fake.ready;
  const copy = join(work, 'real-copy.db');
  copyFileSync(resolve(realDb), copy);
  const { app, page } = await launch(copy, join(work, 'ud3'), { ARSALSOFT_GOOGLE_CLIENT: clientFile, ARSALSOFT_DEV_GOOGLE_BASE: base });
  await page.click('text=Connect Google Drive');
  await page.waitForSelector('.progress-block', { timeout: 20000 });
  await page.waitForFunction(() => {
    const t = document.querySelector('.progress-label')?.textContent ?? '';
    const m = /\((\d+)%\)/.exec(t);
    return m && Number(m[1]) >= 20;
  }, null, { timeout: 120000 });
  note(`First upload: ${await page.textContent('.progress-label')}`);
  await page.screenshot({ path: join(out, '04-first-upload-progress.png') });
  // the app stays usable meanwhile
  await page.keyboard.press('Alt+h');
  await page.waitForSelector('.home-screen');
  note(`Home screen opens during the upload: true; sidebar light: ${await page.textContent('.backup-dot')}`);
  await page.screenshot({ path: join(out, '05-app-usable-during-upload.png') });
  await app.close();
  fake.stop();
}

writeFileSync(join(out, 'backup-check-log.txt'), log.join('\n') + '\n');
rmSync(work, { recursive: true, force: true });
