// Makes sample receipt PDFs for every paper size from a MADE-UP shop (scripts/fake-shop.ts).
// Usage: node scripts/sample-receipts.mjs <output folder>
// Run `npx electron-vite build` first. Never prints on a real printer.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';

const outDir = resolve(process.argv[2] ?? '');
if (!process.argv[2]) {
  console.error('Usage: node scripts/sample-receipts.mjs <output folder>');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'sample-receipts-'));
const log = [];
const note = (l) => {
  log.push(l);
  console.log(l);
};

async function withShop(logoKind, fn) {
  const db = join(work, `shop-${logoKind}.db`);
  const idsFile = join(work, `ids-${logoKind}.json`);
  execFileSync('npx', ['tsx', 'scripts/fake-shop.ts', db, idsFile, logoKind], { stdio: 'inherit' });
  const ids = JSON.parse(readFileSync(idsFile, 'utf8'));
  const app = await electron.launch({ args: ['.'], env: { ...process.env, ARSALSOFT_DEV_UNLOCK: '1', SHOP_BILLING_DB: db } });
  const page = await app.firstWindow();
  await page.waitForSelector('.sidebar');
  const r = (action, req, opts) => page.evaluate(([a, q, o]) => window.shop.receipt[a](q, o), [action, req, opts]);
  try {
    await fn({ ids, page, r, app });
  } finally {
    await app.close();
  }
}

const PAPERS = ['thermal80', 'thermal58', 'a4', 'a5'];

await withShop('normal', async ({ ids, page, r }) => {
  const docs = [
    ['sale-1-line', { kind: 'sale', id: ids.oneLine }],
    ['sale-50-lines', { kind: 'sale', id: ids.fiftyLines }],
    ['sale-discount-6.666-long-and-urdu-names', { kind: 'sale', id: ids.discount }],
    ['sale-counter-walk-in-name', { kind: 'sale', id: ids.counter }],
    ['sale-urdu-party', { kind: 'sale', id: ids.urdu }],
    ['sale-cancelled', { kind: 'sale', id: ids.cancelled }],
    ['payment-in', { kind: 'payment', id: ids.paymentIn }],
    ['payment-out', { kind: 'payment', id: ids.paymentOut }],
  ];
  for (const paper of PAPERS) {
    mkdirSync(join(outDir, paper), { recursive: true });
    for (const [name, req] of docs) {
      const res = await r('pdf', req, { paper, filePath: join(outDir, paper, `${name}.pdf`) });
      note(`${paper}/${name}.pdf: ${res.ok ? 'ok' : res.error}`);
    }
  }
  for (const paper of ['a4', 'a5']) {
    const res = await r('pdf', { kind: 'statement', partyId: ids.customer, from: '2026-12-01', to: '2026-12-31' }, { paper, filePath: join(outDir, paper, 'party-statement.pdf') });
    note(`${paper}/party-statement.pdf: ${res.ok ? 'ok' : res.error}`);
  }

  // Printer messages (no real printing): list printers, then a printer that does not exist.
  const printers = await page.evaluate(() => window.shop.receipt.printers());
  note(`Printers on this computer: ${printers.length ? printers.map((p) => p.displayName).join(', ') : 'none'}`);
  await page.evaluate(async () => {
    const r = await window.shop.call('receiptSettings', []);
    await window.shop.call('saveReceiptSettings', [{ ...r.value, thermalPrinter: 'No Such Printer 80mm', pagePrinter: 'No Such Printer A4' }]);
  });
  const missing = await r('print', { kind: 'sale', id: ids.oneLine }, {});
  note(`Print to a printer that does not exist: ${missing.ok ? 'printed?!' : missing.error}`);

  // Settings > Receipt preview screenshots
  await page.keyboard.press('Alt+t');
  await page.waitForTimeout(300);
  await page.keyboard.press('Alt+3');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(outDir, 'settings-receipt-preview-thermal80.png') });
  await page.selectOption('.receipt-form select >> nth=0', 'a4');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(outDir, 'settings-receipt-preview-a4.png') });
});

for (const logoKind of ['large', 'none']) {
  await withShop(logoKind, async ({ ids, r }) => {
    for (const paper of ['thermal80', 'a4']) {
      const file = join(outDir, paper, `sale-logo-${logoKind}.pdf`);
      const res = await r('pdf', { kind: 'sale', id: ids.discount }, { paper, filePath: file });
      note(`${paper}/sale-logo-${logoKind}.pdf: ${res.ok ? 'ok' : res.error}`);
    }
  });
}

writeFileSync(join(outDir, 'samples-log.txt'), log.join('\n') + '\n');
rmSync(work, { recursive: true, force: true });
