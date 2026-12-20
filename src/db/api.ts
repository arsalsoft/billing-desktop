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
import { saveAppSettings, saveBusinessProfile, saveReceiptSettings } from './flows/settings';
import { buildReceipt, getReceiptSettings } from './queries/receipt';
import type { ReceiptRequest, ReceiptSettings } from '../shared/receipt/types';
import { linkOldPayments, restoreOldBillValues } from './flows/old-payments';
import { getSetting, SETTING_KEYS } from './queries/settings';
import type { Db } from './open';
import { getBill, getPayment, listBills, unpaidBills } from './queries/bills';
import { getItem, itemHistory, listItems, searchItems } from './queries/items';
import { priceHistory } from './price-history';
import { getLookups } from './queries/lookups';
import { getParty, getPartyOption, listParties, partyRates, partyStatement, searchParties } from './queries/parties';
import { dashboard, dateRange, dayBook, partyBalances, salesByDay, stockSummary } from './queries/reports';
import { getAppSettings, getBusinessProfile } from './queries/settings';
import { addExpenseCategory, deleteExpense, restoreExpense, saveExpense, type ExpenseInput } from './flows/expenses';
import { expenseCategories, expensesByCategory, getExpense } from './queries/expenses';
import { listRecords, type RecordFilter } from './queries/records';
import { homeSummary } from './queries/home';
import { DEFAULT_REMINDER, reminderMessage } from '../shared/reminder';
import { setSetting } from './flows/settings';
import { partiesOwed } from './reports/business';
import { buildReport } from './exports';
import { closeDay, daySummary } from './flows/day-closing';
import { listUsers, saveUser, type UserInput } from './flows/users';
import { listAudit } from './queries/audit';
import { chequeRows, moneyByType } from './reports/business';
import { deleteMoneyMove, saveBankAccount, saveMoneyMove, setChequeStatus, type BankAccountInput, type ChequeStatusInput, type MoneyMoveInput } from './flows/money';
import type { ReportId, ReportParams } from '../shared/report-catalog';
import { listCategories, listUnits, saveCategory, saveUnit } from './flows/catalog';

export function createApi(db: Db, ds: DataService = new DataService(db), today: () => string = () => isoDate()) {
  return {
    // lookups and settings
    lookups: () => getLookups(db),
    // users (optional PIN log-in)
    listUsers: () => listUsers(db),
    saveUser: (u: UserInput) => saveUser(db, ds, u),
    auditLog: (f: { from?: string | null; to?: string | null; limit?: number }) => listAudit(db, f),
    appSettings: () => getAppSettings(db),
    saveAppSettings: (s: AppSettings) => saveAppSettings(db, ds, s),
    businessProfile: () => getBusinessProfile(db),
    saveBusinessProfile: (p: BusinessProfileInput) => saveBusinessProfile(db, ds, p),
    // cash and bank
    accounts: () => moneyByType(db),
    saveBankAccount: (a: BankAccountInput) => saveBankAccount(db, ds, a),
    bankAccount: (id: string) =>
      (db
        .prepare(
          `SELECT id, version, name, bank_name AS bankName, account_number AS last4, opening_balance_paise AS openingPaise, opening_date AS openingDate
           FROM payment_types WHERE id = ? AND kind = 'bank'`,
        )
        .get(id) as { id: string; version: number; name: string; bankName: string | null; last4: string | null; openingPaise: number; openingDate: string | null } | undefined) ?? null,
    saveMoneyMove: (m: MoneyMoveInput) => saveMoneyMove(db, ds, m),
    deleteMoneyMove: (id: string) => deleteMoneyMove(db, ds, id),
    cheques: (status?: 'all' | 'open' | 'deposited' | 'cleared') => chequeRows(db, { status }),
    setChequeStatus: (c: ChequeStatusInput) => setChequeStatus(db, ds, c),
    linkOldPayments: () => linkOldPayments(db, ds),
    restoreOldBillValues: () => restoreOldBillValues(db, ds),
    oldBillsRestoredAt: () => getSetting(db, SETTING_KEYS.oldBillsRestoredAt),
    receiptSettings: () => getReceiptSettings(db),
    reminderTemplate: () => getSetting(db, SETTING_KEYS.reminderMessage) ?? DEFAULT_REMINDER,
    saveReminderTemplate: (text: string) => ds.transaction(() => setSetting(db, ds, SETTING_KEYS.reminderMessage, text.slice(0, 1000))),
    /** The reminder message for each party (amount owed, overdue part), in the shop's words. */
    reminderMessages: (partyIds: string[]) => reminderMessages(db, partyIds, today()),
    saveReceiptSettings: (r: ReceiptSettings) => saveReceiptSettings(db, ds, r),
    receiptDoc: (req: ReceiptRequest) => buildReceipt(db, req) ?? null,
    oldPaymentsLinkedAt: () => getSetting(db, SETTING_KEYS.oldPaymentsLinkedAt),

    // home and reports
    dashboard: () => dashboard(db, today()),
    home: (from: string | null, to: string | null, prevFrom: string | null, prevTo: string | null) =>
      homeSummary(db, { today: today(), from, to, prevFrom, prevTo }),
    dateRange: () => dateRange(db),
    salesByDay: (from: string, to: string, type: 'sale' | 'purchase' = 'sale') => salesByDay(db, from, to, type),
    expensesByCategory: (from: string | null, to: string | null) => expensesByCategory(db, from, to),
    records: (f: RecordFilter) => listRecords(db, f),
    partyBalances: () => partyBalances(db),
    stockSummary: () => stockSummary(db),
    dayBook: (date: string) => dayBook(db, date),
    daySummary: (date?: string, openingPaise?: number) => daySummary(db, date ?? today(), openingPaise),
    closeDay: (c: { date?: string; countedPaise: number; openingPaise?: number; note?: string | null }) => closeDay(db, ds, { ...c, date: c.date ?? today() }),
    report: (id: ReportId, params: ReportParams) => buildReport(db, id, { today: today(), ...params }),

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
    /** The item's purchase price with dates, newest first (owner only: purchase prices). */
    priceHistory: (id: string) => priceHistory(db, id),
    saveItem: (i: ItemInput) => saveItem(db, ds, i),
    deleteItem: (id: string) => deleteItem(db, ds, id),
    restoreItem: (id: string) => restoreItem(db, ds, id),
    adjustStock: (a: StockAdjustInput) => adjustStock(db, ds, a),
    categories: () => listCategories(db),
    units: () => listUnits(db),
    saveCategory: (c: { id?: string | null; name: string }) => saveCategory(db, ds, c),
    saveUnit: (u: { id?: string | null; name: string; shortName: string }) => saveUnit(db, ds, u),

    // sales
    bill: (id: string) => getBill(db, id) ?? null,
    listBills: (f: BillFilter) => listBills(db, f),
    saveSale: (s: SaleInput) => saveSale(db, ds, s),
    deleteSale: (id: string) => deleteSale(db, ds, id),
    restoreSale: (id: string) => restoreSale(db, ds, id),

    // expenses
    expense: (id: string) => getExpense(db, id) ?? null,
    expenseCategories: () => expenseCategories(db),
    addExpenseCategory: (name: string) => addExpenseCategory(db, ds, name),
    saveExpense: (e: ExpenseInput) => saveExpense(db, ds, e),
    deleteExpense: (id: string) => deleteExpense(db, ds, id),
    restoreExpense: (id: string) => restoreExpense(db, ds, id),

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

export function reminderMessages(db: Db, partyIds: string[], today: string): { partyId: string; name: string; phone: string | null; amountPaise: number; message: string }[] {
  const template = getSetting(db, SETTING_KEYS.reminderMessage) ?? DEFAULT_REMINDER;
  const shop = getBusinessProfile(db);
  const owed = new Map(partiesOwed(db, today).map((p) => [p.partyId, p]));
  return partyIds.flatMap((id) => {
    const party = getParty(db, id);
    if (!party || party.balancePaise <= 0) return [];
    const overdue = (owed.get(id)?.bills ?? []).filter((b) => b.billId && b.dueDate < today).reduce((a, b) => a + b.amount, 0);
    const message = reminderMessage(template, { party: party.name, amountPaise: party.balancePaise, overduePaise: overdue, shop: shop.name, phone: shop.phone });
    return [{ partyId: id, name: party.name, phone: party.phone, amountPaise: party.balancePaise, message }];
  });
}
