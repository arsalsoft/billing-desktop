// Builds a database with a MADE-UP shop for sample receipts and screenshots.
// Usage: npx tsx scripts/fake-shop.ts <new database file> <ids.json> [logo: normal|large|none]
// Nothing here is real shop data.
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { createApi } from '../src/db/api';
import { DataService } from '../src/db/data-service';
import { openDatabase } from '../src/db/open';
import { DEFAULT_RECEIPT_SETTINGS } from '../src/shared/receipt/types';

const [dbPath, idsPath, logoKind = 'normal'] = process.argv.slice(2);
if (!dbPath || !idsPath) {
  console.error('Usage: npx tsx scripts/fake-shop.ts <new database file> <ids.json> [normal|large|none]');
  process.exit(2);
}
if (existsSync(dbPath)) throw new Error(`refusing to overwrite ${dbPath}`);

// ---------------------------------------------------------- tiny PNG maker
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
/** A made-up logo: green rounded block with a white leaf-like stripe. */
function makeLogo(w: number, h: number): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 4);
    for (let x = 0; x < w; x++) {
      const inBlock = x > w * 0.05 && x < w * 0.35 && y > h * 0.1 && y < h * 0.9;
      const stripe = inBlock && Math.abs((x - w * 0.2) - (y - h * 0.5) * 0.5) < w * 0.02;
      const bar = x > w * 0.42 && x < w * 0.95 && ((y > h * 0.3 && y < h * 0.42) || (y > h * 0.58 && y < h * 0.66));
      const [r, g, b, a] = stripe ? [255, 255, 255, 255] : inBlock ? [22, 120, 60, 255] : bar ? [30, 30, 30, 255] : [0, 0, 0, 0];
      row.set([r, g, b, a], 1 + x * 4);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------- made-up shop
const db = openDatabase(dbPath);
const ds = new DataService(db);
const api = createApi(db, ds, () => '2026-12-18');

const logo = logoKind === 'none' ? null : logoKind === 'large' ? makeLogo(3000, 1200) : makeLogo(300, 120);
api.saveBusinessProfile({
  name: 'Sample Traders',
  phone: '0300-0000000',
  address: 'Shop 12, Grain Market, Sample Town',
  logoDataUrl: logo ? `data:image/png;base64,${logo.toString('base64')}` : null,
});
// Never print by itself while making samples.
api.saveReceiptSettings({ ...DEFAULT_RECEIPT_SETTINGS, printAfterSave: false });

const cash = ds.insert('payment_types', { kind: 'cash', name: 'Cash' }).id;
ds.insert('payment_types', { kind: 'cheque', name: 'Cheque' });
const pcs = ds.insert('units', { name: 'Pieces', short_name: 'Pcs' }).id;
const kg = ds.insert('units', { name: 'Kilograms', short_name: 'Kg' }).id;
const bag = ds.insert('units', { name: 'Bag', short_name: 'Bag' }).id;

const item = (name: string, unitId: string, price: number, stock = 100_000) =>
  api.saveItem({
    id: randomUUID(), name, code: null, categoryId: null, unitId, salePricePaise: price, purchasePricePaise: Math.round(price * 0.8),
    openingStockMilli: stock, openingStockDate: '2026-12-01', minStockMilli: 0,
  }).id;
const rice = item('Sample Rice 5 kg', bag, 150000);
const urduRice = item('چاول باسمتی', kg, 33333);
const longName = item('Super Premium Extra Long Grain Sample Basmati Rice Sella Golden 25 kg Bag Special Edition', bag, 925000);
const many = Array.from({ length: 50 }, (_, i) => item(`Sample item ${String(i + 1).padStart(2, '0')}`, pcs, 1000 + i * 137));

const party = (name: string, phone: string | null, opening = 0) =>
  api.saveParty({
    id: randomUUID(), name, phone, address: null, partyType: 'customer', paymentTermId: null,
    openingBalancePaise: opening, openingBalanceDate: '2026-12-01', rates: [],
  }).id;
const counter = party('Cash Sale', null);
const customer = party('Test Customer One', '0311-1111111', 150000);
const urduParty = party('نمونہ گاہک', '0322-2222222', 0);

let minute = 9 * 60;
const sale = (partyId: string | null, lines: { itemId: string; q: number; p: number; unit: string }[], extra: Record<string, unknown> = {}) =>
  api.saveSale({
    id: randomUUID(), partyId, walkInName: null, txnDate: '2026-12-18', txnTimeSeconds: (minute += 7) * 60, dueDate: '2026-12-18',
    description: null, lines: lines.map((l) => ({ itemId: l.itemId, quantityMilli: l.q, unitId: l.unit, pricePaise: l.p })),
    discountMode: 'amount', discountPctMilli: 0, discountPaise: 0, roundOff: true, receivedPaise: 0, paymentTypeId: cash, ...extra,
  }).id;

const ids = {
  oneLine: sale(customer, [{ itemId: rice, q: 1000, p: 150000, unit: bag }], { receivedPaise: 50000 }),
  fiftyLines: sale(customer, many.map((id, i) => ({ itemId: id, q: 1000 + (i % 3) * 500, p: 1000 + i * 137, unit: pcs }))),
  discount: sale(
    customer,
    [
      { itemId: longName, q: 1000, p: 925000, unit: bag },
      { itemId: urduRice, q: 2500, p: 33333, unit: kg },
      { itemId: rice, q: 2000, p: 150000, unit: bag },
    ],
    { discountMode: 'percent', discountPctMilli: 6666, receivedPaise: 500000, description: 'Deliver to the back gate on Monday' },
  ),
  counter: sale(counter, [{ itemId: rice, q: 1000, p: 150000, unit: bag }], { walkInName: 'Passing Buyer', receivedPaise: 150000 }),
  urdu: sale(urduParty, [{ itemId: urduRice, q: 5000, p: 33333, unit: kg }], { receivedPaise: 100000 }),
  cancelled: sale(customer, [{ itemId: rice, q: 3000, p: 150000, unit: bag }]),
  paymentIn: '',
  paymentOut: '',
  customer,
};
api.deleteSale(ids.cancelled);
const unpaid = api.unpaidBills(customer, 'in');
ids.paymentIn = api.savePayment({
  id: randomUUID(), kind: 'in', partyId: customer, amountPaise: 200000, paymentTypeId: cash, txnDate: '2026-12-18',
  txnTimeSeconds: (minute += 7) * 60, description: 'Part payment', links: [{ billId: unpaid[0].id, amountPaise: Math.min(200000, unpaid[0].duePaise) }],
}).id;
ids.paymentOut = api.savePayment({
  id: randomUUID(), kind: 'out', partyId: urduParty, amountPaise: 25000, paymentTypeId: cash, txnDate: '2026-12-18',
  txnTimeSeconds: (minute += 7) * 60, description: null, links: [],
}).id;

writeFileSync(idsPath, JSON.stringify(ids, null, 2));
db.close();
console.log(`Made-up shop written to ${dbPath} (logo: ${logoKind})`);
