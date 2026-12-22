import { forwardRef, useEffect, useState, type InputHTMLAttributes } from 'react';
import {
  formatDate, formatPercent, formatTime, isoDate, moneyInputText, parseDate, parseMoney, parsePercent, parseQty,
  parseTime, qtyInputText,
} from '../../../shared/format';

type Base = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>;

interface ScaledProps extends Base {
  value: number;
  onValue: (v: number) => void;
  blankZero?: boolean;
  allowNegative?: boolean;
}

/** Text box for an integer stored value (paise, thousandths). Keeps what the user types until it leaves. */
function makeScaledField(
  toText: (v: number, blankZero?: boolean) => string,
  parse: (t: string, neg?: boolean) => number | null,
  inputMode: 'decimal' | 'numeric' = 'decimal',
) {
  return forwardRef<HTMLInputElement, ScaledProps>(function ScaledField(
    { value, onValue, blankZero, allowNegative, className, onBlur, ...rest },
    ref,
  ) {
    const [text, setText] = useState(() => toText(value, blankZero));
    const [bad, setBad] = useState(false);
    useEffect(() => {
      // Follow outside changes unless the text already means the same value.
      if (parse(text, allowNegative) !== value) setText(toText(value, blankZero));
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [value]);
    return (
      <input
        ref={ref}
        {...rest}
        inputMode={inputMode}
        className={`num ${bad ? 'bad' : ''} ${className ?? ''}`}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const v = parse(e.target.value, allowNegative);
          setBad(v === null);
          if (v !== null) onValue(v);
        }}
        onFocus={(e) => e.target.select()}
        onBlur={(e) => {
          const v = parse(text, allowNegative);
          if (v !== null) setText(toText(v, blankZero));
          setBad(false);
          onBlur?.(e);
        }}
      />
    );
  });
}

export const MoneyField = makeScaledField((v, blank) => moneyInputText(v, blank), (t, n) => parseMoney(t, n));
export const QtyField = makeScaledField((v) => qtyInputText(v), (t, n) => parseQty(t, n));
export const PercentField = makeScaledField((v) => (v === 0 ? '' : formatPercent(v)), (t) => parsePercent(t));

interface DateProps extends Base {
  value: string;
  onValue: (iso: string) => void;
  /** May be left empty ('') */
  optional?: boolean;
  /** Also takes MM/YYYY, as printed on packs: the first or last day of that month */
  month?: 'first' | 'last';
}

/** "12/2027" -> '2027-12-01' or '2027-12-31' */
function parseMonth(text: string, which: 'first' | 'last'): string | null {
  const m = /^\s*(\d{1,2})[/.-](\d{4})\s*$/.exec(text);
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) return null;
  return isoDate(new Date(Number(m[2]), which === 'first' ? Number(m[1]) - 1 : Number(m[1]), which === 'first' ? 1 : 0));
}

/** DD/MM/YYYY text box. */
export const DateField = forwardRef<HTMLInputElement, DateProps>(function DateField({ value, onValue, optional, month, className, ...rest }, ref) {
  const parse = (t: string) => (optional && !t.trim() ? '' : (month && parseMonth(t, month)) || parseDate(t));
  const [text, setText] = useState(formatDate(value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    if (parse(text) !== value) setText(formatDate(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      ref={ref}
      {...rest}
      placeholder="DD/MM/YYYY"
      className={`date ${bad ? 'bad' : ''} ${className ?? ''}`}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const iso = parse(e.target.value);
        setBad(iso === null);
        if (iso !== null) onValue(iso);
      }}
      onFocus={(e) => e.target.select()}
      onBlur={() => {
        setText(formatDate(value));
        setBad(false);
      }}
    />
  );
});

interface TimeProps extends Base {
  value: number;
  onValue: (seconds: number) => void;
}

export const TimeField = forwardRef<HTMLInputElement, TimeProps>(function TimeField({ value, onValue, className, ...rest }, ref) {
  const [text, setText] = useState(formatTime(value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    if (parseTime(text) !== value) setText(formatTime(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      ref={ref}
      {...rest}
      placeholder="HH:MM"
      className={`time ${bad ? 'bad' : ''} ${className ?? ''}`}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const s = parseTime(e.target.value);
        setBad(s === null);
        if (s !== null) onValue(s);
      }}
      onFocus={(e) => e.target.select()}
      onBlur={() => {
        setText(formatTime(value));
        setBad(false);
      }}
    />
  );
});
