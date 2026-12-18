import type { PartyDetail, PartyOption, PartyRow, PartyStatement, StatementRow } from '../../shared/api-types';
import { balanceEffectSql } from '../ledger';
import type { Db } from '../open';
import { likeArg } from './common';

const OPTION_COLS = `p.id, p.name, p.phone, p.current_balance_paise AS balancePaise,
  (SELECT days FROM payment_terms pt WHERE pt.id = p.payment_term_id) AS paymentTermDays,
  CASE WHEN p.credit_limit_enabled = 1 THEN p.credit_limit_paise END AS creditLimitPaise`;

/** Party search for the bill screens: name or phone, best matches first. */
export function searchParties(db: Db, text: string, limit = 20): PartyOption[] {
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

/** Bills and payments of a party between two dates, with a running balance. */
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
      `SELECT t.id, t.txn_type AS txnType, t.txn_date AS date, t.ref_number AS refNumber, t.description,
              t.total_paise AS totalPaise, ${balanceEffectSql('t')} AS effectPaise
       FROM transactions t
       WHERE t.party_id = ? AND t.deleted_at IS NULL AND t.txn_date BETWEEN ? AND ?
       ORDER BY t.txn_date, t.txn_time_seconds, t.created_at, t.rowid`,
    )
    .all(partyId, from, to) as Omit<StatementRow, 'runningPaise'>[];
  let running = opening;
  const rows = raw.map((r) => {
    running += r.effectPaise;
    return { ...r, runningPaise: running };
  });
  return {
    party: { id: p.id, name: p.name, phone: p.phone, deleted: p.deleted_at !== null },
    from,
    to,
    openingPaise: opening,
    rows,
    closingPaise: running,
  };
}
