import type { PayStatus } from '../../shared/api-types';
import { paymentStatus } from '../../shared/bill-math';

/** Live payment links against bill t. */
export const linkedSql = (t = 't') =>
  `(SELECT COALESCE(SUM(pl.amount_paise), 0) FROM payment_links pl WHERE pl.bill_id = ${t}.id AND pl.deleted_at IS NULL)`;

/** Live links made by payment t. */
export const allocatedSql = (t = 't') =>
  `(SELECT COALESCE(SUM(pl.amount_paise), 0) FROM payment_links pl WHERE pl.payment_id = ${t}.id AND pl.deleted_at IS NULL)`;

/** Name shown for the party of transaction t (walk-in name wins when typed). */
export const partyNameSql = (t = 't', p = 'p') => `COALESCE(${t}.party_display_name, ${p}.name, 'Walk-in')`;

/** Escape for LIKE ... ESCAPE '\\' */
export const likeArg = (text: string) => `%${text.replace(/[\\%_]/g, (c) => '\\' + c)}%`;

export function billStatus(totalPaise: number, duePaise: number): PayStatus {
  return paymentStatus(totalPaise, duePaise);
}

export const bool = (v: unknown) => v === 1 || v === true;
