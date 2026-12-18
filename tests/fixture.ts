// A small made-up shop for flow and query tests. No real data.
import { randomUUID } from 'node:crypto';
import { createApi } from '../src/db/api';
import { DataService } from '../src/db/data-service';
import { openDatabase, type Db } from '../src/db/open';
import type { PartyInput, PaymentInput, SaleInput } from '../src/shared/api-types';

export const TODAY = '2026-06-15';

export interface Shop {
  db: Db;
  ds: DataService;
  api: ReturnType<typeof createApi>;
  ids: {
    cash: string;
    bank: string;
    pcs: string;
    net15: string;
    apple: string; // sale 100.00, purchase 80.00, opening stock 10
    pear: string; // sale 33.33, purchase 25.00, opening stock 5, min stock 8
    customer: string; // term 15 days, special rate for pear 30.00
    other: string;
  };
  outboxCount: () => number;
  sale: (over?: Partial<SaleInput>) => SaleInput;
  payment: (over?: Partial<PaymentInput>) => PaymentInput;
  party: (over?: Partial<PartyInput>) => PartyInput;
}

export function makeShop(): Shop {
  const db = openDatabase(':memory:');
  const ds = new DataService(db);
  const api = createApi(db, ds, () => TODAY);
  ds.insert('business_profile', { name: 'Made Up Store', invoice_prefix: null });
  const cash = ds.insert('payment_types', { kind: 'cash', name: 'Cash', legacy_id: 1 }).id;
  const bank = ds.insert('payment_types', { kind: 'bank', name: 'Bank', legacy_id: 2 }).id;
  const pcs = ds.insert('units', { name: 'Pieces', short_name: 'Pcs' }).id;
  const net15 = ds.insert('payment_terms', { name: 'Net 15', days: 15 }).id;
  const cat = ds.insert('item_categories', { name: 'Fruit' }).id;

  const apple = api.saveItem({
    id: randomUUID(), name: 'Apple', code: 'AP', categoryId: cat, unitId: pcs, salePricePaise: 10000,
    purchasePricePaise: 8000, openingStockMilli: 10_000, openingStockDate: '2026-06-01', minStockMilli: 0,
  }).id;
  const pear = api.saveItem({
    id: randomUUID(), name: 'Pear', code: 'PE', categoryId: cat, unitId: pcs, salePricePaise: 3333,
    purchasePricePaise: 2500, openingStockMilli: 5_000, openingStockDate: '2026-06-01', minStockMilli: 8_000,
  }).id;

  const partyInput = (over: Partial<PartyInput> = {}): PartyInput => ({
    id: randomUUID(), name: 'Test Customer', phone: '0000-1111111', address: null, partyType: 'customer',
    paymentTermId: null, openingBalancePaise: 0, openingBalanceDate: '2026-06-01', rates: [], ...over,
  });
  const customer = api.saveParty(partyInput({ paymentTermId: net15, rates: [{ itemId: pear, salePricePaise: 3000 }] })).id;
  const other = api.saveParty(partyInput({ name: 'Second Party', phone: null })).id;

  const sale = (over: Partial<SaleInput> = {}): SaleInput => ({
    id: randomUUID(), partyId: customer, walkInName: null, txnDate: TODAY, txnTimeSeconds: 36000, dueDate: TODAY,
    description: null, lines: [{ itemId: apple, quantityMilli: 1000, unitId: pcs, pricePaise: 10000 }],
    discountMode: 'amount', discountPctMilli: 0, discountPaise: 0, roundOff: false, receivedPaise: 0,
    paymentTypeId: cash, ...over,
  });
  const payment = (over: Partial<PaymentInput> = {}): PaymentInput => ({
    id: randomUUID(), kind: 'in', partyId: customer, amountPaise: 10000, paymentTypeId: cash, txnDate: TODAY,
    txnTimeSeconds: 40000, description: null, links: [], ...over,
  });

  return {
    db, ds, api,
    ids: { cash, bank, pcs, net15, apple, pear, customer, other },
    outboxCount: () => (db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number }).n,
    sale, payment, party: partyInput,
  };
}

export const balance = (s: Shop, partyId: string) => s.api.party(partyId)!.balancePaise;
export const stock = (s: Shop, itemId: string) => s.api.item(itemId)!.stockMilli;
