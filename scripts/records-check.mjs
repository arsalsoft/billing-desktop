// Sample downloads and screenshots for Records, purchases, expenses and reports, with a
// MADE-UP shop (scripts/fake-shop.ts) and the fake Google server. Usage:
//   node scripts/records-check.mjs <samples folder> <screenshots folder>
// Run `npx electron-vite build` first.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { _electron as electron } from 'playwright-core';

const [samplesArg, shotsArg] = process.argv.slice(2);
if (!samplesArg || !shotsArg) {
  console.error('Usage: node scripts/records-check.mjs <samples folder> <screenshots folder>');
  process.exit(2);
}
const samples = resolve(samplesArg);
const shots = resolve(shotsArg);
mkdirSync(samples, { recursive: true });
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'records-check-'));
const log = [];
const note = (l) => {
  log.push(l);
  console.log(l);
};

const fakeGoogle = () => {
  const p = spawn('npx', ['tsx', 'scripts/fake-google-server.ts', '0'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: p.stdout });
  return { ready: new Promise((r) => lines.once('line', (l) => r(JSON.parse(l)))), stop: () => p.stdin.write('stop\n') };
};

async function launch(db, ud, env = {}) {
  mkdirSync(ud, { recursive: true });
  writeFileSync(join(ud, 'downloads.json'), JSON.stringify({ folder: samples }));
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${ud}`],
    env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', ARSALSOFT_DEV_NO_REVOCATION: '1', SHOP_BILLING_DB: db, ARSALSOFT_GOOGLE_CLIENT: '', ...env },
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.sidebar');
  return { app, page };
}
const key = async (page, k, wait = 400) => {
  await page.keyboard.press(k);
  await page.waitForTimeout(wait);
};
const shot = (page, name) => page.screenshot({ path: join(shots, `${name}.png`) });
const download = (page, request, format) => page.evaluate(([r, f]) => window.shop.download.run(r, f), [request, format]);

// ------------------------------------------------- made-up shop: samples and screens
const db = join(work, 'shop.db');
execFileSync('npx', ['tsx', 'scripts/fake-shop.ts', db, join(work, 'ids.json'), 'normal'], { stdio: 'inherit' });
const clientFile = join(work, 'google-client.json');
writeFileSync(clientFile, JSON.stringify({ installed: { client_id: 'made-up-client.apps.example', client_secret: 'made-up-secret' } }));
const g = fakeGoogle();
const { base } = await g.ready;
{
  const { app, page } = await launch(db, join(work, 'ud1'), { ARSALSOFT_GOOGLE_CLIENT: clientFile, ARSALSOFT_DEV_GOOGLE_BASE: base });

  for (const [request, formats] of [
    [{ kind: 'records', filter: { from: '2026-12-01', to: '2026-12-31' }, filterText: [] }, ['xlsx', 'pdf', 'csv']],
    [{ kind: 'salesByDay', from: '2026-12-01', to: '2026-12-31', type: 'sale' }, ['xlsx', 'pdf']],
    [{ kind: 'partyBalances' }, ['xlsx', 'pdf']],
  ]) {
    for (const f of formats) {
      const r = await download(page, request, f);
      note(`Sample ${request.kind} ${f}: ${r.ok ? `${r.path.split('/').pop()} (${r.rows} rows)` : r.error}`);
    }
  }
  const empty = await download(page, { kind: 'records', filter: { from: '2030-01-01', to: '2030-01-31' } }, 'xlsx');
  note(`Empty range download: ${empty.ok ? `${empty.path.split('/').pop()} (${empty.rows} rows, headers only)` : empty.error}`);

  // Records with this month's entries (the made-up data is in December 2026)
  await key(page, 'Alt+e', 600);
  await key(page, 'Alt+d', 300);
  await shot(page, '01-date-range-presets');
  await page.click('.date-range-panel li >> text=This month');
  await page.waitForTimeout(600);
  await shot(page, '02-records-this-month');
  await page.click('.chip >> text=Purchases');
  await page.click('.chip >> text=Expenses');
  await page.waitForTimeout(500);
  await shot(page, '03-records-purchases-and-expenses');
  await page.click('.chip >> text=Purchases');
  await page.click('.chip >> text=Expenses');
  await key(page, 'Control+Shift+d', 400);
  await shot(page, '04-download-dialog');
  await key(page, 'Escape', 300);

  // custom range with from after to is refused
  await key(page, 'Alt+d', 300);
  await page.click('.date-range-panel li >> text=Custom');
  await page.waitForTimeout(200);
  await page.fill('.date-range-custom input >> nth=0', '18/12/2026');
  await page.fill('.date-range-custom input >> nth=1', '01/12/2026');
  await page.click('.date-range-custom >> text=Apply');
  await page.waitForTimeout(200);
  note(`Custom range from after to: ${await page.textContent('.date-range-custom .warn-text')}`);
  await shot(page, '05-custom-range-refused');
  await key(page, 'Escape', 300);

  // Purchase, expense
  await key(page, 'Alt+u', 600);
  await page.keyboard.type('Sample Wholesale', { delay: 10 });
  await page.waitForTimeout(300);
  await key(page, 'Enter', 400);
  await page.keyboard.type('Sample Rice', { delay: 10 });
  await page.waitForTimeout(300);
  await key(page, 'Enter', 200);
  await page.keyboard.type('10', { delay: 10 });
  await key(page, 'Enter', 300);
  await shot(page, '06-purchase-bill');
  await key(page, 'Escape', 300);
  if (await page.isVisible('.modal')) await key(page, 'Enter', 400); // leave without saving
  await key(page, 'Alt+x', 600);
  await key(page, 'Control+n', 500);
  await shot(page, '07-expense');
  await key(page, 'Escape', 300);

  // Reports
  await key(page, 'Alt+r', 500);
  await key(page, 'Alt+2', 300);
  await key(page, 'Alt+d', 200);
  await page.click('.date-range-panel li >> text=This month');
  await page.waitForTimeout(500);
  await shot(page, '08-report-purchases-by-day');
  await key(page, 'Alt+3', 300);
  await key(page, 'Alt+d', 200);
  await page.click('.date-range-panel li >> text=This month');
  await page.waitForTimeout(500);
  await shot(page, '09-report-expenses-by-category');

  // Backup: device name and Download from Drive (fake Google)
  await key(page, 'Alt+t', 300);
  await key(page, 'Alt+5', 600);
  await page.click('text=Connect Google Drive');
  await page.waitForSelector('text=Send now', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.backup-dot')?.textContent?.includes('Backed up'), null, { timeout: 30000 });
  await page.click('text=Edit');
  await page.fill('input[aria-label="Name of this computer"]', 'Counter laptop');
  await page.click('text=Save >> nth=0');
  await page.waitForTimeout(500);
  await page.click('text=Download Excel from Drive');
  await page.waitForTimeout(1500);
  note(`Backup screen: ${(await page.textContent('.form-grid')).replace(/\s+/g, ' ').slice(0, 300)}`);
  await shot(page, '10-backup-device-name-and-drive-download');
  await app.close();
}
g.stop();

// ------------------------------------------- 10,000 rows: Excel and PDF, window stays usable
{
  const big = join(work, 'big.db');
  execFileSync('npx', ['tsx', 'scripts/fake-shop.ts', big, join(work, 'ids-big.json'), 'none', 'big'], { stdio: 'inherit' });
  const { app, page } = await launch(big, join(work, 'ud2'));
  const before = readdirSync(samples).length;
  for (const f of ['xlsx', 'pdf']) {
    const t0 = Date.now();
    const running = download(page, { kind: 'records', filter: {} }, f);
    // While the file is made: the window answers
    const pings = [];
    let done = false;
    running.then(() => (done = true));
    while (!done) {
      const p0 = Date.now();
      await page.evaluate(() => document.querySelectorAll('.sidebar li').length);
      pings.push(Date.now() - p0);
      await new Promise((r) => setTimeout(r, 100));
    }
    const r = await running;
    note(`10,000+ rows ${f}: ${r.ok ? `${r.rows} rows in ${Date.now() - t0} ms` : r.error}; window answered ${pings.length} times, slowest ${Math.max(...pings)} ms`);
  }
  // the big files are not samples: remove only the files this run made
  const made = readdirSync(samples).slice(before);
  note(`Big test files made (not kept as samples): ${made.length}`);
  await app.close();
  for (const f of readdirSync(samples)) if (/^Records all dates/.test(f)) rmSync(join(samples, f));
}

writeFileSync(join(samples, 'records-check-log.txt'), log.join('\n') + '\n');
rmSync(work, { recursive: true, force: true });
