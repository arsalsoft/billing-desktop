import { BILL_KINDS, isBillKind } from '../../shared/bill-kinds';
import { TXN_LABELS } from '../../shared/api-types';
import type { ReceiptDoc, ReceiptRequest, ReceiptSettings, ReceiptShop } from '../../shared/receipt/types';
import { withReceiptDefaults } from '../../shared/receipt/types';
import { balanceEffectSql } from '../ledger';
import type { Db } from '../open';
import { getPayment } from './bills';
import { partyStatement } from './parties';
import { counterPartyId, getBusinessProfile, getSetting } from './settings';

export const RECEIPT_SETTINGS_KEY = 'receipt.settings';

export function getReceiptSettings(db: Db): ReceiptSettings {
  const raw = getSetting(db, RECEIPT_SETTINGS_KEY);
  let parsed: Partial<ReceiptSettings> | null = null;
  try {
    parsed = raw ? (JSON.parse(raw) as Partial<ReceiptSettings>) : null;
  } catch {
    parsed = null;
  }
  return withReceiptDefaults(parsed);
}

/** The shop as it is now (old bills reprint with today's shop details). */
export function receiptShop(db: Db): ReceiptShop {
  const p = getBusinessProfile(db);
  return { name: p.name, phone: p.phone, address: p.address, logoDataUrl: p.logoDataUrl };
}

/**
 * Party balance just before an entry: every live entry of the party that comes
 * earlier by date, time and save order, this one left out.
 */
function balanceBefore(
  db: Db,
  t: { id: string; party_id: string; txn_date: string; txn_time_seconds: number | null; created_at: string; row_order: number },
): number {
  return (
    db
      .prepare(
        `SELECT COALESCE(SUM(${balanceEffectSql('t')}), 0) AS b FROM transactions t
         WHERE t.party_id = @party AND t.deleted_at IS NULL AND t.id <> @id
           AND (t.txn_date < @date
             OR (t.txn_date = @date AND (COALESCE(t.txn_time_seconds, 0) < @secs
               OR (COALESCE(t.txn_time_seconds, 0) = @secs AND (t.created_at < @created
                 OR (t.created_at = @created AND t.rowid < @rowOrder))))))`,
      )
      .get({ party: t.party_id, id: t.id, date: t.txn_date, secs: t.txn_time_seconds ?? 0, created: t.created_at, rowOrder: t.row_order }) as {
      b: number;
    }
  ).b;
}

const paymentTypeName = (db: Db, id: string | null): string | null =>
  id ? ((db.prepare(`SELECT name FROM payment_types WHERE id = ?`).get(id) as { name: string } | undefined)?.name ?? null) : null;

/** Everything a receipt shows, from the database. undefined if not found. */
export function buildReceipt(db: Db, req: ReceiptRequest): ReceiptDoc | undefined {
  const shop = receiptShop(db);

  if (req.kind === 'statement') {
    const st = partyStatement(db, req.partyId, req.from, req.to);
    if (!st) return undefined;
    return {
      kind: 'statement',
      shop,
      party: { name: st.party.name, phone: st.party.phone },
      from: st.from,
      to: st.to,
      openingPaise: st.openingPaise,
      rows: st.rows.map((r) => ({
        date: r.date,
        txnType: r.txnType,
        label: TXN_LABELS[r.txnType] ?? r.txnType,
        number: r.refNumber,
        note: r.description,
        amountPaise: r.totalPaise,
        paidPaise: isBillKind(r.txnType) && BILL_KINDS[r.txnType].money ? r.paidPaise : null,
        effectPaise: r.effectPaise,
        runningPaise: r.runningPaise,
        items: r.items,
      })),
      closingPaise: st.closingPaise,
      totals: st.totals,
      items: st.items,
      cancelled: false,
    };
  }

  const t = db
    .prepare(
      `SELECT t.*, t.rowid AS row_order, p.name AS party_name, p.phone AS party_phone
       FROM transactions t LEFT JOIN parties p ON p.id = t.party_id WHERE t.id = ?`,
    )
    .get(req.id) as Record<string, any> | undefined;
  if (!t) return undefined;

  if (req.kind === 'payment') {
    if (t.txn_type !== 'payment_in' && t.txn_type !== 'payment_out') return undefined;
    const p = getPayment(db, req.id)!;
    const before = t.party_id ? balanceBefore(db, t as any) : 0;
    const sign = t.txn_type === 'payment_in' ? -1 : 1;
    return {
      kind: 'payment',
      direction: t.txn_type === 'payment_in' ? 'in' : 'out',
      shop,
      number: t.ref_number,
      date: t.txn_date,
      timeSeconds: t.txn_time_seconds,
      party: { name: t.party_name ?? '', phone: t.party_phone },
      amountPaise: t.paid_paise,
      paymentType: paymentTypeName(db, t.payment_type_id),
      bills: p.links.map((l) => ({ number: l.refNumber, date: l.date, amountPaise: l.amountPaise })),
      previousBalancePaise: before,
      balanceAfterPaise: before + sign * t.paid_paise,
      note: t.description,
      cancelled: t.deleted_at !== null,
    };
  }

  if (!isBillKind(t.txn_type)) return undefined;
  const info = BILL_KINDS[t.txn_type];
  const isPurchase = info.side === 'supplier';
  const lines = db
    .prepare(
      `SELECT COALESCE(i.name, l.description, '') AS name, l.quantity_milli AS quantityMilli, u.short_name AS unit,
              l.price_paise AS pricePaise, l.total_paise AS amountPaise
       FROM transaction_lines l LEFT JOIN items i ON i.id = l.item_id LEFT JOIN units u ON u.id = l.unit_id
       WHERE l.transaction_id = @id
         AND (l.deleted_at IS NULL OR (@deletedAt IS NOT NULL AND l.deleted_at >= @deletedAt))
       ORDER BY l.line_no`,
    )
    .all({ id: t.id, deletedAt: t.deleted_at }) as SaleLines;
  const counter = counterPartyId(db);
  const savedParty = !!t.party_id && (isPurchase || t.party_id !== counter);
  // Documents change no balance: no balance lines on them.
  const before = savedParty && info.money ? balanceBefore(db, t as any) : null;
  // How this bill moves the party balance (+ = the party owes more)
  const effect = (t.txn_type === 'sale' || t.txn_type === 'purchase_return' ? 1 : -1) * t.balance_paise;
  return {
    kind: 'sale',
    billType: t.txn_type,
    shop,
    number: t.ref_number,
    date: t.txn_date,
    timeSeconds: t.txn_time_seconds,
    customer: {
      name: t.party_display_name ?? t.party_name ?? 'Walk-in',
      phone: t.party_display_name && !savedParty ? null : t.party_phone,
    },
    showBalances: savedParty && info.money,
    lines,
    subtotalPaise: lines.reduce((a, l) => a + l.amountPaise, 0),
    discountPctMilli: t.discount_pct_milli,
    discountPaise: t.discount_paise,
    roundOffPaise: t.round_off_paise,
    totalPaise: t.total_paise,
    receivedPaise: t.paid_paise,
    paymentType: paymentTypeName(db, t.payment_type_id),
    billBalancePaise: t.balance_paise,
    previousBalancePaise: before,
    totalBalancePaise: before === null ? null : before + effect,
    note: t.description,
    cancelled: t.deleted_at !== null,
  };
}

type SaleLines = { name: string; quantityMilli: number; unit: string | null; pricePaise: number; amountPaise: number }[];
