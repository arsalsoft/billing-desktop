// Bill arithmetic, in integers only. Used by the screen (preview) and the main
// process (what is saved), so both always agree.

export interface BillLineInput {
  quantityMilli: number;
  pricePaise: number;
}

export type DiscountMode = 'percent' | 'amount';

export interface BillMathInput {
  lines: BillLineInput[];
  discountMode: DiscountMode;
  /** Used when discountMode = 'percent'. Thousandths of a percent (6.666% = 6666). */
  discountPctMilli: number;
  /** Used when discountMode = 'amount'. */
  discountPaise: number;
  roundOff: boolean;
}

export interface BillMath {
  lineTotals: number[];
  subtotalPaise: number;
  discountPaise: number;
  discountPctMilli: number;
  roundOffPaise: number;
  totalPaise: number;
}

/** Line total = quantity x price, rounded to the nearest paisa. */
export const lineTotal = (quantityMilli: number, pricePaise: number): number =>
  Math.round((quantityMilli * pricePaise) / 1000);

/**
 * Round to the nearest rupee; exactly half a rupee goes up.
 * Returns the adjustment in paise (-49 .. +50).
 */
export function roundOffAdjustment(paise: number): number {
  const r = ((paise % 100) + 100) % 100;
  if (r === 0) return 0;
  return r >= 50 ? 100 - r : -r;
}

export function calcBill(input: BillMathInput): BillMath {
  const lineTotals = input.lines.map((l) => lineTotal(l.quantityMilli, l.pricePaise));
  const subtotal = lineTotals.reduce((a, b) => a + b, 0);
  let discount: number;
  let pct: number;
  if (input.discountMode === 'percent') {
    pct = Math.max(0, input.discountPctMilli);
    discount = Math.round((subtotal * pct) / 100_000);
  } else {
    discount = Math.max(0, input.discountPaise);
    pct = subtotal > 0 ? Math.round((discount * 100_000) / subtotal) : 0;
  }
  const afterDiscount = subtotal - discount;
  const roundOff = input.roundOff ? roundOffAdjustment(afterDiscount) : 0;
  return {
    lineTotals,
    subtotalPaise: subtotal,
    discountPaise: discount,
    discountPctMilli: pct,
    roundOffPaise: roundOff,
    totalPaise: afterDiscount + roundOff,
  };
}

/** Bill status from what is still due. */
export function paymentStatus(totalPaise: number, duePaise: number): 'paid' | 'partial' | 'unpaid' {
  if (duePaise <= 0) return 'paid';
  if (duePaise >= totalPaise) return 'unpaid';
  return 'partial';
}
