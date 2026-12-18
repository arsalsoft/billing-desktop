// Everything the screen may ask the main process for. The screen calls these by
// name over IPC; it never sees SQL. Reads come from ./queries, writes from ./flows
// (which go through the data service and the outbox).

import type {
  AppSettings,
  BillFilter,
  BusinessProfileInput,
  ItemInput,
  PartyInput,
  PaymentInput,
  SaleInput,
  StockAdjustInput,
} from '../shared/api-types';
import { isoDate } from '../shared/format';
import { DataService } from './data-service';
import { adjustStock, deleteItem, restoreItem, saveItem } from './flows/items';
import { deleteParty, restoreParty, saveParty } from './flows/parties';
import { deletePayment, restorePayment, savePayment } from './flows/payments';
import { deleteSale, restoreSale, saveSale } from './flows/sales';
import { addBankAccount, saveAppSettings, saveBusinessProfile, saveReceiptSettings } from './flows/settings';
import { buildReceipt, getReceiptSettings } from './queries/receipt';
import type { ReceiptRequest, ReceiptSettings } from '../shared/receipt/types';
import { linkOldPayments } from './flows/old-payments';
import { getSetting, SETTING_KEYS } from './queries/settings';
import type { Db } from './open';
import { getBill, getPayment, listBills, unpaidBills } from './queries/bills';
import { getItem, itemHistory, listItems, searchItems } from './queries/items';
import { getLookups } from './queries/lookups';
import { getParty, getPartyOption, listParties, partyRates, partyStatement, searchParties } from './queries/parties';
import { dashboard, dateRange, dayBook, partyBalances, salesByDay, stockSummary } from './queries/reports';
import { getAppSettings, getBusinessProfile } from './queries/settings';

export function createApi(db: Db, ds: DataService = new DataService(db), today: () => string = () => isoDate()) {
  return {
    // lookups and settings
    lookups: () => getLookups(db),
    appSettings: () => getAppSettings(db),
    saveAppSettings: (s: AppSettings) => saveAppSettings(db, ds, s),
    businessProfile: () => getBusinessProfile(db),
    saveBusinessProfile: (p: BusinessProfileInput) => saveBusinessProfile(db, ds, p),
    addBankAccount: (name: string) => addBankAccount(db, ds, name),
    linkOldPayments: () => linkOldPayments(db, ds),
    receiptSettings: () => getReceiptSettings(db),
    saveReceiptSettings: (r: ReceiptSettings) => saveReceiptSettings(db, ds, r),
    receiptDoc: (req: ReceiptRequest) => buildReceipt(db, req) ?? null,
    oldPaymentsLinkedAt: () => getSetting(db, SETTING_KEYS.oldPaymentsLinkedAt),

    // home and reports
    dashboard: () => dashboard(db, today()),
    dateRange: () => dateRange(db),
    salesByDay: (from: string, to: string) => salesByDay(db, from, to),
    partyBalances: () => partyBalances(db),
    stockSummary: () => stockSummary(db),
    dayBook: (date: string) => dayBook(db, date),

    // parties
    searchParties: (text: string) => searchParties(db, text),
    partyOption: (id: string) => getPartyOption(db, id) ?? null,
    listParties: (search?: string, sort?: 'balance' | 'name') => listParties(db, { search, sort }),
    party: (id: string) => getParty(db, id) ?? null,
    partyRates: (partyId: string) => partyRates(db, partyId),
    partyStatement: (id: string, from: string, to: string) => partyStatement(db, id, from, to) ?? null,
    saveParty: (p: PartyInput) => saveParty(db, ds, p),
    deleteParty: (id: string) => deleteParty(db, ds, id),
    restoreParty: (id: string) => restoreParty(db, ds, id),

    // items
    searchItems: (text: string) => searchItems(db, text),
    listItems: (search?: string, lowOnly?: boolean) => listItems(db, { search, lowOnly }),
    item: (id: string) => getItem(db, id) ?? null,
    itemHistory: (id: string) => itemHistory(db, id),
    saveItem: (i: ItemInput) => saveItem(db, ds, i),
    deleteItem: (id: string) => deleteItem(db, ds, id),
    restoreItem: (id: string) => restoreItem(db, ds, id),
    adjustStock: (a: StockAdjustInput) => adjustStock(db, ds, a),

    // sales
    bill: (id: string) => getBill(db, id) ?? null,
    listBills: (f: BillFilter) => listBills(db, f),
    saveSale: (s: SaleInput) => saveSale(db, ds, s),
    deleteSale: (id: string) => deleteSale(db, ds, id),
    restoreSale: (id: string) => restoreSale(db, ds, id),

    // payments
    payment: (id: string) => getPayment(db, id) ?? null,
    unpaidBills: (partyId: string, kind: 'in' | 'out', exceptPaymentId?: string) =>
      unpaidBills(db, partyId, kind, exceptPaymentId),
    savePayment: (p: PaymentInput) => savePayment(db, ds, p),
    deletePayment: (id: string) => deletePayment(db, ds, id),
    restorePayment: (id: string) => restorePayment(db, ds, id),
  };
}

export type ApiImpl = ReturnType<typeof createApi>;
export type ApiMethod = keyof ApiImpl;

/** What the screen sees: the same methods, answered asynchronously over IPC. */
export type ShopApi = {
  [K in ApiMethod]: (...args: Parameters<ApiImpl[K]>) => Promise<ReturnType<ApiImpl[K]>>;
};
