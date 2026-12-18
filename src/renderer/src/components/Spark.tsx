import type { HomeSeriesPoint } from '../../../shared/api-types';
import { addDays } from '../../../shared/format';

/** Every day (or month) of a span, with 0 where nothing happened. */
export function fillSeries(points: HomeSeriesPoint[], from: string | null, to: string | null, byMonth: boolean): HomeSeriesPoint[] {
  if (points.length === 0 && (!from || !to)) return [];
  const start = from ?? points[0]?.k ?? '';
  const end = to ?? points[points.length - 1]?.k ?? '';
  const have = new Map(points.map((p) => [p.k, p.v]));
  const out: HomeSeriesPoint[] = [];
  if (byMonth) {
    let [y, m] = start.slice(0, 7).split('-').map(Number);
    const [ey, em] = end.slice(0, 7).split('-').map(Number);
    while ((y < ey || (y === ey && m <= em)) && out.length < 600) {
      const k = `${y}-${String(m).padStart(2, '0')}`;
      out.push({ k, v: have.get(k) ?? 0 });
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }
  } else {
    for (let d = start; d <= end && out.length < 400; d = addDays(d, 1)) out.push({ k: d, v: have.get(d) ?? 0 });
  }
  return out;
}

/** A small line chart (no axes): one point per day or month. */
export function Spark({ points, label, color = 'var(--blue)' }: { points: HomeSeriesPoint[]; label: string; color?: string }) {
  const w = 240;
  const h = 64;
  const max = Math.max(1, ...points.map((p) => p.v));
  const step = points.length > 1 ? w / (points.length - 1) : w;
  const xy = points.map((p, i) => [points.length > 1 ? i * step : w / 2, h - 3 - (p.v / max) * (h - 8)] as const);
  const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <line x1="0" y1={h - 2} x2={w} y2={h - 2} className="spark-base" />
      {points.length > 0 && (
        <>
          <polygon points={`0,${h - 2} ${line} ${w},${h - 2}`} fill={color} opacity="0.12" />
          <polyline points={line} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </>
      )}
    </svg>
  );
}
