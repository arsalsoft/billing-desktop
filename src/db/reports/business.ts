// The shop's reports as tables (shown, downloaded and printed the same way).
// Money in paise, quantities in thousandths of the item's own unit.
//
// Rules used by several reports:
// - Cost of a sold line = quantity (in the item's unit) x the item's purchase price on the bill
//   date: the last purchase price on or before that date, else the item's purchase price as it
//   was on that date (item_price_history), else its current purchase price. So changing an
//   item's purchase price today never changes the profit of earlier days.
// - A bill's discount and round off are shared over its lines by line amount, so item and
//   category totals add up to bill totals.
// - Stock value = quantity x the item's purchase price. Profit and loss (opening and closing
//   stock, opening stock of items added in the period) and the Balance sheet for a date use the
//   price as it was that day (item_price_history; before the first row, the first price; no
//   rows, the current price; purchase bills are not used here), so a price changed later does
//   not move them, and for today they equal Stock summary and Home. Stock summary, Home, Low
//   stock and Reorder list show today, at the current purchase price.
// - Cash = the Cash payment type; entries without a payment type count as cash.
import type { BalanceFilter, ReportId, ReportParams } from '../../shared/report-catalog';
import { reportDef } from '../../shared/report-catalog';
import { addDays, formatAmount, formatDate, formatMoney, isoDate } from '../../shared/format';
import { rangeForFileName } from '../../shared/date-presets';
import type { Cell, ExportColumn, ExportTable } from '../exports';
import { balanceEffectSql, baseQtySql, stockEffectSql } from '../ledger';
import type { Db } from '../open';
import { itemHistory, listItems } from '../queries/items';
import { listParties } from '../queries/parties';

type Row = Record<string, Cell>;

const RANGE = (t = 't') => `(@from IS NULL OR ${t}.txn_date >= @from) AND (@to IS NULL OR ${t}.txn_date <= @to)`;
const pct = (part: number, whole: number): number | null => (whole ? Math.round((part / whole) * 10000) / 100 : null);
const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((a, r) => a + f(r), 0);

const rangeText = (from: string | null, to: string | null) =>
  !from && !to ? 'All dates' : from === to ? formatDate(from) : `${formatDate(from) || '…'} – ${formatDate(to) || '…'}`;

function table(
  id: ReportId,
  p: { from: string | null; to: string | null },
  columns: ExportColumn[],
  rows: Row[],
  extra: Partial<ExportTable> = {},
): ExportTable {
  return {
    title: reportDef(id).title,
    rangeName: rangeForFileName(p.from, p.to),
    rangeText: rangeText(p.from, p.to),
    filters: [],
    columns,
    rows,
    totals: null,
    notes: [],
    landscape: false,
    ...extra,
  };
}

// ------------------------------------------------------------------ costs

/**
 * Purchase price of an item on a date: the last purchase bill on or before it, else the item's
 * purchase price as it was that day (its price history; before the first row, the first price
 * it had), else its current purchase price.
 */
export class CostBook {
  private history = new Map<string, { date: string; price: number }[]>();
  private readonly kept: PriceBook;

  constructor(db: Db) {
    this.kept = new PriceBook(db);
    const rows = db
      .prepare(
        `SELECT l.item_id AS item, t.txn_date AS date, l.price_paise AS price, uc.rate AS rate
         FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
         LEFT JOIN unit_conversions uc ON uc.id = l.unit_conversion_id
         WHERE t.txn_type = 'purchase' AND t.deleted_at IS NULL AND l.deleted_at IS NULL AND l.item_id IS NOT NULL AND l.price_paise > 0
         ORDER BY t.txn_date, COALESCE(t.txn_time_seconds, 0), t.created_at, l.line_no`,
      )
      .all() as { item: string; date: string; price: number; rate: number | null }[];
    for (const r of rows) {
      const list = this.history.get(r.item) ?? [];
      // price per unit of the item's own unit (a line in another unit converts)
      list.push({ date: r.date, price: Math.round(r.rate ? r.price * r.rate : r.price) });
      this.history.set(r.item, list);
    }
  }

  priceOn(itemId: string | null, date: string): number {
    if (!itemId) return 0;
    const list = this.history.get(itemId);
    let price: number | undefined;
    if (list) for (const h of list) if (h.date <= date) price = h.price;
    if (price !== undefined) return price;
    return this.kept.priceOn(itemId, date);
  }
}

/**
 * The item's own purchase price as it was on a date (item_price_history; before the first row,
 * the first price it had; no rows, its current price). No purchase bills: stock valued with it
 * for today equals Stock summary and Home.
 */
export class PriceBook {
  private kept = new Map<string, { date: string; price: number }[]>();
  private current = new Map<string, number>();

  constructor(db: Db) {
    for (const r of db.prepare(`SELECT id, purchase_price_paise AS p FROM items`).all() as { id: string; p: number }[]) this.current.set(r.id, r.p);
    const rows = db
      .prepare(
        `SELECT item_id AS item, effective_from AS date, purchase_price_paise AS price FROM item_price_history
         WHERE deleted_at IS NULL ORDER BY effective_from, created_at`,
      )
      .all() as { item: string; date: string; price: number }[];
    for (const r of rows) {
      const list = this.kept.get(r.item) ?? [];
      list.push({ date: r.date, price: r.price });
      this.kept.set(r.item, list);
    }
  }

  priceOn(itemId: string, date: string): number {
    const kept = this.kept.get(itemId);
    if (kept?.length) {
      let price = kept[0].price; // before the first row: the first price the item had
      for (const h of kept) if (h.date <= date) price = h.price;
      return price;
    }
    return this.current.get(itemId) ?? 0;
  }
}

/** Shares `amount` over `weights` by size; the shares add up to `amount` exactly. */
export function share(amount: number, weights: number[]): number[] {
  const total = sum(weights, (w) => w);
  if (weights.length === 0) return [];
  if (total === 0) return weights.map((_, i) => (i === weights.length - 1 ? amount : 0));
  const out = weights.map((w) => Math.round((amount * w) / total));
  out[out.length - 1] += amount - sum(out, (x) => x);
  return out;
}

export interface BillLine {
  billId: string;
  /** the bill's number (ref_number) */
  number: string | null;
  date: string;
  partyId: string | null;
  partyName: string;
  itemId: string | null;
  itemName: string;
  unitShort: string | null;
  categoryName: string | null;
  baseQty: number;
  /** line amount as on the bill (after any line discount) */
  amount: number;
  lineDiscount: number;
  /** share of the bill total (after bill discount and round off) */
  net: number;
  /** share of the bill discount */
  billDiscount: number;
  cost: number;
}

/** Every line of sale (or purchase) bills in a range, with its share of the bill total and its cost. */
export function billLines(db: Db, type: 'sale' | 'purchase' | 'sale_return', p: { from: string | null; to: string | null; partyId?: string | null }, costs?: CostBook): BillLine[] {
  const raw = db
    .prepare(
      `SELECT t.id AS billId, t.ref_number AS number, t.txn_date AS date, t.party_id AS partyId, COALESCE(p.name, t.party_display_name, 'Walk-in') AS partyName,
              l.item_id AS itemId, COALESCE(i.name, l.description, '(item)') AS itemName, u.short_name AS unitShort, c.name AS categoryName,
              ${baseQtySql('l')} AS baseQty, l.total_paise AS amount, l.discount_paise AS lineDiscount,
              t.total_paise AS billTotal, t.discount_paise AS billDiscountTotal
       FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
       LEFT JOIN parties p ON p.id = t.party_id LEFT JOIN items i ON i.id = l.item_id
       LEFT JOIN units u ON u.id = i.base_unit_id LEFT JOIN item_categories c ON c.id = i.category_id
       WHERE t.txn_type = @type AND t.deleted_at IS NULL AND l.deleted_at IS NULL AND ${RANGE('t')}
         AND (@party IS NULL OR t.party_id = @party)
       ORDER BY t.txn_date, t.id, l.line_no`,
    )
    .all({ type, from: p.from, to: p.to, party: p.partyId ?? null }) as (Omit<BillLine, 'net' | 'billDiscount' | 'cost'> & {
    billTotal: number;
    billDiscountTotal: number;
  })[];
  const byBill = new Map<string, typeof raw>();
  for (const r of raw) {
    const list = byBill.get(r.billId) ?? [];
    list.push(r);
    byBill.set(r.billId, list);
  }
  const out: BillLine[] = [];
  for (const lines of byBill.values()) {
    const weights = lines.map((l) => l.amount);
    const nets = share(lines[0].billTotal, weights);
    const discounts = share(lines[0].billDiscountTotal, weights);
    lines.forEach((l, i) => {
      const { billTotal: _t, billDiscountTotal: _d, ...rest } = l;
      out.push({ ...rest, net: nets[i], billDiscount: discounts[i], cost: costs ? Math.round((l.baseQty * costs.priceOn(l.itemId, l.date)) / 1000) : 0 });
    });
  }
  return out;
}

interface Bill {
  id: string;
  number: string | null;
  date: string;
  partyId: string | null;
  partyName: string;
  total: number;
  discount: number;
  discountPctMilli: number;
}

function bills(db: Db, type: string, p: { from: string | null; to: string | null }): Bill[] {
  return db
    .prepare(
      `SELECT t.id, t.ref_number AS number, t.txn_date AS date, t.party_id AS partyId,
              COALESCE(t.party_display_name, p.name, 'Walk-in') AS partyName, t.total_paise AS total,
              t.discount_paise AS discount, t.discount_pct_milli AS discountPctMilli
       FROM transactions t LEFT JOIN parties p ON p.id = t.party_id
       WHERE t.txn_type = @type AND t.deleted_at IS NULL AND ${RANGE('t')}
       ORDER BY t.txn_date, COALESCE(t.txn_time_seconds, 0), t.created_at`,
    )
    .all({ type, from: p.from, to: p.to }) as Bill[];
}

const typeTotal = (db: Db, type: string, p: { from: string | null; to: string | null }) =>
  (db.prepare(`SELECT COALESCE(SUM(t.total_paise), 0) AS s FROM transactions t WHERE t.txn_type = @type AND t.deleted_at IS NULL AND ${RANGE('t')}`).get({ type, ...p }) as { s: number }).s;

// ------------------------------------------------------------------ stock

/** Stock quantity of every live item at the end of a date (null = everything). */
export function stockAt(db: Db, date: string | null): Map<string, number> {
  const d = date ?? '9999-12-31';
  const rows = db
    .prepare(
      `SELECT item_id AS id, SUM(q) AS q FROM (
         SELECT a.item_id, CASE a.adjustment_type WHEN 'reduce' THEN -a.quantity_milli ELSE a.quantity_milli END AS q
         FROM stock_adjustments a WHERE a.deleted_at IS NULL AND a.adjustment_date <= @d
         UNION ALL
         SELECT l.item_id, ${stockEffectSql('l', 't')}
         FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
         WHERE l.deleted_at IS NULL AND t.deleted_at IS NULL AND l.item_id IS NOT NULL AND t.txn_date <= @d
       ) GROUP BY item_id`,
    )
    .all({ d }) as { id: string; q: number }[];
  return new Map(rows.map((r) => [r.id, r.q]));
}

/**
 * Stock value at the end of a date: each item at its purchase price as it was that day
 * (PriceBook). No date: today's stock at the current purchase price (as Stock summary).
 */
export function stockValueAt(db: Db, date: string | null, prices: PriceBook | null = date ? new PriceBook(db) : null): number {
  const qty = stockAt(db, date);
  const items = db.prepare(`SELECT id, purchase_price_paise AS p FROM items WHERE deleted_at IS NULL`).all() as { id: string; p: number }[];
  return sum(items, (i) => Math.round(((qty.get(i.id) ?? 0) * (date && prices ? prices.priceOn(i.id, date) : i.p)) / 1000));
}

// ------------------------------------------------------------------- money

const MONEY_IN = new Set(['sale', 'payment_in', 'purchase_return', 'move_in']);
const MONEY_OUT = new Set(['purchase', 'payment_out', 'sale_return', 'expense', 'move_out']);

interface MoneyRow {
  date: string;
  type: string;
  amount: number;
  paymentTypeId: string | null;
}

/**
 * Every movement of money, oldest first: entries with a party or an expense, plus money moves
 * (cash added = move_in, removed = move_out, a transfer = move_out of one account and
 * move_in to the other).
 */
export function moneyRows(db: Db): MoneyRow[] {
  const moves = db
    .prepare(
      `SELECT move_date AS date, move_type AS type, amount_paise AS amount, from_type_id AS fromId, to_type_id AS toId
       FROM money_moves WHERE deleted_at IS NULL`,
    )
    .all() as { date: string; type: string; amount: number; fromId: string | null; toId: string | null }[];
  const moved: MoneyRow[] = [];
  for (const m of moves) {
    if (m.type !== 'add') moved.push({ date: m.date, type: 'move_out', amount: m.amount, paymentTypeId: m.fromId });
    if (m.type !== 'reduce') moved.push({ date: m.date, type: 'move_in', amount: m.amount, paymentTypeId: m.toId });
  }
  return [...entryMoney(db), ...moved].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function entryMoney(db: Db): MoneyRow[] {
  return db
    .prepare(
      `SELECT t.txn_date AS date, t.txn_type AS type, CASE WHEN t.txn_type = 'expense' THEN t.total_paise ELSE t.paid_paise END AS amount,
              t.payment_type_id AS paymentTypeId
       FROM transactions t
       WHERE t.deleted_at IS NULL AND t.txn_type IN ('sale', 'payment_in', 'purchase_return', 'purchase', 'payment_out', 'sale_return', 'expense')
       ORDER BY t.txn_date`,
    )
    .all() as MoneyRow[];
}

function paymentTypes(db: Db) {
  const types = db
    .prepare(
      `SELECT id, name, kind, opening_balance_paise AS opening, account_number AS last4 FROM payment_types
       WHERE deleted_at IS NULL ORDER BY (kind <> 'cash'), legacy_id IS NULL, legacy_id, name`,
    )
    .all() as { id: string; name: string; kind: string; opening: number; last4: string | null }[];
  const cashId = types.find((t) => t.kind === 'cash')?.id ?? null;
  /** The payment type an entry counts under (none or unknown = cash). */
  const typeOf = (id: string | null) => (id && types.some((t) => t.id === id) ? id : cashId);
  const isCash = (id: string | null) => {
    const t = types.find((x) => x.id === typeOf(id));
    return !t || t.kind === 'cash';
  };
  return { types, typeOf, isCash };
}

/** Money in each payment type (cash, cheque, bank accounts) at the end of a date (null = all). */
export function moneyByType(db: Db, asOf: string | null = null): { id: string; name: string; kind: string; last4: string | null; amountPaise: number }[] {
  const { types, typeOf } = paymentTypes(db);
  const money = new Map(types.map((t) => [t.id, t.opening]));
  for (const r of moneyRows(db)) {
    if (asOf && r.date > asOf) continue;
    const id = typeOf(r.paymentTypeId);
    if (id) money.set(id, (money.get(id) ?? 0) + signed(r));
  }
  return types.map((t) => ({ id: t.id, name: t.name, kind: t.kind, last4: t.last4, amountPaise: money.get(t.id) ?? 0 }));
}

const signed = (r: MoneyRow) => (MONEY_IN.has(r.type) ? r.amount : MONEY_OUT.has(r.type) ? -r.amount : 0);

/** Party balances at the end of a date (null = everything), live parties only. */
function partyBalancesAt(db: Db, date: string | null): number[] {
  return (
    db
      .prepare(
        `SELECT SUM(${balanceEffectSql('t')}) AS b FROM transactions t JOIN parties p ON p.id = t.party_id
         WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL AND t.txn_date <= @d GROUP BY t.party_id`,
      )
      .all({ d: date ?? '9999-12-31' }) as { b: number }[]
  ).map((r) => r.b);
}

// ---------------------------------------------------------------- reports

const PARTICULARS: ExportColumn[] = [
  { key: 'label', header: 'Particulars', type: 'text', width: 40 },
  { key: 'amount', header: 'Amount', type: 'money', width: 18 },
];

function profitLoss(db: Db, p: ReportParams): ExportTable {
  const sales = typeTotal(db, 'sale', p);
  const saleReturns = typeTotal(db, 'sale_return', p);
  const purchases = typeTotal(db, 'purchase', p);
  const purchaseReturns = typeTotal(db, 'purchase_return', p);
  // Opening stock: what was in stock when the period began, plus the opening stock of items
  // added during the period (stock brought in, not earned).
  // Every stock value at the item's purchase price as it was that day (price history), so a
  // price changed later does not move this period's figures.
  const prices = new PriceBook(db);
  const added = db
    .prepare(
      `SELECT a.item_id AS item, a.adjustment_date AS date, a.quantity_milli AS qty FROM stock_adjustments a JOIN items i ON i.id = a.item_id
       WHERE a.deleted_at IS NULL AND i.deleted_at IS NULL AND a.adjustment_type = 'opening_stock'
         AND (@from IS NULL OR a.adjustment_date >= @from) AND (@to IS NULL OR a.adjustment_date <= @to)`,
    )
    .all({ from: p.from, to: p.to }) as { item: string; date: string; qty: number }[];
  const addedInPeriod = sum(added, (a) => Math.round((a.qty * prices.priceOn(a.item, a.date)) / 1000));
  const opening = (p.from ? stockValueAt(db, addDays(p.from, -1), prices) : 0) + addedInPeriod;
  const closing = stockValueAt(db, p.to, prices);
  const expenses = db
    .prepare(
      `SELECT COALESCE(c.name, 'No category') AS name, SUM(t.total_paise) AS amount FROM transactions t
       LEFT JOIN expense_categories c ON c.id = t.expense_category_id
       WHERE t.txn_type = 'expense' AND t.deleted_at IS NULL AND ${RANGE('t')} GROUP BY c.id ORDER BY amount DESC`,
    )
    .all({ from: p.from, to: p.to }) as { name: string; amount: number }[];
  const expenseTotal = sum(expenses, (e) => e.amount);
  const gross = sales - saleReturns - purchases + purchaseReturns - opening + closing;
  const net = gross - expenseTotal;
  const rows: Row[] = [
    { label: 'Sale (+)', amount: sales, _key: 'sales' },
    { label: 'Sale returns (-)', amount: saleReturns, _key: 'saleReturns' },
    { label: 'Purchase (-)', amount: purchases, _key: 'purchases' },
    { label: 'Purchase returns (+)', amount: purchaseReturns, _key: 'purchaseReturns' },
    { label: 'Opening stock (-)', amount: opening, _key: 'openingStock' },
    { label: 'Closing stock (+)', amount: closing, _key: 'closingStock' },
    { label: 'Gross profit', amount: gross, _key: 'grossProfit', _style: 'total' },
    { label: 'Direct expenses (-)', amount: expenseTotal, _key: 'expenses', _style: 'section' },
    ...expenses.map((e) => ({ label: e.name, amount: e.amount, _style: 'indent' })),
    { label: 'Net profit', amount: net, _key: 'netProfit', _style: 'total' },
  ];
  return table('profitLoss', p, PARTICULARS, rows, {
    notes: ['Stock at the purchase price of that day', 'Opening stock includes the opening stock of items added in the period', 'Gross profit = sales - returns - purchases + purchase returns - opening stock + closing stock'],
  });
}

function billProfit(db: Db, p: ReportParams): ExportTable {
  const costs = new CostBook(db);
  const costOf = new Map<string, number>();
  for (const l of billLines(db, 'sale', p, costs)) costOf.set(l.billId, (costOf.get(l.billId) ?? 0) + l.cost);
  const rows = bills(db, 'sale', p).map((b) => {
    const cost = costOf.get(b.id) ?? 0;
    return { date: b.date, number: b.number, party: b.partyName, sale: b.total, cost, profit: b.total - cost, pct: pct(b.total - cost, b.total), _open: `sale:${b.id}` };
  });
  const sale = sum(rows, (r) => r.sale);
  const cost = sum(rows, (r) => r.cost);
  return table(
    'billProfit',
    p,
    [
      { key: 'date', header: 'Date', type: 'date', width: 12 },
      { key: 'number', header: 'Bill no.', type: 'text', width: 9 },
      { key: 'party', header: 'Party', type: 'text', width: 28 },
      { key: 'sale', header: 'Sale amount', type: 'money', width: 14 },
      { key: 'cost', header: 'Cost', type: 'money', width: 14 },
      { key: 'profit', header: 'Profit', type: 'money', width: 14 },
      { key: 'pct', header: 'Profit %', type: 'percent', width: 10 },
    ],
    rows,
    { totals: { party: `${rows.length} bills`, sale, cost, profit: sale - cost, pct: pct(sale - cost, sale) }, notes: ['Cost = quantity x purchase price on the bill date (last purchase on or before it, else the item purchase price)'] },
  );
}

function cashFlow(db: Db, p: ReportParams): ExportTable {
  const { types, isCash } = paymentTypes(db);
  const cash = moneyRows(db).filter((r) => r.amount !== 0 && isCash(r.paymentTypeId));
  let running = sum(types.filter((t) => t.kind === 'cash'), (t) => t.opening) + sum(cash.filter((r) => p.from && r.date < p.from), signed);
  const openingCash = running;
  const days = new Map<string, MoneyRow[]>();
  for (const r of cash) {
    if ((p.from && r.date < p.from) || (p.to && r.date > p.to)) continue;
    const list = days.get(r.date) ?? [];
    list.push(r);
    days.set(r.date, list);
  }
  const of = (list: MoneyRow[], type: string) => sum(list.filter((r) => r.type === type), (r) => r.amount);
  const rows: Row[] = [];
  for (const [date, list] of days) {
    const inn = sum(list.filter((r) => MONEY_IN.has(r.type)), (r) => r.amount);
    const out = sum(list.filter((r) => MONEY_OUT.has(r.type)), (r) => r.amount);
    rows.push({
      date,
      opening: running,
      sales: of(list, 'sale'),
      paymentsIn: of(list, 'payment_in'),
      otherIn: of(list, 'purchase_return') + of(list, 'move_in'),
      purchases: of(list, 'purchase'),
      paymentsOut: of(list, 'payment_out'),
      expenses: of(list, 'expense'),
      otherOut: of(list, 'sale_return') + of(list, 'move_out'),
      moneyIn: inn,
      moneyOut: out,
      closing: (running += inn - out),
    });
  }
  const tot = (k: string) => sum(rows, (r) => Number(r[k] ?? 0));
  return table(
    'cashFlow',
    p,
    [
      { key: 'date', header: 'Date', type: 'date', width: 12 },
      { key: 'opening', header: 'Opening cash', type: 'money', width: 15 },
      { key: 'sales', header: 'Sales', type: 'money', width: 13 },
      { key: 'paymentsIn', header: 'Received from parties', type: 'money', width: 13 },
      { key: 'otherIn', header: 'Other in (returns, cash added, transfers)', type: 'money', width: 14 },
      { key: 'purchases', header: 'Purchases', type: 'money', width: 13 },
      { key: 'paymentsOut', header: 'Paid to parties', type: 'money', width: 13 },
      { key: 'expenses', header: 'Expenses', type: 'money', width: 12 },
      { key: 'otherOut', header: 'Other out (returns, cash removed, transfers)', type: 'money', width: 14 },
      { key: 'moneyIn', header: 'Money in', type: 'money', width: 14 },
      { key: 'moneyOut', header: 'Money out', type: 'money', width: 14 },
      { key: 'closing', header: 'Closing cash', type: 'money', width: 15 },
    ],
    rows,
    {
      landscape: true,
      totals: {
        date: 'Total',
        opening: openingCash,
        sales: tot('sales'),
        paymentsIn: tot('paymentsIn'),
        otherIn: tot('otherIn'),
        purchases: tot('purchases'),
        paymentsOut: tot('paymentsOut'),
        expenses: tot('expenses'),
        otherOut: tot('otherOut'),
        moneyIn: tot('moneyIn'),
        moneyOut: tot('moneyOut'),
        closing: running,
      },
      notes: [`Opening cash ${formatMoney(openingCash)}`, `Closing cash ${formatMoney(running)}`, 'Cash = the Cash payment type (entries without a type count as cash)'],
    },
  );
}

function balanceSheet(db: Db, p: ReportParams): ExportTable {
  const asOf = p.date ?? null;
  const types = moneyByType(db, asOf);
  const money = new Map(types.map((t) => [t.id, t.amountPaise]));
  const cash = sum(types.filter((t) => t.kind === 'cash'), (t) => t.amountPaise);
  const others = types.filter((t) => t.kind !== 'cash');
  const stock = stockValueAt(db, asOf);
  const balances = partyBalancesAt(db, asOf);
  const receivable = sum(balances.filter((b) => b > 0), (b) => b);
  const payable = 0 - sum(balances.filter((b) => b < 0), (b) => b);
  const assets = cash + sum(others, (t) => money.get(t.id) ?? 0) + stock + receivable;
  const rows: Row[] = [
    { label: 'Assets', amount: assets, _style: 'section' },
    { label: 'Cash in hand', amount: cash, _key: 'cash', _style: 'indent' },
    ...others.map((t) => ({ label: t.name, amount: money.get(t.id) ?? 0, _style: 'indent' })),
    { label: asOf ? 'Stock value (at the purchase price of that day)' : 'Stock value (at purchase price)', amount: stock, _key: 'stock', _style: 'indent' },
    { label: 'To receive from parties', amount: receivable, _key: 'receivable', _style: 'indent' },
    { label: 'Liabilities', amount: payable, _style: 'section' },
    { label: 'To pay to parties', amount: payable, _key: 'payable', _style: 'indent' },
    { label: 'Capital (assets - liabilities)', amount: assets - payable, _key: 'capital', _style: 'total' },
  ];
  return table('balanceSheet', { from: null, to: asOf }, PARTICULARS, rows, {
    rangeText: asOf ? `As of ${formatDate(asOf)}` : 'As of today',
    rangeName: asOf ? `as of ${asOf}` : 'today',
  });
}

function allParties(db: Db, p: ReportParams): ExportTable {
  const filter: BalanceFilter = p.balanceFilter ?? 'all';
  const rows = listParties(db, { sort: 'name' }).filter((r) => (filter === 'collect' ? r.balancePaise > 0 : filter === 'pay' ? r.balancePaise < 0 : true));
  const collect = sum(rows.filter((r) => r.balancePaise > 0), (r) => r.balancePaise);
  const pay = 0 - sum(rows.filter((r) => r.balancePaise < 0), (r) => r.balancePaise);
  return table(
    'allParties',
    { from: null, to: null },
    [
      { key: 'name', header: 'Name', type: 'text', width: 30 },
      { key: 'phone', header: 'Phone', type: 'text', width: 16 },
      { key: 'collect', header: 'To collect', type: 'money', width: 16 },
      { key: 'pay', header: 'To pay', type: 'money', width: 16 },
      { key: 'lastBill', header: 'Last bill', type: 'date', width: 12 },
    ],
    rows.map((r) => ({
      name: r.name,
      phone: r.phone,
      collect: r.balancePaise > 0 ? r.balancePaise : null,
      pay: r.balancePaise < 0 ? -r.balancePaise : null,
      lastBill: r.lastBillDate,
      _open: `party:${r.id}`,
    })),
    {
      rangeText: 'Today',
      rangeName: filter === 'all' ? 'all' : filter === 'collect' ? 'to collect' : 'to pay',
      filters: filter === 'all' ? [] : [filter === 'collect' ? 'Only parties to collect from' : 'Only parties to pay'],
      totals: { name: `${rows.length} parties`, collect, pay },
    },
  );
}

/** Sales per party: bill totals; cost from the lines. */
function partyProfit(db: Db, p: ReportParams): ExportTable {
  const costs = new CostBook(db);
  const cost = new Map<string, number>();
  const key = (partyId: string | null) => partyId ?? 'walk-in';
  for (const l of billLines(db, 'sale', p, costs)) cost.set(key(l.partyId), (cost.get(key(l.partyId)) ?? 0) + l.cost);
  const names = new Map((db.prepare(`SELECT id, name FROM parties`).all() as { id: string; name: string }[]).map((x) => [x.id, x.name]));
  const by = new Map<string, { name: string; bills: number; sale: number; partyId: string | null }>();
  for (const b of bills(db, 'sale', p)) {
    const k = key(b.partyId);
    const g = by.get(k) ?? { name: b.partyId ? (names.get(b.partyId) ?? b.partyName) : 'Walk-in customers', bills: 0, sale: 0, partyId: b.partyId };
    g.bills++;
    g.sale += b.total;
    by.set(k, g);
  }
  const rows = [...by.entries()]
    .map(([k, g]) => {
      const c = cost.get(k) ?? 0;
      return { party: g.name, bills: g.bills, sale: g.sale, cost: c, profit: g.sale - c, pct: pct(g.sale - c, g.sale), _open: g.partyId ? `party:${g.partyId}` : null };
    })
    .sort((a, b) => b.profit - a.profit);
  const sale = sum(rows, (r) => r.sale);
  const c = sum(rows, (r) => r.cost);
  return table(
    'partyProfit',
    p,
    [
      { key: 'party', header: 'Party', type: 'text', width: 30 },
      { key: 'bills', header: 'Bills', type: 'number', width: 8 },
      { key: 'sale', header: 'Sales', type: 'money', width: 15 },
      { key: 'cost', header: 'Cost', type: 'money', width: 15 },
      { key: 'profit', header: 'Profit', type: 'money', width: 15 },
      { key: 'pct', header: 'Profit %', type: 'percent', width: 10 },
    ],
    rows,
    { totals: { party: `${rows.length} parties`, bills: sum(rows, (r) => r.bills), sale, cost: c, profit: sale - c, pct: pct(sale - c, sale) } },
  );
}

function partyItems(db: Db, p: ReportParams): ExportTable {
  if (!p.partyId) throw new Error('Pick a party.');
  const party = db.prepare(`SELECT name, phone FROM parties WHERE id = ?`).get(p.partyId) as { name: string; phone: string | null } | undefined;
  if (!party) throw new Error('Party not found.');
  const by = new Map<string, Row & { soldQty: number; sale: number; boughtQty: number; purchase: number }>();
  const add = (l: BillLine, kind: 'sale' | 'purchase') => {
    const k = l.itemId ?? l.itemName;
    const g = by.get(k) ?? { item: l.itemName, unit: l.unitShort, soldQty: 0, sale: 0, boughtQty: 0, purchase: 0, _open: l.itemId ? `item:${l.itemId}` : null };
    if (kind === 'sale') {
      g.soldQty += l.baseQty;
      g.sale += l.net;
    } else {
      g.boughtQty += l.baseQty;
      g.purchase += l.net;
    }
    by.set(k, g);
  };
  for (const l of billLines(db, 'sale', p)) add(l, 'sale');
  for (const l of billLines(db, 'purchase', p)) add(l, 'purchase');
  const rows = [...by.values()].sort((a, b) => b.sale + b.purchase - (a.sale + a.purchase));
  return table(
    'partyItems',
    p,
    [
      { key: 'item', header: 'Item', type: 'text', width: 30 },
      { key: 'unit', header: 'Unit', type: 'text', width: 7 },
      { key: 'soldQty', header: 'Sold qty', type: 'qty', width: 11 },
      { key: 'sale', header: 'Sale amount', type: 'money', width: 15 },
      { key: 'boughtQty', header: 'Bought qty', type: 'qty', width: 11 },
      { key: 'purchase', header: 'Purchase amount', type: 'money', width: 15 },
    ],
    rows,
    {
      title: `Party report by item: ${party.name}`,
      filters: [`Party: ${party.name}${party.phone ? ` (${party.phone})` : ''}`],
      totals: { item: `${rows.length} items`, sale: sum(rows, (r) => r.sale), purchase: sum(rows, (r) => r.purchase) },
      notes: ['Amounts include each bill\'s discount, shared over its lines'],
    },
  );
}

function byParty(db: Db, p: ReportParams): ExportTable {
  const names = new Map((db.prepare(`SELECT id, name FROM parties`).all() as { id: string; name: string }[]).map((x) => [x.id, x.name]));
  const by = new Map<string, { party: string; sales: number; sale: number; purchases: number; purchase: number; _open: string | null }>();
  for (const type of ['sale', 'purchase'] as const) {
    for (const b of bills(db, type, p)) {
      const k = b.partyId ?? 'walk-in';
      const g = by.get(k) ?? { party: b.partyId ? (names.get(b.partyId) ?? b.partyName) : 'Walk-in customers', sales: 0, sale: 0, purchases: 0, purchase: 0, _open: b.partyId ? `party:${b.partyId}` : null };
      if (type === 'sale') {
        g.sales++;
        g.sale += b.total;
      } else {
        g.purchases++;
        g.purchase += b.total;
      }
      by.set(k, g);
    }
  }
  const rows = [...by.values()].sort((a, b) => a.party.localeCompare(b.party));
  return table(
    'byParty',
    p,
    [
      { key: 'party', header: 'Party', type: 'text', width: 30 },
      { key: 'sales', header: 'Sale bills', type: 'number', width: 10 },
      { key: 'sale', header: 'Sale amount', type: 'money', width: 15 },
      { key: 'purchases', header: 'Purchase bills', type: 'number', width: 10 },
      { key: 'purchase', header: 'Purchase amount', type: 'money', width: 15 },
    ],
    rows,
    { totals: { party: `${rows.length} parties`, sales: sum(rows, (r) => r.sales), sale: sum(rows, (r) => r.sale), purchases: sum(rows, (r) => r.purchases), purchase: sum(rows, (r) => r.purchase) } },
  );
}

export function stockSummaryTable(db: Db): ExportTable {
  const rows = db
    .prepare(
      `SELECT i.id, i.name, u.short_name AS unit, i.stock_qty_milli AS qty, i.purchase_price_paise AS purchase, i.sale_price_paise AS sale
       FROM items i LEFT JOIN units u ON u.id = i.base_unit_id WHERE i.deleted_at IS NULL ORDER BY i.name COLLATE NOCASE`,
    )
    .all() as { id: string; name: string; unit: string | null; qty: number; purchase: number; sale: number }[];
  const out = rows.map((r) => ({
    name: r.name,
    unit: r.unit,
    qty: r.qty,
    purchase: r.purchase,
    value: Math.round((r.qty * r.purchase) / 1000),
    sale: r.sale,
    saleValue: Math.round((r.qty * r.sale) / 1000),
    _open: `item:${r.id}`,
  }));
  return table(
    'stock',
    { from: null, to: null },
    [
      { key: 'name', header: 'Item', type: 'text', width: 30 },
      { key: 'unit', header: 'Unit', type: 'text', width: 7 },
      { key: 'qty', header: 'Stock', type: 'qty', width: 11 },
      { key: 'purchase', header: 'Purchase price', type: 'money', width: 14 },
      { key: 'value', header: 'Value at purchase price', type: 'money', width: 17 },
      { key: 'sale', header: 'Sale price', type: 'money', width: 13 },
      { key: 'saleValue', header: 'Value at sale price', type: 'money', width: 17 },
    ],
    out,
    {
      rangeText: 'Today',
      rangeName: 'today',
      totals: { name: `${out.length} items`, qty: sum(out, (r) => r.qty), value: sum(out, (r) => r.value), saleValue: sum(out, (r) => r.saleValue) },
    },
  );
}

// ------------------------------------------------------------ profit per item

/** Per unit of the item's own unit: amount (paise) for a quantity in thousandths. */
const perUnit = (amount: number, qtyMilli: number): number | null => (qtyMilli ? Math.round((amount * 1000) / qtyMilli) : null);

interface ItemProfitGroup {
  itemId: string | null;
  item: string;
  unit: string | null;
  qty: number;
  sale: number;
  cost: number;
  low: number | null;
  high: number | null;
}

/**
 * Sales of each item in the range less its sale returns in the range. A sold line counts at its
 * share of the bill total (after the bill's discount); its cost is quantity x the purchase price
 * on the bill date (CostBook). A return takes its quantity, its amount and quantity x the cost on
 * the return's date back off. Lowest / highest: the price per unit of single sale lines.
 */
export function itemProfitGroups(db: Db, p: { from: string | null; to: string | null }): { groups: ItemProfitGroup[]; returns: { qty: number; sale: number; cost: number } } {
  const costs = new CostBook(db);
  const by = new Map<string, ItemProfitGroup>();
  const group = (l: BillLine) => {
    const k = l.itemId ?? l.itemName;
    const g = by.get(k) ?? { itemId: l.itemId, item: l.itemName, unit: l.unitShort, qty: 0, sale: 0, cost: 0, low: null, high: null };
    by.set(k, g);
    return g;
  };
  for (const l of billLines(db, 'sale', p, costs)) {
    const g = group(l);
    g.qty += l.baseQty;
    g.sale += l.net;
    g.cost += l.cost;
    const each = l.baseQty > 0 ? perUnit(l.net, l.baseQty) : null;
    if (each !== null) {
      g.low = g.low === null ? each : Math.min(g.low, each);
      g.high = g.high === null ? each : Math.max(g.high, each);
    }
  }
  const returns = { qty: 0, sale: 0, cost: 0 };
  for (const l of billLines(db, 'sale_return', p, costs)) {
    const g = group(l);
    g.qty -= l.baseQty;
    g.sale -= l.net;
    g.cost -= l.cost;
    returns.qty += l.baseQty;
    returns.sale += l.net;
    returns.cost += l.cost;
  }
  return { groups: [...by.values()], returns };
}

const PROFIT_SORTS = {
  profit: (a: { profit: number }, b: { profit: number }) => b.profit - a.profit,
  qty: (a: { qty: number }, b: { qty: number }) => b.qty - a.qty,
  pct: (a: { pct: number | null }, b: { pct: number | null }) => (b.pct ?? -Infinity) - (a.pct ?? -Infinity),
};

function itemProfit(db: Db, p: ReportParams): ExportTable {
  const { groups, returns } = itemProfitGroups(db, p);
  const all = groups.map((g) => {
    const profit = g.sale - g.cost;
    return {
      item: g.item,
      unit: g.unit,
      qty: g.qty,
      avg: perUnit(g.sale, g.qty),
      low: g.low,
      high: g.high,
      unitCost: perUnit(g.cost, g.qty),
      sale: g.sale,
      cost: g.cost,
      profit,
      unitProfit: perUnit(profit, g.qty),
      pct: pct(profit, g.sale),
      _open: g.itemId ? `itemProfit:${g.itemId}` : null,
    };
  });
  const words = (p.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const rows = all.filter((r) => words.every((w) => r.item.toLowerCase().includes(w))).sort(PROFIT_SORTS[p.profitSort ?? 'profit']);
  const sale = sum(rows, (r) => r.sale);
  const cost = sum(rows, (r) => r.cost);
  const qty = sum(rows, (r) => r.qty);
  // how the totals of all items tie to Bill wise profit
  const bills = billProfit(db, p).totals as { sale: number; cost: number };
  const allSale = sum(all, (r) => r.sale);
  const allCost = sum(all, (r) => r.cost);
  const m = (x: number) => formatAmount(x);
  return table(
    'itemProfit',
    p,
    [
      { key: 'item', header: 'Item', type: 'text', width: 26 },
      { key: 'unit', header: 'Unit', type: 'text', width: 6 },
      { key: 'qty', header: 'Sold qty', type: 'qty', width: 10 },
      { key: 'avg', header: 'Average sale price', type: 'money', width: 11 },
      { key: 'low', header: 'Lowest', type: 'money', width: 10 },
      { key: 'high', header: 'Highest', type: 'money', width: 10 },
      { key: 'unitCost', header: 'Cost per unit', type: 'money', width: 10 },
      { key: 'sale', header: 'Sales', type: 'money', width: 13 },
      { key: 'cost', header: 'Cost', type: 'money', width: 13 },
      { key: 'profit', header: 'Profit', type: 'money', width: 13 },
      { key: 'unitProfit', header: 'Profit per unit', type: 'money', width: 10 },
      { key: 'pct', header: 'Profit %', type: 'percent', width: 9 },
    ],
    rows,
    {
      landscape: true,
      filters: words.length ? [`Items with "${p.search!.trim()}" in the name`] : [],
      totals: {
        item: `${rows.length} items`,
        qty: rows.every((r) => r.unit === rows[0]?.unit) ? qty : null,
        avg: null,
        sale,
        cost,
        profit: sale - cost,
        pct: pct(sale - cost, sale),
      },
      notes: [
        "Sales include each bill's discount, shared over its lines. Prices per unit are after that discount.",
        'Cost = quantity x purchase price on the bill date (last purchase on or before it, else the item purchase price as it was that day).',
        'Sale returns in these dates take their quantity, amount and cost (on the return date) back off the item.',
        `All items: sales ${m(allSale)} = Bill wise profit sales ${m(bills.sale)} - returns ${m(returns.sale)}; cost ${m(allCost)} = ${m(bills.cost)} - ${m(returns.cost)}; profit ${m(allSale - allCost)} = ${m(bills.sale - bills.cost)} - ${m(returns.sale - returns.cost)}.`,
      ],
    },
  );
}

/** One item, sale by sale (and its returns) in the range: price, cost and profit of each line. */
function itemProfitDetails(db: Db, p: ReportParams): ExportTable {
  const costs = new CostBook(db);
  const itemId = p.itemId ?? null;
  const lines = [
    ...billLines(db, 'sale', p, costs).filter((l) => l.itemId === itemId).map((l) => ({ l, sign: 1, kind: 'sale' })),
    ...billLines(db, 'sale_return', p, costs).filter((l) => l.itemId === itemId).map((l) => ({ l, sign: -1, kind: 'sale_return' })),
  ].sort((a, b) => (a.l.date === b.l.date ? (a.l.number ?? '').localeCompare(b.l.number ?? '', undefined, { numeric: true }) : a.l.date < b.l.date ? -1 : 1));
  const rows = lines.map(({ l, sign, kind }) => {
    const profit = sign * (l.net - l.cost);
    return {
      date: l.date,
      type: kind === 'sale' ? 'Sale' : 'Sale return',
      number: l.number,
      party: l.partyName,
      qty: sign * l.baseQty,
      price: perUnit(l.net, l.baseQty),
      unitCost: perUnit(l.cost, l.baseQty),
      sale: sign * l.net,
      cost: sign * l.cost,
      profit,
      pct: pct(l.net - l.cost, l.net),
      _open: `${kind}:${l.billId}`,
    };
  });
  const name = itemId ? ((db.prepare(`SELECT name FROM items WHERE id = ?`).get(itemId) as { name: string } | undefined)?.name ?? '') : '';
  const qty = sum(rows, (r) => r.qty);
  const sale = sum(rows, (r) => r.sale);
  const cost = sum(rows, (r) => r.cost);
  return table(
    'itemProfitDetails',
    p,
    [
      { key: 'date', header: 'Date', type: 'date', width: 11 },
      { key: 'type', header: 'Type', type: 'text', width: 10 },
      { key: 'number', header: 'Bill no.', type: 'text', width: 9 },
      { key: 'party', header: 'Party', type: 'text', width: 22 },
      { key: 'qty', header: 'Qty', type: 'qty', width: 9 },
      { key: 'price', header: 'Sale price per unit', type: 'money', width: 11 },
      { key: 'unitCost', header: 'Cost per unit', type: 'money', width: 11 },
      { key: 'sale', header: 'Amount', type: 'money', width: 12 },
      { key: 'cost', header: 'Cost', type: 'money', width: 12 },
      { key: 'profit', header: 'Profit', type: 'money', width: 12 },
      { key: 'pct', header: 'Profit %', type: 'percent', width: 9 },
    ],
    rows,
    {
      landscape: true,
      filters: name ? [`Item: ${name}`] : [],
      totals: { party: rows.length === 1 ? '1 entry' : `${rows.length} entries`, qty, price: perUnit(sale, qty), unitCost: perUnit(cost, qty), sale, cost, profit: sale - cost, pct: pct(sale - cost, sale) },
      notes: [
        "Sale price per unit is after the bill's discount share.",
        'Cost per unit = purchase price on the bill date (last purchase on or before it, else the item purchase price as it was that day).',
        'Sale returns take their quantity, amount and cost back off.',
      ],
    },
  );
}

function lowStock(db: Db): ExportTable {
  const rows = listItems(db, { lowOnly: true }).map((i) => ({
    name: i.name,
    unit: i.unitShort,
    stock: i.stockMilli,
    min: i.minStockMilli,
    short: i.minStockMilli - i.stockMilli,
    purchase: i.purchasePricePaise,
    _open: `item:${i.id}`,
  }));
  return table(
    'lowStock',
    { from: null, to: null },
    [
      { key: 'name', header: 'Item', type: 'text', width: 30 },
      { key: 'unit', header: 'Unit', type: 'text', width: 7 },
      { key: 'stock', header: 'Stock', type: 'qty', width: 11 },
      { key: 'min', header: 'Minimum', type: 'qty', width: 11 },
      { key: 'short', header: 'Short by', type: 'qty', width: 11 },
      { key: 'purchase', header: 'Purchase price', type: 'money', width: 14 },
    ],
    rows,
    { rangeText: 'Today', rangeName: 'today', totals: { name: `${rows.length} items` }, notes: ['Low = stock at or below the minimum'] },
  );
}

function itemDetails(db: Db, p: ReportParams): ExportTable {
  if (!p.itemId) throw new Error('Pick an item.');
  const item = db.prepare(`SELECT i.name, u.short_name AS unit FROM items i LEFT JOIN units u ON u.id = i.base_unit_id WHERE i.id = ?`).get(p.itemId) as
    | { name: string; unit: string | null }
    | undefined;
  if (!item) throw new Error('Item not found.');
  const history = itemHistory(db, p.itemId);
  let running = 0;
  const days = new Map<string, { date: string; opening: number; inQty: number; outQty: number; closing: number }>();
  for (const h of history) {
    if (p.from && h.date < p.from) {
      running = h.runningMilli;
      continue;
    }
    if (p.to && h.date > p.to) break;
    const d = days.get(h.date) ?? { date: h.date, opening: running, inQty: 0, outQty: 0, closing: running };
    if (h.changeMilli > 0) d.inQty += h.changeMilli;
    else d.outQty -= h.changeMilli;
    d.closing = running = h.runningMilli;
    days.set(h.date, d);
  }
  const rows = [...days.values()];
  return table(
    'itemDetails',
    p,
    [
      { key: 'date', header: 'Date', type: 'date', width: 12 },
      { key: 'opening', header: 'Opening', type: 'qty', width: 12 },
      { key: 'inQty', header: 'In', type: 'qty', width: 12 },
      { key: 'outQty', header: 'Out', type: 'qty', width: 12 },
      { key: 'closing', header: 'Closing', type: 'qty', width: 12 },
    ],
    rows,
    {
      title: `Item details: ${item.name}`,
      filters: [`Item: ${item.name}${item.unit ? ` (${item.unit})` : ''}`],
      totals: { date: 'Total', inQty: sum(rows, (r) => r.inQty), outQty: sum(rows, (r) => r.outQty), closing: running },
      notes: ['In: purchases, stock added, opening stock. Out: sales, stock removed.'],
    },
  );
}

function byCategory(db: Db, p: ReportParams): ExportTable {
  const by = new Map<string, { category: string; soldQty: number; sale: number; boughtQty: number; purchase: number }>();
  for (const type of ['sale', 'purchase'] as const) {
    for (const l of billLines(db, type, p)) {
      const k = l.categoryName ?? 'No category';
      const g = by.get(k) ?? { category: k, soldQty: 0, sale: 0, boughtQty: 0, purchase: 0 };
      if (type === 'sale') {
        g.soldQty += l.baseQty;
        g.sale += l.net;
      } else {
        g.boughtQty += l.baseQty;
        g.purchase += l.net;
      }
      by.set(k, g);
    }
  }
  const rows = [...by.values()].sort((a, b) => b.sale - a.sale);
  return table(
    'byCategory',
    p,
    [
      { key: 'category', header: 'Category', type: 'text', width: 26 },
      { key: 'soldQty', header: 'Sold qty', type: 'qty', width: 12 },
      { key: 'sale', header: 'Sale amount', type: 'money', width: 15 },
      { key: 'boughtQty', header: 'Bought qty', type: 'qty', width: 12 },
      { key: 'purchase', header: 'Purchase amount', type: 'money', width: 15 },
    ],
    rows,
    { totals: { category: `${rows.length} categories`, sale: sum(rows, (r) => r.sale), purchase: sum(rows, (r) => r.purchase) }, notes: ['Quantities add up items in their own units'] },
  );
}

function itemDiscount(db: Db, p: ReportParams): ExportTable {
  const by = new Map<string, { item: string; gross: number; discount: number; _open: string | null }>();
  for (const l of billLines(db, 'sale', p)) {
    const k = l.itemId ?? l.itemName;
    const g = by.get(k) ?? { item: l.itemName, gross: 0, discount: 0, _open: l.itemId ? `item:${l.itemId}` : null };
    g.gross += l.amount + l.lineDiscount;
    g.discount += l.lineDiscount + l.billDiscount;
    by.set(k, g);
  }
  const rows = [...by.values()]
    .filter((g) => g.discount !== 0)
    .map((g) => ({ ...g, after: g.gross - g.discount, pct: pct(g.discount, g.gross) }))
    .sort((a, b) => b.discount - a.discount);
  const gross = sum(rows, (r) => r.gross);
  const discount = sum(rows, (r) => r.discount);
  return table(
    'itemDiscount',
    p,
    [
      { key: 'item', header: 'Item', type: 'text', width: 30 },
      { key: 'gross', header: 'Sales before discount', type: 'money', width: 17 },
      { key: 'discount', header: 'Discount', type: 'money', width: 14 },
      { key: 'pct', header: 'Discount %', type: 'percent', width: 11 },
      { key: 'after', header: 'After discount', type: 'money', width: 15 },
    ],
    rows,
    { totals: { item: `${rows.length} items`, gross, discount, pct: pct(discount, gross), after: gross - discount }, notes: ['A bill discount is shared over its lines by amount'] },
  );
}

function discountReport(db: Db, p: ReportParams): ExportTable {
  const subtotal = new Map<string, number>();
  for (const l of billLines(db, 'sale', p)) subtotal.set(l.billId, (subtotal.get(l.billId) ?? 0) + l.amount);
  const rows = bills(db, 'sale', p)
    .filter((b) => b.discount > 0)
    .map((b) => ({
      date: b.date,
      number: b.number,
      party: b.partyName,
      subtotal: subtotal.get(b.id) ?? b.total + b.discount,
      pct: b.discountPctMilli ? b.discountPctMilli / 1000 : pct(b.discount, subtotal.get(b.id) ?? b.total + b.discount),
      discount: b.discount,
      total: b.total,
      _open: `sale:${b.id}`,
    }));
  const discount = sum(rows, (r) => r.discount);
  return table(
    'discount',
    p,
    [
      { key: 'date', header: 'Date', type: 'date', width: 12 },
      { key: 'number', header: 'Bill no.', type: 'text', width: 9 },
      { key: 'party', header: 'Party', type: 'text', width: 28 },
      { key: 'subtotal', header: 'Subtotal', type: 'money', width: 14 },
      { key: 'pct', header: 'Discount %', type: 'percent', width: 11 },
      { key: 'discount', header: 'Discount', type: 'money', width: 13 },
      { key: 'total', header: 'Bill total', type: 'money', width: 14 },
    ],
    rows,
    {
      totals: { party: `${rows.length} bills with discount`, subtotal: sum(rows, (r) => r.subtotal), discount, total: sum(rows, (r) => r.total) },
      notes: [`Total discount ${formatMoney(discount)}`],
    },
  );
}

function expenseList(db: Db, p: ReportParams): ExportTable {
  const rows = db
    .prepare(
      `SELECT t.id, t.txn_date AS date, COALESCE(c.name, 'No category') AS category, t.description AS note, pt.name AS paymentType, t.total_paise AS amount
       FROM transactions t LEFT JOIN expense_categories c ON c.id = t.expense_category_id LEFT JOIN payment_types pt ON pt.id = t.payment_type_id
       WHERE t.txn_type = 'expense' AND t.deleted_at IS NULL AND ${RANGE('t')}
       ORDER BY t.txn_date, COALESCE(t.txn_time_seconds, 0), t.created_at`,
    )
    .all({ from: p.from, to: p.to }) as { id: string; date: string; category: string; note: string | null; paymentType: string | null; amount: number }[];
  return table(
    'expenseList',
    p,
    [
      { key: 'date', header: 'Date', type: 'date', width: 12 },
      { key: 'category', header: 'Category', type: 'text', width: 20 },
      { key: 'note', header: 'Note', type: 'text', width: 34 },
      { key: 'paymentType', header: 'Paid by', type: 'text', width: 12 },
      { key: 'amount', header: 'Amount', type: 'money', width: 14 },
    ],
    rows.map(({ id, ...r }) => ({ ...r, _open: `expense:${id}` })),
    { totals: { category: `${rows.length} expenses`, amount: sum(rows, (r) => r.amount) } },
  );
}

/** The reports built here (the others are in exports.ts). */
export function buildBusinessReport(db: Db, id: ReportId, p: ReportParams): ExportTable {
  switch (id) {
    case 'profitLoss':
      return profitLoss(db, p);
    case 'billProfit':
      return billProfit(db, p);
    case 'cashFlow':
      return cashFlow(db, p);
    case 'balanceSheet':
      return balanceSheet(db, p);
    case 'allParties':
      return allParties(db, p);
    case 'partyProfit':
      return partyProfit(db, p);
    case 'partyItems':
      return partyItems(db, p);
    case 'byParty':
      return byParty(db, p);
    case 'stock':
      return stockSummaryTable(db);
    case 'itemProfit':
      return itemProfit(db, p);
    case 'itemProfitDetails':
      return itemProfitDetails(db, p);
    case 'lowStock':
      return lowStock(db);
    case 'itemDetails':
      return itemDetails(db, p);
    case 'byCategory':
      return byCategory(db, p);
    case 'itemDiscount':
      return itemDiscount(db, p);
    case 'discount':
      return discountReport(db, p);
    case 'expenseList':
      return expenseList(db, p);
    case 'bankStatement':
      return accountStatement(db, p);
    case 'cheques':
      return chequesTable(db, p);
    case 'ageing':
      return ageing(db, p);
    case 'bestSellers':
      return bestSellers(db, p);
    case 'slowMovers':
      return slowMovers(db, p);
    case 'reorder':
      return reorderList(db);
    case 'dueList':
      return dueList(db, p);
    default:
      throw new Error(`Report ${id} is built elsewhere.`);
  }
}

// ------------------------------------------------------------- cash and bank

const ENTRY_WORD: Record<string, string> = {
  sale: 'Sale',
  purchase: 'Purchase',
  payment_in: 'Money received',
  payment_out: 'Money paid',
  sale_return: 'Sale return',
  purchase_return: 'Purchase return',
  expense: 'Expense',
};

/** One account (cash, cheque or a bank account): every movement with a running balance. */
function accountStatement(db: Db, p: ReportParams): ExportTable {
  const { types, typeOf } = paymentTypes(db);
  const account = types.find((t) => t.id === p.accountId);
  if (!account) throw new Error('Pick an account.');
  interface Line {
    date: string;
    entry: string;
    number: string | null;
    details: string | null;
    inn: number;
    out: number;
    open: string | null;
  }
  const lines: Line[] = [];
  const entries = db
    .prepare(
      `SELECT t.id, t.txn_type AS type, t.txn_date AS date, t.ref_number AS number, t.payment_type_id AS pt,
              COALESCE(t.party_display_name, p.name, c.name) AS details, t.description AS note,
              CASE WHEN t.txn_type = 'expense' THEN t.total_paise ELSE t.paid_paise END AS amount
       FROM transactions t LEFT JOIN parties p ON p.id = t.party_id LEFT JOIN expense_categories c ON c.id = t.expense_category_id
       WHERE t.deleted_at IS NULL AND t.txn_type IN ('sale', 'payment_in', 'purchase_return', 'purchase', 'payment_out', 'sale_return', 'expense')
       ORDER BY t.txn_date, COALESCE(t.txn_time_seconds, 0), t.created_at`,
    )
    .all() as { id: string; type: string; date: string; number: string | null; pt: string | null; details: string | null; note: string | null; amount: number }[];
  for (const e of entries) {
    if (e.amount === 0 || typeOf(e.pt) !== account.id) continue;
    const isIn = MONEY_IN.has(e.type);
    const open = e.type === 'expense' ? `expense:${e.id}` : e.type === 'payment_in' || e.type === 'payment_out' ? null : `${e.type}:${e.id}`;
    lines.push({ date: e.date, entry: ENTRY_WORD[e.type] ?? e.type, number: e.number, details: e.details ?? e.note, inn: isIn ? e.amount : 0, out: isIn ? 0 : e.amount, open });
  }
  const moves = db
    .prepare(
      `SELECT m.move_type AS type, m.move_date AS date, m.amount_paise AS amount, m.from_type_id AS fromId, m.to_type_id AS toId, m.reason,
              ft.name AS fromName, tt.name AS toName
       FROM money_moves m LEFT JOIN payment_types ft ON ft.id = m.from_type_id LEFT JOIN payment_types tt ON tt.id = m.to_type_id
       WHERE m.deleted_at IS NULL AND (m.from_type_id = @a OR m.to_type_id = @a)`,
    )
    .all({ a: account.id }) as { type: string; date: string; amount: number; fromId: string | null; toId: string | null; reason: string | null; fromName: string | null; toName: string | null }[];
  for (const m of moves) {
    const isIn = m.toId === account.id;
    const entry = m.type === 'add' ? 'Added' : m.type === 'reduce' ? 'Taken out' : isIn ? `Transfer from ${m.fromName}` : `Transfer to ${m.toName}`;
    lines.push({ date: m.date, entry, number: null, details: m.reason, inn: isIn ? m.amount : 0, out: isIn ? 0 : m.amount, open: null });
  }
  lines.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let running = account.opening;
  const rows: Row[] = [];
  let opening = account.opening;
  for (const l of lines) {
    running += l.inn - l.out;
    if (p.from && l.date < p.from) {
      opening = running;
      continue;
    }
    if (p.to && l.date > p.to) break;
    rows.push({ date: l.date, entry: l.entry, number: l.number, details: l.details, inn: l.inn || null, out: l.out || null, balance: running, _open: l.open });
  }
  const closing = rows.length ? (rows[rows.length - 1].balance as number) : opening;
  return table(
    'bankStatement',
    p,
    [
      { key: 'date', header: 'Date', type: 'date', width: 12 },
      { key: 'entry', header: 'Entry', type: 'text', width: 22 },
      { key: 'number', header: 'No.', type: 'text', width: 9 },
      { key: 'details', header: 'Party / details', type: 'text', width: 28 },
      { key: 'inn', header: 'Money in', type: 'money', width: 14 },
      { key: 'out', header: 'Money out', type: 'money', width: 14 },
      { key: 'balance', header: 'Balance', type: 'money', width: 15 },
    ],
    [{ date: p.from, entry: 'Opening balance', balance: opening, _style: 'section' }, ...rows],
    {
      title: `Statement: ${account.name}${account.last4 ? ` (…${account.last4})` : ''}`,
      filters: [`Account: ${account.name}${account.last4 ? ` ending ${account.last4}` : ''}`],
      totals: { entry: 'Closing balance', inn: sum(rows, (r) => Number(r.inn ?? 0)), out: sum(rows, (r) => Number(r.out ?? 0)), balance: closing },
    },
  );
}

export interface ChequeRow {
  id: string;
  date: string;
  type: string;
  number: string | null;
  chequeNo: string | null;
  party: string;
  amount: number;
  direction: 'in' | 'out';
  status: 'open' | 'deposited' | 'cleared';
  statusDate: string | null;
  depositedTo: string | null;
}

/** Entries paid by cheque (any payment type of kind cheque), with their state. */
export function chequeRows(db: Db, p: { from?: string | null; to?: string | null; status?: string | null } = {}): ChequeRow[] {
  return (
    db
      .prepare(
        `SELECT t.id, t.txn_date AS date, t.txn_type AS type, t.ref_number AS number, t.payment_reference AS chequeNo,
                COALESCE(t.party_display_name, p.name, 'Walk-in') AS party, t.paid_paise AS amount,
                CASE WHEN t.txn_type IN ('sale', 'payment_in', 'purchase_return') THEN 'in' ELSE 'out' END AS direction,
                COALESCE(t.cheque_status, 'open') AS status, t.cheque_status_date AS statusDate,
                (SELECT tt.name FROM money_moves m JOIN payment_types tt ON tt.id = m.to_type_id
                 WHERE m.source_txn_id = t.id AND m.deleted_at IS NULL LIMIT 1) AS depositedTo
         FROM transactions t JOIN payment_types pt ON pt.id = t.payment_type_id LEFT JOIN parties p ON p.id = t.party_id
         WHERE t.deleted_at IS NULL AND pt.kind = 'cheque' AND t.paid_paise > 0
           AND t.txn_type IN ('sale', 'payment_in', 'purchase_return', 'purchase', 'payment_out', 'sale_return')
           AND (@from IS NULL OR t.txn_date >= @from) AND (@to IS NULL OR t.txn_date <= @to)
           AND (@status IS NULL OR COALESCE(t.cheque_status, 'open') = @status)
         ORDER BY (COALESCE(t.cheque_status, 'open') <> 'open'), t.txn_date DESC`,
      )
      .all({ from: p.from ?? null, to: p.to ?? null, status: p.status && p.status !== 'all' ? p.status : null }) as ChequeRow[]
  );
}

const CHEQUE_WORD = { open: 'Open', deposited: 'Deposited', cleared: 'Cleared' } as const;

function chequesTable(db: Db, p: ReportParams): ExportTable {
  const rows = chequeRows(db, { from: p.from, to: p.to, status: p.chequeFilter ?? 'all' });
  return table(
    'cheques',
    p,
    [
      { key: 'date', header: 'Date', type: 'date', width: 12 },
      { key: 'entry', header: 'Entry', type: 'text', width: 14 },
      { key: 'chequeNo', header: 'Cheque no.', type: 'text', width: 12 },
      { key: 'party', header: 'Party', type: 'text', width: 26 },
      { key: 'inn', header: 'Received', type: 'money', width: 14 },
      { key: 'out', header: 'Given', type: 'money', width: 14 },
      { key: 'status', header: 'Status', type: 'text', width: 12 },
      { key: 'statusDate', header: 'On', type: 'date', width: 12 },
      { key: 'depositedTo', header: 'Into', type: 'text', width: 14 },
    ],
    rows.map((r) => ({
      date: r.date,
      entry: ENTRY_WORD[r.type] ?? r.type,
      chequeNo: r.chequeNo ?? r.number,
      party: r.party,
      inn: r.direction === 'in' ? r.amount : null,
      out: r.direction === 'out' ? r.amount : null,
      status: CHEQUE_WORD[r.status],
      statusDate: r.statusDate,
      depositedTo: r.depositedTo,
    })),
    {
      landscape: true,
      totals: { party: `${rows.length} cheques`, inn: sum(rows.filter((r) => r.direction === 'in'), (r) => r.amount), out: sum(rows.filter((r) => r.direction === 'out'), (r) => r.amount) },
      notes: [`Open: ${rows.filter((r) => r.status === 'open').length}`],
    },
  );
}

// ------------------------------------------------------------ money owed

export interface OwedBill {
  billId: string | null;
  type: string;
  number: string | null;
  date: string;
  dueDate: string;
  /** what of this bill is still counted as owed */
  amount: number;
}

export interface PartyOwed {
  partyId: string;
  name: string;
  phone: string | null;
  balance: number;
  bills: OwedBill[];
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

/**
 * What each party owes (balance > 0), placed on its bills: payments clear the oldest bills first,
 * so the balance sits on the newest unpaid bills (sale bills and the opening balance), each up
 * to its balance as shown. A balance larger than all its bills (e.g. after money paid out to the
 * party) keeps the rest as one line dated today. The amounts add up to "You'll receive".
 */
export function partiesOwed(db: Db, today: string): PartyOwed[] {
  const parties = db
    .prepare(`SELECT id, name, phone, current_balance_paise AS balance FROM parties WHERE deleted_at IS NULL AND current_balance_paise > 0 ORDER BY name COLLATE NOCASE`)
    .all() as { id: string; name: string; phone: string | null; balance: number }[];
  const dues = db
    .prepare(
      `SELECT * FROM (
         SELECT t.id, t.party_id AS partyId, t.txn_type AS type, t.ref_number AS number, t.txn_date AS date,
                COALESCE(t.due_date, t.txn_date) AS dueDate, COALESCE(t.txn_time_seconds, 0) AS secs, t.created_at AS created,
                t.total_paise - t.paid_paise - ${'(SELECT COALESCE(SUM(pl.amount_paise), 0) FROM payment_links pl WHERE pl.bill_id = t.id AND pl.deleted_at IS NULL)'} AS due
         FROM transactions t
         WHERE t.deleted_at IS NULL AND t.party_id IS NOT NULL AND t.txn_type IN ('sale', 'party_opening_balance'))
       WHERE due > 0 ORDER BY date DESC, secs DESC, created DESC`,
    )
    .all() as { id: string; partyId: string; type: string; number: string | null; date: string; dueDate: string; due: number }[];
  const byParty = new Map<string, typeof dues>();
  for (const d of dues) {
    const list = byParty.get(d.partyId) ?? [];
    list.push(d);
    byParty.set(d.partyId, list);
  }
  return parties.map((p) => {
    let left = p.balance;
    const bills: OwedBill[] = [];
    for (const d of byParty.get(p.id) ?? []) {
      if (left <= 0) break;
      const amount = Math.min(left, d.due);
      bills.push({ billId: d.id, type: d.type, number: d.number, date: d.date, dueDate: d.dueDate, amount });
      left -= amount;
    }
    if (left > 0) bills.push({ billId: null, type: 'other', number: null, date: today, dueDate: today, amount: left });
    return { partyId: p.id, name: p.name, phone: p.phone, balance: p.balance, bills: bills.reverse() }; // oldest first
  });
}

/** Due today and overdue (due date before today), from what parties owe. */
export function dueSummary(db: Db, today: string) {
  const out = { dueToday: { count: 0, amountPaise: 0 }, overdue: { count: 0, amountPaise: 0, parties: 0 } };
  for (const p of partiesOwed(db, today)) {
    let late = false;
    for (const b of p.bills) {
      if (!b.billId) continue;
      if (b.dueDate === today) {
        out.dueToday.count++;
        out.dueToday.amountPaise += b.amount;
      } else if (b.dueDate < today) {
        out.overdue.count++;
        out.overdue.amountPaise += b.amount;
        late = true;
      }
    }
    if (late) out.overdue.parties++;
  }
  return out;
}

function ageing(db: Db, p: ReportParams): ExportTable {
  const today = p.today ?? isoDate();
  const rows = partiesOwed(db, today).map((o) => {
    const b = { b30: 0, b60: 0, b90: 0, bOld: 0 };
    for (const bill of o.bills) {
      const age = daysBetween(bill.date, today);
      if (age <= 30) b.b30 += bill.amount;
      else if (age <= 60) b.b60 += bill.amount;
      else if (age <= 90) b.b90 += bill.amount;
      else b.bOld += bill.amount;
    }
    return { party: o.name, phone: o.phone, oldest: o.bills[0]?.date ?? null, ...b, total: o.balance, _open: `party:${o.partyId}` };
  });
  rows.sort((a, b) => b.bOld - a.bOld || b.b90 - a.b90 || b.total - a.total);
  return table(
    'ageing',
    { from: null, to: null },
    [
      { key: 'party', header: 'Party', type: 'text', width: 28 },
      { key: 'phone', header: 'Phone', type: 'text', width: 14 },
      { key: 'oldest', header: 'Oldest unpaid', type: 'date', width: 12 },
      { key: 'b30', header: '0–30 days', type: 'money', width: 14 },
      { key: 'b60', header: '31–60 days', type: 'money', width: 14 },
      { key: 'b90', header: '61–90 days', type: 'money', width: 14 },
      { key: 'bOld', header: 'Over 90 days', type: 'money', width: 15 },
      { key: 'total', header: 'Total', type: 'money', width: 15 },
    ],
    rows,
    {
      landscape: true,
      rangeText: `As of ${formatDate(today)}`,
      rangeName: `as of ${today}`,
      totals: { party: `${rows.length} parties`, b30: sum(rows, (r) => r.b30), b60: sum(rows, (r) => r.b60), b90: sum(rows, (r) => r.b90), bOld: sum(rows, (r) => r.bOld), total: sum(rows, (r) => r.total) },
      notes: ['Age from the bill date. Each balance sits on the party\'s newest unpaid bills (payments clear the oldest first).'],
    },
  );
}

function dueList(db: Db, p: ReportParams): ExportTable {
  const today = p.today ?? isoDate();
  const filter = p.dueFilter ?? 'overdue';
  const rows: Row[] = [];
  for (const o of partiesOwed(db, today)) {
    for (const b of o.bills) {
      if (!b.billId) continue;
      const late = b.dueDate < today;
      const isToday = b.dueDate === today;
      if ((filter === 'overdue' && !late) || (filter === 'today' && !isToday) || (filter === 'both' && !late && !isToday)) continue;
      rows.push({
        party: o.name,
        phone: o.phone,
        number: b.type === 'party_opening_balance' ? 'Opening balance' : b.number,
        date: b.date,
        dueDate: b.dueDate,
        days: Math.max(0, daysBetween(b.dueDate, today)),
        amount: b.amount,
        _open: b.type === 'sale' ? `sale:${b.billId}` : `party:${o.partyId}`,
      });
    }
  }
  rows.sort((a, b) => Number(b.days) - Number(a.days));
  const title = filter === 'today' ? 'Due today' : filter === 'overdue' ? 'Overdue' : 'Due today and overdue';
  return table(
    'dueList',
    { from: null, to: null },
    [
      { key: 'party', header: 'Party', type: 'text', width: 28 },
      { key: 'phone', header: 'Phone', type: 'text', width: 14 },
      { key: 'number', header: 'Bill no.', type: 'text', width: 12 },
      { key: 'date', header: 'Bill date', type: 'date', width: 12 },
      { key: 'dueDate', header: 'Due date', type: 'date', width: 12 },
      { key: 'days', header: 'Days late', type: 'number', width: 10 },
      { key: 'amount', header: 'Still owed', type: 'money', width: 15 },
    ],
    rows,
    { title, rangeText: `As of ${formatDate(today)}`, rangeName: `${title.toLowerCase()} ${today}`, totals: { party: `${rows.length} bills`, amount: sum(rows, (r) => Number(r.amount)) } },
  );
}

// ------------------------------------------------------------- smart lists

function bestSellers(db: Db, p: ReportParams): ExportTable {
  const by = new Map<string, { item: string; unit: string | null; qty: number; amount: number; bills: Set<string>; _open: string | null }>();
  for (const l of billLines(db, 'sale', p)) {
    const k = l.itemId ?? l.itemName;
    const g = by.get(k) ?? { item: l.itemName, unit: l.unitShort, qty: 0, amount: 0, bills: new Set<string>(), _open: l.itemId ? `item:${l.itemId}` : null };
    g.qty += l.baseQty;
    g.amount += l.net;
    g.bills.add(l.billId);
    by.set(k, g);
  }
  const sortBy = p.bestSort === 'quantity' ? 'qty' : 'amount';
  const total = sum([...by.values()], (g) => g.amount);
  const rows = [...by.values()]
    .sort((a, b) => b[sortBy] - a[sortBy] || b.amount - a.amount)
    .map((g, i) => ({ rank: i + 1, item: g.item, unit: g.unit, qty: g.qty, amount: g.amount, bills: g.bills.size, share: pct(g.amount, total), _open: g._open }));
  return table(
    'bestSellers',
    p,
    [
      { key: 'rank', header: 'Rank', type: 'number', width: 6 },
      { key: 'item', header: 'Item', type: 'text', width: 30 },
      { key: 'unit', header: 'Unit', type: 'text', width: 7 },
      { key: 'qty', header: 'Quantity sold', type: 'qty', width: 13 },
      { key: 'amount', header: 'Sales', type: 'money', width: 15 },
      { key: 'bills', header: 'Bills', type: 'number', width: 8 },
      { key: 'share', header: 'Share of sales', type: 'percent', width: 12 },
    ],
    rows,
    {
      filters: [p.bestSort === 'quantity' ? 'By quantity' : 'By amount'],
      totals: { item: `${rows.length} items`, amount: total, bills: new Set([...by.values()].flatMap((g) => [...g.bills])).size },
      notes: ["Sales include each bill's discount, shared over its lines"],
    },
  );
}

function slowMovers(db: Db, p: ReportParams): ExportTable {
  const today = p.today ?? isoDate();
  const days = p.days && p.days > 0 ? Math.floor(p.days) : 60;
  const since = addDays(today, -days);
  const rows = (
    db
      .prepare(
        `SELECT i.id, i.name, u.short_name AS unit, i.stock_qty_milli AS stock, i.purchase_price_paise AS price,
                (SELECT MAX(t.txn_date) FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
                 WHERE l.item_id = i.id AND l.deleted_at IS NULL AND t.deleted_at IS NULL AND t.txn_type = 'sale') AS lastSold
         FROM items i LEFT JOIN units u ON u.id = i.base_unit_id
         WHERE i.deleted_at IS NULL AND i.stock_qty_milli > 0`,
      )
      .all() as { id: string; name: string; unit: string | null; stock: number; price: number; lastSold: string | null }[]
  )
    .filter((r) => !r.lastSold || r.lastSold <= since)
    .map((r) => ({
      item: r.name,
      unit: r.unit,
      lastSold: r.lastSold,
      daysSince: r.lastSold ? daysBetween(r.lastSold, today) : null,
      stock: r.stock,
      value: Math.round((r.stock * r.price) / 1000),
      _open: `item:${r.id}`,
    }))
    .sort((a, b) => (b.daysSince ?? 1e9) - (a.daysSince ?? 1e9) || b.value - a.value);
  return table(
    'slowMovers',
    { from: null, to: null },
    [
      { key: 'item', header: 'Item', type: 'text', width: 30 },
      { key: 'unit', header: 'Unit', type: 'text', width: 7 },
      { key: 'lastSold', header: 'Last sold', type: 'date', width: 12 },
      { key: 'daysSince', header: 'Days without sale', type: 'number', width: 12 },
      { key: 'stock', header: 'Stock', type: 'qty', width: 11 },
      { key: 'value', header: 'Stock value', type: 'money', width: 15 },
    ],
    rows.map((r) => ({ ...r, lastSold: r.lastSold ?? 'Never' })),
    {
      rangeText: `No sale in ${days} days (as of ${formatDate(today)})`,
      rangeName: `no sale in ${days} days`,
      totals: { item: `${rows.length} items`, value: sum(rows, (r) => r.value) },
      notes: ['Only items in stock. Stock value at purchase price.'],
    },
  );
}

function reorderList(db: Db): ExportTable {
  const last = db.prepare(
    `SELECT l.price_paise AS price, uc.rate, t.txn_date AS date, p.name AS supplier, p.phone
     FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
     LEFT JOIN parties p ON p.id = t.party_id LEFT JOIN unit_conversions uc ON uc.id = l.unit_conversion_id
     WHERE l.item_id = ? AND l.deleted_at IS NULL AND t.deleted_at IS NULL AND t.txn_type = 'purchase'
     ORDER BY t.txn_date DESC, COALESCE(t.txn_time_seconds, 0) DESC, t.created_at DESC LIMIT 1`,
  );
  const rows = listItems(db, { lowOnly: true }).map((i) => {
    const lp = last.get(i.id) as { price: number; rate: number | null; date: string; supplier: string | null; phone: string | null } | undefined;
    return {
      item: i.name,
      unit: i.unitShort,
      stock: i.stockMilli,
      min: i.minStockMilli,
      short: i.minStockMilli - i.stockMilli,
      lastPrice: lp ? Math.round(lp.rate ? lp.price * lp.rate : lp.price) : i.purchasePricePaise,
      lastDate: lp?.date ?? null,
      supplier: lp?.supplier ?? null,
      phone: lp?.phone ?? null,
      _open: `item:${i.id}`,
    };
  });
  rows.sort((a, b) => (a.supplier ?? '~').localeCompare(b.supplier ?? '~') || b.short - a.short);
  return table(
    'reorder',
    { from: null, to: null },
    [
      { key: 'item', header: 'Item', type: 'text', width: 28 },
      { key: 'unit', header: 'Unit', type: 'text', width: 7 },
      { key: 'stock', header: 'Stock', type: 'qty', width: 10 },
      { key: 'min', header: 'Minimum', type: 'qty', width: 10 },
      { key: 'short', header: 'Short by', type: 'qty', width: 10 },
      { key: 'lastPrice', header: 'Last purchase price', type: 'money', width: 15 },
      { key: 'lastDate', header: 'Last bought', type: 'date', width: 12 },
      { key: 'supplier', header: 'Last supplier', type: 'text', width: 24 },
      { key: 'phone', header: 'Phone', type: 'text', width: 14 },
    ],
    rows,
    {
      landscape: true,
      rangeText: 'Today',
      rangeName: 'today',
      totals: { item: `${rows.length} items` },
      notes: ['Stock at or below the minimum. Grouped by the last supplier, so each supplier can be called once. No purchase yet: the item purchase price.'],
    },
  );
}
