// Every report the Reports screen lists, grouped the way the shop knows them.
// Each one is a table (src/db/reports + src/db/exports.ts): the same table is shown,
// downloaded (Excel / PDF) and printed.

export type ReportId =
  | 'sale'
  | 'purchase'
  | 'dayBook'
  | 'allTransactions'
  | 'billProfit'
  | 'discount'
  | 'statement'
  | 'partyProfit'
  | 'allParties'
  | 'partyItems'
  | 'byParty'
  | 'stock'
  | 'itemProfit'
  | 'itemProfitDetails'
  | 'lowStock'
  | 'itemDetails'
  | 'byCategory'
  | 'itemDiscount'
  | 'profitLoss'
  | 'cashFlow'
  | 'balanceSheet'
  | 'bankStatement'
  | 'cheques'
  | 'ageing'
  | 'dueList'
  | 'daySummary'
  | 'bestSellers'
  | 'slowMovers'
  | 'reorder'
  | 'expenseCategory'
  | 'expenseList';

export type ReportGroup = 'Transactions' | 'Party' | 'Item / Stock' | 'Business status' | 'Expenses' | 'Smart lists';
export const REPORT_GROUPS: ReportGroup[] = ['Smart lists', 'Transactions', 'Party', 'Item / Stock', 'Business status', 'Expenses'];

/** What a report asks for above its table. */
export type ReportInput = 'range' | 'asOf' | 'date' | 'party' | 'item' | 'balanceFilter' | 'account' | 'chequeFilter' | 'dueFilter' | 'bestSort' | 'days' | 'itemSearch' | 'profitSort';

export interface ReportDef {
  id: ReportId;
  group: ReportGroup;
  title: string;
  /** Words that also find it in the search box. */
  keywords: string;
  inputs: ReportInput[];
  /** Opens another screen instead of a table. */
  opens?: 'records';
}

export const REPORTS: ReportDef[] = [
  { id: 'bestSellers', group: 'Smart lists', title: 'Best sellers', keywords: 'top selling items most sold popular', inputs: ['range', 'bestSort'] },
  { id: 'slowMovers', group: 'Smart lists', title: 'Slow movers', keywords: 'not selling dead stock no sale days', inputs: ['days'] },
  { id: 'reorder', group: 'Smart lists', title: 'Reorder list', keywords: 'order again low stock minimum supplier buy', inputs: [] },
  { id: 'sale', group: 'Transactions', title: 'Sale', keywords: 'sales by day bills', inputs: ['range'] },
  { id: 'purchase', group: 'Transactions', title: 'Purchase', keywords: 'purchases by day', inputs: ['range'] },
  { id: 'dayBook', group: 'Transactions', title: 'Day book', keywords: 'one day everything', inputs: ['date'] },
  { id: 'allTransactions', group: 'Transactions', title: 'All transactions', keywords: 'records every entry', inputs: [], opens: 'records' },
  { id: 'billProfit', group: 'Transactions', title: 'Bill wise profit', keywords: 'profit per bill margin cost', inputs: ['range'] },
  { id: 'discount', group: 'Transactions', title: 'Discount report', keywords: 'discount bills', inputs: ['range'] },
  { id: 'statement', group: 'Party', title: 'Party statement', keywords: 'ledger account', inputs: ['party', 'range'] },
  { id: 'partyProfit', group: 'Party', title: 'Party wise profit and loss', keywords: 'profit party customer', inputs: ['range'] },
  { id: 'allParties', group: 'Party', title: 'All parties', keywords: 'balances to collect to pay receivable payable', inputs: ['balanceFilter'] },
  { id: 'partyItems', group: 'Party', title: 'Party report by item', keywords: 'items bought by party', inputs: ['party', 'range'] },
  { id: 'ageing', group: 'Party', title: 'Ageing (who owes how long)', keywords: 'ageing aging overdue receivable days old 30 60 90', inputs: [] },
  { id: 'dueList', group: 'Party', title: 'Due today and overdue', keywords: 'overdue due today late bills reminder', inputs: ['dueFilter'] },
  { id: 'byParty', group: 'Party', title: 'Sale / purchase by party', keywords: 'totals per party', inputs: ['range'] },
  { id: 'stock', group: 'Item / Stock', title: 'Stock summary', keywords: 'stock value quantity inventory', inputs: [] },
  { id: 'itemProfit', group: 'Item / Stock', title: 'Item wise profit and loss', keywords: 'profit item product margin average lowest highest price per unit', inputs: ['range', 'itemSearch', 'profitSort'] },
  { id: 'itemProfitDetails', group: 'Item / Stock', title: 'Item profit details', keywords: 'profit one item product sale by sale margin', inputs: ['item', 'range'] },
  { id: 'lowStock', group: 'Item / Stock', title: 'Low stock', keywords: 'minimum reorder', inputs: [] },
  { id: 'itemDetails', group: 'Item / Stock', title: 'Item details', keywords: 'in out per day item stock', inputs: ['item', 'range'] },
  { id: 'byCategory', group: 'Item / Stock', title: 'Sale / purchase by item category', keywords: 'category', inputs: ['range'] },
  { id: 'itemDiscount', group: 'Item / Stock', title: 'Item wise discount', keywords: 'discount item', inputs: ['range'] },
  { id: 'daySummary', group: 'Business status', title: 'Day summary (closing)', keywords: 'close the day closing cash drawer counted', inputs: ['date'] },
  { id: 'profitLoss', group: 'Business status', title: 'Profit and loss', keywords: 'p&l pnl gross net profit', inputs: ['range'] },
  { id: 'cashFlow', group: 'Business status', title: 'Cash flow', keywords: 'cash in hand money in out', inputs: ['range'] },
  { id: 'balanceSheet', group: 'Business status', title: 'Balance sheet', keywords: 'assets liabilities capital', inputs: ['asOf'] },
  { id: 'bankStatement', group: 'Business status', title: 'Bank statement', keywords: 'bank account cash cheque statement', inputs: ['account', 'range'] },
  { id: 'cheques', group: 'Business status', title: 'Cheques', keywords: 'cheque open deposited cleared', inputs: ['chequeFilter', 'range'] },
  { id: 'expenseCategory', group: 'Expenses', title: 'Expenses by category', keywords: 'expense category', inputs: ['range'] },
  { id: 'expenseList', group: 'Expenses', title: 'Expense list', keywords: 'expense items every expense', inputs: ['range'] },
];

export const reportDef = (id: ReportId): ReportDef => REPORTS.find((r) => r.id === id)!;

/** Reports whose title or keywords contain every word typed. */
export function searchReports(text: string): ReportDef[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return REPORTS;
  return REPORTS.filter((r) => {
    const hay = `${r.title} ${r.keywords} ${r.group}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export type BalanceFilter = 'all' | 'collect' | 'pay';

export interface ReportParams {
  from: string | null;
  to: string | null;
  /** Day book: the day; Balance sheet: "as of" (null = today / all). */
  date?: string | null;
  partyId?: string | null;
  itemId?: string | null;
  balanceFilter?: BalanceFilter;
  /** Bank statement: the account (payment type) */
  accountId?: string | null;
  /** Cheques: which ones */
  chequeFilter?: 'all' | 'open' | 'deposited' | 'cleared';
  /** Due list: overdue, due today, or both */
  dueFilter?: 'overdue' | 'today' | 'both';
  /** Best sellers: by amount or by quantity */
  bestSort?: 'amount' | 'quantity';
  /** Slow movers: no sale in this many days (default 60) */
  days?: number;
  /** Item wise profit: only items with these words in the name */
  search?: string;
  /** Item wise profit: order (default profit) */
  profitSort?: 'profit' | 'qty' | 'pct';
  /** Today's date (filled in by the app) */
  today?: string;
}
