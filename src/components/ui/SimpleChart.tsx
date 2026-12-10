import type { ReactNode } from 'react';
import { chartColor, type ChartRole } from './ChartPanel';

/*
 * Small dependency-free line and bar charts. The plot is an SVG stretched to its box (vector-effect keeps strokes
 * crisp); axis labels are HTML so text never distorts. Colours come from the theme variables.
 */

type Row = { label: string } & Record<string, number | string | null>;

const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

function Frame({ label, yTop, xLabels, children }: { label: string; yTop: string; xLabels: string[]; children: ReactNode }) {
  const first = xLabels[0] ?? '';
  const last = xLabels.length > 1 ? xLabels[xLabels.length - 1] : '';
  return (
    <div className="grid h-full grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] gap-x-2 gap-y-1 text-xs text-ink-3">
      <div aria-hidden className="flex flex-col justify-between py-0.5 text-right font-mono num">
        <span>{yTop}</span>
        <span>0</span>
      </div>
      <svg role="img" aria-label={label} viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full overflow-visible">
        {[0, 50, 100].map((y) => (
          <line key={y} x1="0" x2="100" y1={y} y2={y} stroke={chartColor('rule')} strokeWidth="1" vectorEffect="non-scaling-stroke" />
        ))}
        {children}
      </svg>
      <span />
      <div aria-hidden className="flex justify-between gap-2">
        <span>{first}</span>
        <span>{last}</span>
      </div>
    </div>
  );
}

export function LineSeriesChart({
  data, series, yMax, unit = '', label,
}: {
  data: Row[];
  series: { key: string; name: string; color: ChartRole; dashed?: boolean; alpha?: number }[];
  yMax?: number;
  unit?: string;
  label: string;
}) {
  const values = data.flatMap((row) => series.map((s) => row[s.key]).filter(valid));
  const max = yMax ?? Math.max(1, ...values) * 1.1;
  const x = (i: number) => (data.length <= 1 ? 50 : (i / (data.length - 1)) * 100);
  const y = (v: number) => 100 - (Math.min(Math.max(v, 0), max) / max) * 100;
  return (
    <Frame label={label} yTop={`${fmt(max)}${unit}`} xLabels={data.map((d) => d.label)}>
      {series.map((s) => {
        let d = '';
        let pen = false;
        data.forEach((row, i) => {
          const v = row[s.key];
          if (!valid(v)) { pen = false; return; }
          d += `${pen ? 'L' : 'M'}${x(i).toFixed(2)} ${y(v).toFixed(2)} `;
          pen = true;
        });
        if (!d) return null;
        return (
          <path
            key={s.key}
            d={d.trim()}
            fill="none"
            stroke={chartColor(s.color, s.alpha)}
            strokeWidth="2"
            strokeLinejoin="round"
            strokeDasharray={s.dashed ? '5 4' : undefined}
            vectorEffect="non-scaling-stroke"
          >
            <title>{s.name}</title>
          </path>
        );
      })}
    </Frame>
  );
}

export function BarSeriesChart({
  data, color, label, format = fmt,
}: {
  data: { label: string; value: number }[];
  color: ChartRole;
  label: string;
  format?: (v: number) => string;
}) {
  const max = Math.max(1, ...data.map((d) => (valid(d.value) ? d.value : 0)));
  const slot = data.length ? 100 / data.length : 100;
  const width = Math.min(slot * 0.6, 8);
  return (
    <Frame label={label} yTop={format(max)} xLabels={data.map((d) => d.label)}>
      {data.map((d, i) => {
        const v = valid(d.value) ? Math.max(d.value, 0) : 0;
        const h = (v / max) * 100;
        return (
          <rect key={`${d.label}-${i}`} x={(slot * i + (slot - width) / 2).toFixed(2)} y={(100 - h).toFixed(2)} width={width.toFixed(2)} height={h.toFixed(2)} fill={chartColor(color)}>
            <title>{`${d.label}: ${format(v)}`}</title>
          </rect>
        );
      })}
    </Frame>
  );
}
