// Date range presets for every screen. Weeks start on Monday. Dates are local 'YYYY-MM-DD'.
import { formatDate, isoDate } from './format';

export type Preset =
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_month'
  | 'this_year'
  | 'last_year'
  /** Counted back from today, today included */
  | 'last_2_days'
  | 'last_1_week'
  | 'last_1_month'
  | 'last_2_months'
  | 'all'
  | 'custom';

export const PRESETS: { preset: Preset; label: string }[] = [
  { preset: 'today', label: 'Today' },
  { preset: 'yesterday', label: 'Yesterday' },
  { preset: 'this_week', label: 'This week' },
  { preset: 'last_week', label: 'Last week' },
  { preset: 'this_month', label: 'This month' },
  { preset: 'last_month', label: 'Last month' },
  { preset: 'this_year', label: 'This year' },
  { preset: 'last_year', label: 'Last year' },
  { preset: 'all', label: 'All dates' },
  { preset: 'custom', label: 'Custom' },
];

/** One-click ranges counted back from today (the Expenses screen shows them as buttons). */
export const QUICK_PRESETS: { preset: Preset; label: string }[] = [
  { preset: 'today', label: 'Today' },
  { preset: 'last_2_days', label: '2 days' },
  { preset: 'last_1_week', label: '1 week' },
  { preset: 'last_1_month', label: '1 month' },
  { preset: 'last_2_months', label: '2 months' },
  { preset: 'all', label: 'All dates' },
];

/** A chosen range. from / to null = no limit (All dates). */
export interface DateRangeValue {
  preset: Preset;
  from: string | null;
  to: string | null;
}

const day = (y: number, m: number, d: number) => isoDate(new Date(y, m, d));
/** The day after the same day n months ago: 22 Dec -> 23 Nov, so today makes a full month. */
const monthsBack = (y: number, m: number, d: number, n: number) => day(y, m - n, Math.min(d, new Date(y, m - n + 1, 0).getDate()) + 1);

/** The dates of a preset for a given today (local time). Custom keeps what it has. */
export function presetRange(preset: Preset, today: Date = new Date(), custom?: { from: string | null; to: string | null }): DateRangeValue {
  const y = today.getFullYear();
  const m = today.getMonth();
  const d = today.getDate();
  const mondayOffset = (today.getDay() + 6) % 7; // Monday = 0 ... Sunday = 6
  switch (preset) {
    case 'today':
      return { preset, from: day(y, m, d), to: day(y, m, d) };
    case 'yesterday':
      return { preset, from: day(y, m, d - 1), to: day(y, m, d - 1) };
    case 'this_week':
      return { preset, from: day(y, m, d - mondayOffset), to: day(y, m, d - mondayOffset + 6) };
    case 'last_week':
      return { preset, from: day(y, m, d - mondayOffset - 7), to: day(y, m, d - mondayOffset - 1) };
    case 'this_month':
      return { preset, from: day(y, m, 1), to: day(y, m + 1, 0) };
    case 'last_month':
      return { preset, from: day(y, m - 1, 1), to: day(y, m, 0) };
    case 'this_year':
      return { preset, from: day(y, 0, 1), to: day(y, 11, 31) };
    case 'last_year':
      return { preset, from: day(y - 1, 0, 1), to: day(y - 1, 11, 31) };
    case 'last_2_days':
      return { preset, from: day(y, m, d - 1), to: day(y, m, d) };
    case 'last_1_week':
      return { preset, from: day(y, m, d - 6), to: day(y, m, d) };
    case 'last_1_month':
      return { preset, from: monthsBack(y, m, d, 1), to: day(y, m, d) };
    case 'last_2_months':
      return { preset, from: monthsBack(y, m, d, 2), to: day(y, m, d) };
    case 'all':
      return { preset, from: null, to: null };
    case 'custom':
      return { preset, from: custom?.from ?? day(y, m, d), to: custom?.to ?? day(y, m, d) };
  }
}

/** Error text, or null when the range is fine. */
export function rangeProblem(from: string | null, to: string | null): string | null {
  if (from && to && from > to) return 'The "from" date is after the "to" date.';
  return null;
}

export function presetLabel(p: Preset): string {
  return [...PRESETS, ...QUICK_PRESETS].find((x) => x.preset === p)?.label ?? p;
}

/** "This month (01/12/2026 – 31/12/2026)", "All dates" */
export function rangeText(v: DateRangeValue): string {
  if (!v.from && !v.to) return 'All dates';
  const span = v.from === v.to ? formatDate(v.from) : `${formatDate(v.from) || '…'} – ${formatDate(v.to) || '…'}`;
  return v.preset === 'custom' ? span : `${presetLabel(v.preset)} (${span})`;
}

/** For file names: "2026-12-01 to 2026-12-18", "all dates". */
export function rangeForFileName(from: string | null, to: string | null): string {
  if (!from && !to) return 'all dates';
  if (from === to) return from ?? '';
  return `${from ?? 'start'} to ${to ?? 'today'}`;
}

/**
 * The period before a range, for "change vs before": the month before this month, the week
 * before, the day before, the year before; a custom range gets the same number of days just
 * before it. null for All dates.
 */
export function previousRange(v: DateRangeValue): { from: string; to: string } | null {
  if (!v.from || !v.to) return null;
  const [fy, fm, fd] = v.from.split('-').map(Number);
  const [ty, tm, td] = v.to.split('-').map(Number);
  const whole = (n: number) => isoDate(new Date(n));
  // whole calendar months (e.g. This month, Last month, or a custom 1st..last day)
  const lastOfTo = new Date(ty, tm, 0).getDate();
  if (fd === 1 && td === lastOfTo) {
    const months = (ty - fy) * 12 + (tm - fm) + 1;
    return { from: day(fy, fm - 1 - months, 1), to: day(fy, fm - 1, 0) };
  }
  const from = new Date(fy, fm - 1, fd).getTime();
  const to = new Date(ty, tm - 1, td).getTime();
  const days = Math.round((to - from) / 86400000) + 1;
  return { from: whole(new Date(fy, fm - 1, fd - days).getTime()), to: whole(new Date(fy, fm - 1, fd - 1).getTime()) };
}
