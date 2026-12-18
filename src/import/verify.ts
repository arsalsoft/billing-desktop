import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { computeItemStock, computePartyBalance } from '../db/ledger';
import type { Db } from '../db/open';
import { toMilli, toPaise } from '../db/units';
import { LEGACY_NAME_PARTY, legacyRows, openLegacySource } from './legacy-source';

export interface VerifyResult {
  checks: { name: string; compared: number; differences: number }[];
  differences: string[];
  /** Per legacy transaction type: count and amounts, in paise. */
  typeTotals: { legacyType: number; ourType: string | null; count: number; totalPaise: number; paidPaise: number; balancePaise: number }[];
}

/** Compares the source file with an imported database. Both are opened read only. */
export function verifyImport(sourcePath: string, targetPath: string): VerifyResult {
  if (!existsSync(targetPath)) throw new Error(`imported database not found: ${targetPath}`);
  const src = openLegacySource(sourcePath);
  const db = new Database(targetPath, { readonly: true, fileMustExist: true });
  try {
    return runVerify(src, db);
  } finally {
    src.close();
    db.close();
  }
}

const rupees = (paise: number) => (paise / 100).toFixed(2);

export function runVerify(src: Db, db: Db): VerifyResult {
  const differences: string[] = [];
  const checks: VerifyResult['checks'] = [];
  const check = (name: string) => {
    const c = { name, compared: 0, differences: 0 };
    checks.push(c);
    return (ok: boolean, message: string) => {
      c.compared++;
      if (!ok) {
        c.differences++;
        differences.push(`${name}: ${message}`);
      }
    };
  };

  // ------------------------------------- transactions: count and sums per type
  type Agg = { count: number; total: number; paid: number; balance: number };
  const empty = (): Agg => ({ count: 0, total: 0, paid: 0, balance: 0 });
  const source = new Map<number, Agg>();
  for (const t of legacyRows(src, 'kb_transactions', 'txn_id')) {
    const a = source.get(t.txn_type) ?? empty();
    const paid = toPaise(t.txn_cash_amount);
    const balance = toPaise(t.txn_balance_amount);
    a.count++;
    a.paid += paid;
    a.balance += balance;
    a.total += paid + balance;
    source.set(t.txn_type, a);
  }
  const ours = new Map<number, Agg & { type: string }>();
  for (const r of db
    .prepare(
      `SELECT legacy_type, MIN(txn_type) AS type, COUNT(*) AS count, SUM(total_paise) AS total,
              SUM(paid_paise) AS paid, SUM(balance_paise) AS balance
       FROM transactions WHERE deleted_at IS NULL GROUP BY legacy_type`,
    )
    .all() as (Agg & { legacy_type: number; type: string })[]) {
    ours.set(r.legacy_type, r);
  }
  const countCheck = check('transaction count per type');
  const sumCheck = check('transaction amount per type');
  const typeTotals: VerifyResult['typeTotals'] = [];
  for (const type of [...new Set([...source.keys(), ...ours.keys()])].sort((a, b) => a - b)) {
    const s = source.get(type) ?? empty();
    const o = ours.get(type) ?? { ...empty(), type: null as unknown as string };
    typeTotals.push({ legacyType: type, ourType: o.type, count: o.count, totalPaise: o.total, paidPaise: o.paid, balancePaise: o.balance });
    countCheck(s.count === o.count, `type ${type}: source ${s.count}, imported ${o.count}`);
    for (const k of ['total', 'paid', 'balance'] as const) {
      sumCheck(s[k] === o[k], `type ${type} ${k}: source ${rupees(s[k])}, imported ${rupees(o[k])}`);
    }
  }

  // ------------------------------------------------------- line items per type
  const lineCheck = check('line items per type');
  const srcLines = src
    .prepare(
      `SELECT t.txn_type AS type, l.quantity AS q, l.lineitem_free_quantity AS fq, l.total_amount AS amt
       FROM kb_lineitems l JOIN kb_transactions t ON t.txn_id = l.lineitem_txn_id`,
    )
    .all() as { type: number; q: number; fq: number; amt: number }[];
  const srcLineAgg = new Map<number, { n: number; qty: number; amt: number }>();
  for (const l of srcLines) {
    const a = srcLineAgg.get(l.type) ?? { n: 0, qty: 0, amt: 0 };
    a.n++;
    a.qty += toMilli(l.q) + toMilli(l.fq);
    a.amt += toPaise(l.amt);
    srcLineAgg.set(l.type, a);
  }
  const ourLineAgg = new Map(
    (
      db
        .prepare(
          `SELECT t.legacy_type AS type, COUNT(*) AS n, SUM(l.quantity_milli + l.free_quantity_milli) AS qty, SUM(l.total_paise) AS amt
           FROM transaction_lines l JOIN transactions t ON t.id = l.transaction_id
           WHERE l.deleted_at IS NULL AND t.deleted_at IS NULL GROUP BY t.legacy_type`,
        )
        .all() as { type: number; n: number; qty: number; amt: number }[]
    ).map((r) => [r.type, r]),
  );
  for (const type of new Set([...srcLineAgg.keys(), ...ourLineAgg.keys()])) {
    const s = srcLineAgg.get(type) ?? { n: 0, qty: 0, amt: 0 };
    const o = ourLineAgg.get(type) ?? { n: 0, qty: 0, amt: 0 };
    lineCheck(s.n === o.n && s.qty === o.qty && s.amt === o.amt,
      `type ${type}: source ${s.n} lines / qty ${s.qty / 1000} / ${rupees(s.amt)}, imported ${o.n} / ${o.qty / 1000} / ${rupees(o.amt)}`);
  }

  // ------------------------------------------------------------ party balances
  const partyCheck = check('party balance');
  const partyByLegacy = new Map(
    (db.prepare('SELECT id, legacy_id, current_balance_paise FROM parties WHERE deleted_at IS NULL').all() as {
      id: string;
      legacy_id: number;
      current_balance_paise: number;
    }[]).map((p) => [p.legacy_id, p]),
  );
  for (const n of legacyRows(src, 'kb_names', 'name_id')) {
    if (n.name_type !== LEGACY_NAME_PARTY) continue;
    const p = partyByLegacy.get(n.name_id);
    if (!p) {
      partyCheck(false, `legacy party ${n.name_id} not imported`);
      continue;
    }
    const expected = toPaise(n.amount);
    const computed = computePartyBalance(db, p.id);
    partyCheck(
      expected === computed && expected === p.current_balance_paise,
      `legacy party ${n.name_id}: source ${rupees(expected)}, our formula ${rupees(computed)}, stored ${rupees(p.current_balance_paise)}`,
    );
  }

  // ---------------------------------------------------------------- item stock
  const stockCheck = check('item stock');
  const itemByLegacy = new Map(
    (db.prepare('SELECT id, legacy_id, stock_qty_milli FROM items WHERE deleted_at IS NULL').all() as {
      id: string;
      legacy_id: number;
      stock_qty_milli: number;
    }[]).map((i) => [i.legacy_id, i]),
  );
  for (const it of legacyRows(src, 'kb_items', 'item_id')) {
    const i = itemByLegacy.get(it.item_id);
    if (!i) {
      stockCheck(false, `legacy item ${it.item_id} not imported`);
      continue;
    }
    const expected = toMilli(it.item_stock_quantity);
    const computed = computeItemStock(db, i.id);
    stockCheck(
      expected === computed && expected === i.stock_qty_milli,
      `legacy item ${it.item_id}: source ${expected / 1000}, our formula ${computed / 1000}, stored ${i.stock_qty_milli / 1000}`,
    );
  }

  return { checks, differences, typeTotals };
}

export function formatVerify(r: VerifyResult): string {
  const lines = ['Import check', ''];
  lines.push('Legacy type  Our type                 Count          Total           Paid        Balance');
  for (const t of r.typeTotals) {
    lines.push(
      `${String(t.legacyType).padEnd(12)} ${(t.ourType ?? '-').padEnd(22)} ${String(t.count).padStart(7)} ${rupees(t.totalPaise).padStart(14)} ${rupees(t.paidPaise).padStart(14)} ${rupees(t.balancePaise).padStart(14)}`,
    );
  }
  lines.push('');
  for (const c of r.checks) lines.push(`${c.name.padEnd(30)} compared ${String(c.compared).padStart(5)}, differences ${c.differences}`);
  lines.push('');
  if (r.differences.length === 0) lines.push('No differences.');
  else {
    lines.push(`Differences: ${r.differences.length}`);
    for (const d of r.differences) lines.push(`  ${d}`);
  }
  return lines.join('\n');
}
