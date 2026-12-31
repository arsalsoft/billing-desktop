import type { PartyDetail, PartyItemTotal, PartyOption, PartyRow, PartyStatement, PartyTotals, StatementRow } from '../../shared/api-types';
import { balanceEffectSql } from '../ledger';
import type { Db } from '../open';
import { likeArg } from './common';
import { itemsOf } from './entry-items';

const OPTION_COLS = `p.id, p.name, p.phone, p.current_balance_paise AS balancePaise,
  (SELECT days FROM payment_terms pt WHERE pt.id = p.payment_term_id) AS paymentTermDays,
  CASE WHEN p.credit_limit_enabled = 1 THEN p.credit_limit_paise END AS creditLimitPaise`;

/** Party search for the bill screens: name or phone, best matches first. Every match, so the whole list can be scrolled. */
export function searchParties(db: Db, text: string, limit = 2000): PartyOption[] {
  const t = text.trim();
  return db
    .prepare(
      `SELECT ${OPTION_COLS} FROM parties p
       WHERE p.deleted_at IS NULL AND (p.name LIKE @like ESCAPE '\\' OR p.phone LIKE @like ESCAPE '\\')
       ORDER BY (p.name LIKE @prefix ESCAPE '\\') DESC, p.name COLLATE NOCASE
       LIMIT @limit`,
    )
    .all({ like: likeArg(t), prefix: likeArg(t).slice(1), limit }) as PartyOption[];
}

export function getPartyOption(db: Db, id: string): PartyOption | undefined {
  return db.prepare(`SELECT ${OPTION_COLS} FROM parties p WHERE p.id = ?`).get(id) as PartyOption | undefined;
}

export function listParties(db: Db, opts: { search?: string; sort?: 'balance' | 'name' } = {}): PartyRow[] {
  const order = opts.sort === 'name' ? 'p.name COLLATE NOCASE' : 'p.current_balance_paise DESC, p.name COLLATE NOCASE';
  return db
    .prepare(
      `SELECT ${OPTION_COLS}, p.party_type AS partyType,
         (SELECT MAX(t.txn_date) FROM transactions t WHERE t.party_id = p.id AND t.txn_type = 'sale' AND t.deleted_at IS NULL) AS lastBillDate
       FROM parties p
       WHERE p.deleted_at IS NULL AND (@like IS NULL OR p.name LIKE @like ESCAPE '\\' OR p.phone LIKE @like ESCAPE '\\')
       ORDER BY ${order}`,
    )
    .all({ like: opts.search?.trim() ? likeArg(opts.search.trim()) : null }) as PartyRow[];
}

export function getParty(db: Db, id: string): PartyDetail | undefined {
  const p = db.prepare(`SELECT * FROM parties WHERE id = ?`).get(id) as Record<string, any> | undefined;
  if (!p) return undefined;
  const opening = db
    .prepare(
      `SELECT balance_paise, txn_date FROM transactions
       WHERE party_id = ? AND txn_type = 'party_opening_balance' AND deleted_at IS NULL
       ORDER BY txn_date LIMIT 1`,
    )
    .get(id) as { balance_paise: number; txn_date: string } | undefined;
  const rates = db
    .prepare(
      `SELECT r.item_id AS itemId, i.name AS itemName, r.sale_price_paise AS salePricePaise
       FROM party_item_rates r JOIN items i ON i.id = r.item_id
       WHERE r.party_id = ? AND r.deleted_at IS NULL AND r.sale_price_paise IS NOT NULL
       ORDER BY i.name COLLATE NOCASE`,
    )
    .all(id) as PartyDetail['rates'];
  return {
    id: p.id,
    version: p.version,
    name: p.name,
    phone: p.phone,
    address: p.address,
    partyType: p.party_type,
    paymentTermId: p.payment_term_id,
    openingBalancePaise: p.opening_balance_paise,
    openingBalanceDate: opening?.txn_date ?? null,
    balancePaise: p.current_balance_paise,
    creditLimitPaise: p.credit_limit_enabled === 1 ? p.credit_limit_paise : null,
    deleted: p.deleted_at !== null,
    rates,
  };
}

/** Special sale price of an item for a party, or null. */
export function partyRate(db: Db, partyId: string, itemId: string): number | null {
  const r = db
    .prepare(
      `SELECT sale_price_paise FROM party_item_rates
       WHERE party_id = ? AND item_id = ? AND deleted_at IS NULL AND sale_price_paise IS NOT NULL
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(partyId, itemId) as { sale_price_paise: number } | undefined;
  return r ? r.sale_price_paise : null;
}

/** All special rates of a party as itemId -> price (for the sale screen). */
export function partyRates(db: Db, partyId: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of db
    .prepare(
      `SELECT item_id, sale_price_paise FROM party_item_rates
       WHERE party_id = ? AND deleted_at IS NULL AND sale_price_paise IS NOT NULL ORDER BY updated_at`,
    )
    .all(partyId) as { item_id: string; sale_price_paise: number }[]) {
    out[r.item_id] = r.sale_price_paise;
  }
  return out;
}

/** What the party bought from and sold to the shop in the range, per item (returns taken off). */
function partyItems(db: Db, partyId: string, from: string, to: string): PartyItemTotal[] {
  const sign = `CASE WHEN t.txn_type IN ('sale_return', 'purchase_return') THEN -1 ELSE 1 END`;
  return db
    .prepare(
      `SELECT CASE WHEN t.txn_type IN ('sale', 'sale_return') THEN 'sold' ELSE 'bought' END AS side, l.item_id AS itemId,
              COALESCE(i.name, l.description, '') AS name, u.short_name AS unitShort,
              SUM((${sign}) * (l.quantity_milli + l.free_quantity_milli)) AS quantityMilli, SUM((${sign}) * l.total_paise) AS totalPaise,
              COUNT(DISTINCT CASE WHEN t.txn_type IN ('sale', 'purchase') THEN t.id END) AS bills, MAX(t.txn_date) AS lastDate
       FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
       LEFT JOIN items i ON i.id = l.item_id LEFT JOIN units u ON u.id = COALESCE(l.unit_id, i.base_unit_id)
       WHERE t.party_id = ? AND t.deleted_at IS NULL AND l.deleted_at IS NULL AND t.txn_date BETWEEN ? AND ?
         AND t.txn_type IN ('sale', 'sale_return', 'purchase', 'purchase_return')
       GROUP BY side, COALESCE(l.item_id, l.description), u.id ORDER BY side DESC, totalPaise DESC, name COLLATE NOCASE`,
    )
    .all(partyId, from, to) as PartyItemTotal[];
}

const MONEY_IN = new Set(['sale', 'payment_in', 'purchase_return']);
const MONEY_OUT = new Set(['purchase', 'payment_out', 'sale_return']);

function partyTotals(rows: StatementRow[]): PartyTotals {
  const of = (type: string) => {
    const list = rows.filter((r) => r.txnType === type);
    return { count: list.length, totalPaise: list.reduce((a, r) => a + r.totalPaise, 0) };
  };
  const paid = (types: Set<string>) => rows.reduce((a, r) => a + (types.has(r.txnType) ? r.paidPaise : 0), 0);
  return {
    sales: of('sale'),
    saleReturns: of('sale_return'),
    purchases: of('purchase'),
    purchaseReturns: of('purchase_return'),
    receivedPaise: paid(MONEY_IN),
    paidPaise: paid(MONEY_OUT),
  };
}

/**
 * The party's whole record between two dates: every bill (with its items), return and payment
 * with a running balance, the totals, and what was bought per item.
 */
export function partyStatement(db: Db, partyId: string, from: string, to: string): PartyStatement | undefined {
  const p = db.prepare(`SELECT id, name, phone, deleted_at FROM parties WHERE id = ?`).get(partyId) as
    | { id: string; name: string; phone: string | null; deleted_at: string | null }
    | undefined;
  if (!p) return undefined;
  const opening = (
    db
      .prepare(
        `SELECT COALESCE(SUM(${balanceEffectSql('t')}), 0) AS b FROM transactions t
         WHERE t.party_id = ? AND t.deleted_at IS NULL AND t.txn_date < ?`,
      )
      .get(partyId, from) as { b: number }
  ).b;
  const raw = db
    .prepare(
      `SELECT t.id, t.txn_type AS txnType, t.txn_date AS date, t.txn_time_seconds AS timeSeconds, t.ref_number AS refNumber, t.description,
              t.total_paise AS totalPaise, t.paid_paise AS paidPaise, ${balanceEffectSql('t')} AS effectPaise, pt.name AS paymentType
       FROM transactions t LEFT JOIN payment_types pt ON pt.id = t.payment_type_id
       WHERE t.party_id = ? AND t.deleted_at IS NULL AND t.txn_date BETWEEN ? AND ?
       ORDER BY t.txn_date, t.txn_time_seconds, t.created_at, t.rowid`,
    )
    .all(partyId, from, to) as Omit<StatementRow, 'runningPaise' | 'items'>[];
  const items = itemsOf(db, raw.map((r) => r.id));
  let running = opening;
  const rows: StatementRow[] = raw.map((r) => {
    running += r.effectPaise;
    return { ...r, runningPaise: running, items: items.get(r.id) ?? [] };
  });
  return {
    party: { id: p.id, name: p.name, phone: p.phone, deleted: p.deleted_at !== null },
    from,
    to,
    openingPaise: opening,
    rows,
    closingPaise: running,
    totals: partyTotals(rows),
    items: partyItems(db, partyId, from, to),
  };
}
