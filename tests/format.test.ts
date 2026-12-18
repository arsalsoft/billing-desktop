import { describe, expect, it } from 'vitest';
import {
  addDays, formatAmount, formatDate, formatMoney, formatPercent, formatQty, formatTime,
  parseDate, parseMoney, parsePercent, parseQty, parseTime,
} from '../src/shared/format';

describe('display', () => {
  it('money with 3-digit grouping and 2 decimals', () => {
    expect(formatMoney(12345600)).toBe('Rs 123,456.00');
    expect(formatAmount(1234567890)).toBe('12,345,678.90');
    expect(formatAmount(-5)).toBe('-0.05');
    expect(formatAmount(0)).toBe('0.00');
  });
  it('quantities, percents, dates, times', () => {
    expect(formatQty(12500)).toBe('12.50');
    expect(formatQty(1250)).toBe('1.25');
    expect(formatQty(125)).toBe('0.125');
    expect(formatQty(-5000)).toBe('-5.00');
    expect(formatPercent(6666)).toBe('6.666');
    expect(formatPercent(10000)).toBe('10');
    expect(formatDate('2026-12-05')).toBe('05/12/2026');
    expect(formatTime(45000)).toBe('12:30');
  });
});

describe('parsing', () => {
  it('money', () => {
    expect(parseMoney('1,234.5')).toBe(123450);
    expect(parseMoney('Rs 10')).toBe(1000);
    expect(parseMoney('')).toBe(0);
    expect(parseMoney('1.234')).toBeNull();
    expect(parseMoney('-5')).toBeNull();
    expect(parseMoney('-5', true)).toBe(-500);
    expect(parseMoney('abc')).toBeNull();
  });
  it('quantity and percent', () => {
    expect(parseQty('2.5')).toBe(2500);
    expect(parseQty('0.125')).toBe(125);
    expect(parseQty('1.2345')).toBeNull();
    expect(parsePercent('6.666')).toBe(6666);
    expect(parsePercent('6.6666')).toBeNull();
  });
  it('dates and times', () => {
    expect(parseDate('05/12/2026')).toBe('2026-12-05');
    expect(parseDate('5/1/26')).toBe('2026-01-05');
    expect(parseDate('05-12-2026')).toBe('2026-12-05');
    expect(parseDate('05122026')).toBe('2026-12-05');
    expect(parseDate('31/02/2026')).toBeNull();
    expect(parseDate('2026-12-05')).toBeNull();
    expect(addDays('2026-12-25', 15)).toBe('2027-01-09');
    expect(parseTime('9:05')).toBe(32700);
    expect(parseTime('25:00')).toBeNull();
  });
});
