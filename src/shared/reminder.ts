// The reminder message sent by hand on WhatsApp with the party's statement PDF.
import { formatAmount } from './format';

export const DEFAULT_REMINDER =
  'Assalam-o-Alaikum {party},\nYour balance with {shop} is Rs {amount}.{overdue}\nPlease pay at your earliest. The statement is attached.\nThank you, {shop} {phone}';

/** Words the shop can use in its message. */
export const REMINDER_WORDS = ['{party}', '{amount}', '{overdue}', '{shop}', '{phone}'];

export function reminderMessage(
  template: string,
  v: { party: string; amountPaise: number; overduePaise: number; shop: string; phone: string | null },
): string {
  const overdue = v.overduePaise > 0 ? ` Of this, Rs ${formatAmount(v.overduePaise)} is overdue.` : '';
  return (template.trim() || DEFAULT_REMINDER)
    .replace(/\{party\}/g, v.party)
    .replace(/\{amount\}/g, formatAmount(v.amountPaise))
    .replace(/\{overdue\}/g, overdue)
    .replace(/\{shop\}/g, v.shop)
    .replace(/\{phone\}/g, v.phone ?? '')
    .replace(/[ \t]+$/gm, '')
    .trim();
}
