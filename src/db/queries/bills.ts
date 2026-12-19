import type { BillDetail, BillFilter, BillList, BillRow, LinkDetail, PaymentDetail, UnpaidBill } from '../../shared/api-types';
import type { Db } from '../open';
import { allocatedSql, billStatus, linkedSql, partyNameSql } from './common';

/** Amount still due on bill t: total - paid on the bill - linked payments. */
export const dueSql = (t = 't') => `(${t}.total_paise - ${t}.paid_paise - ${linkedSql(t)})`;

export function linksOfBill(db: Db, billId: string): LinkDetail[] {
  return db
    .prepare(
      `SELECT pl.id, pl.payment_id AS paymentId, pl.bill_id AS billId, pay.ref_number AS refNumber,
              pay.txn_date AS date, pl.amount_paise AS amountPaise
       FROM payment_links pl JOIN transactions pay ON pay.id = pl.payment_id
       WHERE pl.bill_id = ? AND pl.deleted_at IS NULL ORDER BY pay.txn_date, pl.created_at`,
    )
    .all(billId) as LinkDetail[];
}

export function linksOfPayment(db: Db, paymentId: string): LinkDetail[] {
  return db
    .prepare(
      `SELECT pl.id, pl.payment_id AS paymentId, pl.bill_id AS billId, b.ref_number AS refNumber,
              b.txn_date AS date, pl.amount_paise AS amountPaise
       FROM payment_links pl JOIN transactions b ON b.id = pl.bill_id
       WHERE pl.payment_id = ? AND pl.deleted_at IS NULL ORDER BY b.txn_date, pl.created_at`,
    )
    .all(paymentId) as LinkDetail[];
}

export function getBill(db: Db, id: string): BillDetail | undefined {
  const t = db
    .prepare(
      `SELECT t.*, ${linkedSql('t')} AS linked, p.name AS party_name, p.deleted_at AS party_deleted,
              src.ref_number AS source_ref, conv.ref_number AS converted_ref
       FROM transactions t LEFT JOIN parties p ON p.id = t.party_id
       LEFT JOIN transactions src ON src.id = t.source_txn_id LEFT JOIN transactions conv ON conv.id = t.converted_to_id
       WHERE t.id = ?`,
    )
    .get(id) as Record<string, any> | undefined;
  if (!t) return undefined;
  const lines = db
    .prepare(
      `SELECT l.id, l.item_id AS itemId, COALESCE(i.name, l.description, '(item)') AS itemName,
              (i.deleted_at IS NOT NULL) AS itemDeleted, l.quantity_milli AS quantityMilli,
              l.unit_id AS unitId, u.short_name AS unitShort, l.price_paise AS pricePaise, l.total_paise AS totalPaise
       FROM transaction_lines l LEFT JOIN items i ON i.id = l.item_id LEFT JOIN units u ON u.id = l.unit_id
       WHERE l.transaction_id = @id
         AND (l.deleted_at IS NULL OR (@deletedAt IS NOT NULL AND l.deleted_at >= @deletedAt))
       ORDER BY l.line_no`,
    )
    .all({ id, deletedAt: t.deleted_at }) as (Omit<BillDetail['lines'][number], 'itemDeleted'> & {
    itemDeleted: number;
  })[];
  const due = t.total_paise - t.paid_paise - t.linked;
  return {
    id: t.id,
    version: t.version,
    txnType: t.txn_type,
    sourceId: t.source_txn_id ?? null,
    sourceRef: t.source_ref ?? null,
    docStatus: t.doc_status ?? null,
    convertedToId: t.converted_to_id ?? null,
    convertedToRef: t.converted_ref ?? null,
    refNumber: t.ref_number,
    partyId: t.party_id,
    partyName: t.party_display_name ?? t.party_name ?? 'Walk-in',
    partyDeleted: t.party_deleted !== null && t.party_deleted !== undefined,
    walkInName: t.party_display_name,
    txnDate: t.txn_date,
    txnTimeSeconds: t.txn_time_seconds,
    dueDate: t.due_date,
    description: t.description,
    paymentTypeId: t.payment_type_id,
    reference: t.payment_reference ?? null,
    lines: lines.map((l) => ({ ...l, itemDeleted: l.itemDeleted === 1 })),
    subtotalPaise: lines.reduce((a, l) => a + l.totalPaise, 0),
    discountPctMilli: t.discount_pct_milli,
    discountPaise: t.discount_paise,
    roundOffPaise: t.round_off_paise,
    totalPaise: t.total_paise,
    paidPaise: t.paid_paise,
    linkedPaise: t.linked,
    duePaise: due,
    status: billStatus(t.total_paise, due),
    deleted: t.deleted_at !== null,
    links: linksOfBill(db, id),
  };
}

export function getPayment(db: Db, id: string): PaymentDetail | undefined {
  const t = db
    .prepare(`SELECT t.*, p.name AS party_name FROM transactions t LEFT JOIN parties p ON p.id = t.party_id WHERE t.id = ?`)
    .get(id) as Record<string, any> | undefined;
  if (!t || (t.txn_type !== 'payment_in' && t.txn_type !== 'payment_out')) return undefined;
  return {
    id: t.id,
    version: t.version,
    kind: t.txn_type === 'payment_in' ? 'in' : 'out',
    refNumber: t.ref_number,
    partyId: t.party_id,
    partyName: t.party_name ?? '',
    amountPaise: t.paid_paise,
    paymentTypeId: t.payment_type_id,
    reference: t.payment_reference ?? null,
    txnDate: t.txn_date,
    txnTimeSeconds: t.txn_time_seconds,
    description: t.description,
    deleted: t.deleted_at !== null,
    links: linksOfPayment(db, id),
  };
}

/** Bills of a party with money still due, oldest first (for linking a payment). */
export function unpaidBills(db: Db, partyId: string, kind: 'in' | 'out', exceptPaymentId?: string): UnpaidBill[] {
  // When editing a payment, its own current links count as not yet applied.
  const billType = kind === 'in' ? 'sale' : 'purchase';
  return db
    .prepare(
      `SELECT * FROM (
         SELECT t.id, t.ref_number AS refNumber, t.txn_date AS txnDate, t.total_paise AS totalPaise,
                t.total_paise - t.paid_paise - (SELECT COALESCE(SUM(pl.amount_paise), 0) FROM payment_links pl
                  WHERE pl.bill_id = t.id AND pl.deleted_at IS NULL AND pl.payment_id IS NOT @except) AS duePaise,
                t.txn_time_seconds AS secs, t.created_at
         FROM transactions t
         WHERE t.party_id = @party AND t.txn_type = @type AND t.deleted_at IS NULL)
       WHERE duePaise > 0 ORDER BY txnDate, secs, created_at`,
    )
    .all({ party: partyId, type: billType, except: exceptPaymentId ?? null })
    .map(({ secs: _s, created_at: _c, ...r }: any) => r) as UnpaidBill[];
}

export function listBills(db: Db, f: BillFilter): BillList {
  const isPayment = f.txnType === 'payment_in' || f.txnType === 'payment_out';
  // For bills: received = paid on the bill + linked payments. For payments: the amount.
  const received = isPayment ? 't.paid_paise' : `(t.paid_paise + ${linkedSql('t')})`;
  const total = isPayment ? 't.paid_paise' : 't.total_paise';
  const due = isPayment ? `(t.paid_paise - ${allocatedSql('t')})` : dueSql('t');
  const statusExpr = `CASE WHEN ${due} <= 0 THEN 'paid' WHEN ${due} >= ${total} THEN 'unpaid' ELSE 'partial' END`;
  const where = `t.txn_type = @type
      AND ${f.deleted ? 't.deleted_at IS NOT NULL' : 't.deleted_at IS NULL'}
      AND (@from IS NULL OR t.txn_date >= @from) AND (@to IS NULL OR t.txn_date <= @to)
      AND (@party IS NULL OR t.party_id = @party)
      AND (@status IS NULL OR ${statusExpr} = @status)`;
  const params = {
    type: f.txnType,
    from: f.from ?? null,
    to: f.to ?? null,
    party: f.partyId ?? null,
    status: isPayment ? null : (f.status ?? null),
    limit: f.limit ?? 500,
  };
  const rows = db
    .prepare(
      `SELECT t.id, t.txn_type AS txnType, t.ref_number AS refNumber, t.txn_date AS txnDate,
              ${partyNameSql('t', 'p')} AS partyName, ${total} AS totalPaise, ${received} AS receivedPaise,
              ${due} AS duePaise, ${statusExpr} AS status, t.deleted_at AS deletedAt, t.doc_status AS docStatus
       FROM transactions t LEFT JOIN parties p ON p.id = t.party_id
       WHERE ${where}
       ORDER BY ${f.deleted ? 't.deleted_at DESC' : 't.txn_date DESC, t.txn_time_seconds DESC, t.created_at DESC, t.rowid DESC'}
       LIMIT @limit`,
    )
    .all(params) as BillRow[];
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(${total}), 0) AS totalPaise, COALESCE(SUM(${received}), 0) AS receivedPaise,
              COALESCE(SUM(${due}), 0) AS duePaise
       FROM transactions t WHERE ${where}`,
    )
    .get(params) as Omit<BillList, 'rows'>;
  return { rows, ...totals };
}
