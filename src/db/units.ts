// Conversions between display numbers and the integers we store.
// Money: paise (1 rupee = 100). Quantities: thousandths. Percentages: thousandths of a percent (1% = 1000).

export class PrecisionError extends Error {}

function scale(value: number | null | undefined, factor: number, what: string): number {
  if (value === null || value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PrecisionError(`${what}: not a finite number (${String(value)})`);
  }
  const scaled = Math.round(value * factor);
  if (Math.abs(scaled - value * factor) > 1e-6 * Math.max(1, Math.abs(value * factor))) {
    throw new PrecisionError(`${what}: ${value} has more precision than we store`);
  }
  return scaled === 0 ? 0 : scaled; // avoid -0
}

export const toPaise = (rupees: number | null | undefined): number => scale(rupees, 100, 'money');
export const toMilli = (qty: number | null | undefined): number => scale(qty, 1000, 'quantity');
export const toPctMilli = (percent: number | null | undefined): number => scale(percent, 1000, 'percent');

export const paiseToRupees = (paise: number): number => paise / 100;
export const milliToQty = (milli: number): number => milli / 1000;
