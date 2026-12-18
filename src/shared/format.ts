// Display and parsing of money, quantities, percentages and dates.
// Stored values are integers: paise, thousandths of a unit, thousandths of a percent.
// Grouping is lakh / crore, the way the shop reads money: 2,38,45,990.68 (not 23,845,990.68).
// The last 3 digits make one group, then groups of 2.

export const CURRENCY = 'Rs';

export function group(intPart: string): string {
  if (intPart.length <= 3) return intPart;
  const last3 = intPart.slice(-3);
  const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** 12345678 paise -> "1,23,456.78" (no currency sign). */
export function formatAmount(paise: number): string {
  const neg = paise < 0;
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}${group(String(rupees))}.${rest}`;
}

/** 12345678 paise -> "Rs 1,23,456.78" */
export const formatMoney = (paise: number): string => `${CURRENCY} ${formatAmount(paise)}`;

/** Quantity in thousandths -> "12.50" (3 decimals only when needed). */
export function formatQty(milli: number): string {
  const neg = milli < 0;
  const abs = Math.abs(Math.round(milli));
  const whole = Math.floor(abs / 1000);
  const frac = abs % 1000;
  const decimals = frac % 10 === 0 ? String(frac / 10).padStart(2, '0') : String(frac).padStart(3, '0');
  return `${neg ? '-' : ''}${group(String(whole))}.${decimals}`;
}

/** Thousandths of a percent -> "6.666" / "10" */
export function formatPercent(pctMilli: number): string {
  const s = (pctMilli / 1000).toFixed(3);
  return s.replace(/\.?0+$/, '');
}

function parseScaled(text: string, decimals: number, allowNegative: boolean): number | null {
  const t = text.replace(/,/g, '').replace(/^\s*rs\.?\s*/i, '').trim();
  if (t === '') return 0;
  const re = allowNegative ? /^(-?)(\d*)(?:\.(\d*))?$/ : /^()(\d*)(?:\.(\d*))?$/;
  const m = re.exec(t);
  if (!m) return null;
  const [, sign, whole, frac = ''] = m;
  if (whole === '' && frac === '') return null;
  if (frac.length > decimals) return null;
  const value = Number(whole || '0') * 10 ** decimals + Number((frac + '0'.repeat(decimals)).slice(0, decimals));
  if (!Number.isSafeInteger(value)) return null;
  return sign === '-' ? -value : value;
}

/** "1,234.5" -> 123450 paise. null if not a valid amount (max 2 decimals). */
export const parseMoney = (text: string, allowNegative = false): number | null => parseScaled(text, 2, allowNegative);
/** "2.5" -> 2500 thousandths. Up to 3 decimals. */
export const parseQty = (text: string, allowNegative = false): number | null => parseScaled(text, 3, allowNegative);
/** "6.666" -> 6666 thousandths of a percent. Up to 3 decimals. */
export const parsePercent = (text: string): number | null => parseScaled(text, 3, false);

/** Paise -> plain input text "1234.50" (no grouping), "" for 0 when blankZero. */
export function moneyInputText(paise: number, blankZero = false): string {
  if (blankZero && paise === 0) return '';
  return formatAmount(paise).replace(/,/g, '');
}
export function qtyInputText(milli: number): string {
  return formatQty(milli).replace(/,/g, '');
}

// ---------------------------------------------------------------- dates

/** 'YYYY-MM-DD' -> 'DD/MM/YYYY' */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

/** 'DD/MM/YYYY', 'D/M/YY', 'DD-MM-YYYY' or 'DDMMYYYY' -> 'YYYY-MM-DD', or null. */
export function parseDate(text: string): string | null {
  const t = text.trim();
  let d: number, m: number, y: number;
  let match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t);
  if (match) {
    d = +match[1];
    m = +match[2];
    y = +match[3];
  } else if ((match = /^(\d{2})(\d{2})(\d{4}|\d{2})$/.exec(t))) {
    d = +match[1];
    m = +match[2];
    y = +match[3];
  } else return null;
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Local date of a JS Date as 'YYYY-MM-DD'. */
export function isoDate(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/** Seconds after local midnight. */
export function secondsNow(date: Date = new Date()): number {
  return date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
}

/** 45000 -> '12:30' */
export function formatTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** '12:30' or '1230' -> seconds, or null. */
export function parseTime(text: string): number | null {
  const m = /^(\d{1,2}):?(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = +m[1];
  const min = +m[2];
  if (h > 23 || min > 59) return null;
  return h * 3600 + min * 60;
}
