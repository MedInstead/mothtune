// Minimal SVG charts that follow the app's visual language.
import { useState } from 'react';

/** A round step so the scale has 3 to 5 lines; for time, whole minutes or hours. */
function niceStep(max: number, time: boolean): number {
  const raw = max / 4;
  if (time) return [60, 300, 600, 900, 1800, 3600, 7200, 10800, 18000, 36000, 72000, 90000, 180000, 360000].find((s) => s >= raw) ?? Math.ceil(raw / 360000) * 360000;
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(1, raw))));
  return Math.max(1, ((p >= 10 ? [1, 2, 2.5, 5, 10] : [1, 2, 5, 10]).find((m) => m * p >= raw) ?? 10) * p);
}

export function BarChart({
  data,
  height = 180,
  format = (v: number) => String(v),
  labelFor = (k: string) => k,
  axisLabel = labelFor,
  compare,
  onPick,
  time = false,
}: {
  data: { key: string; value: number }[];
  height?: number;
  format?: (v: number) => string;
  labelFor?: (k: string) => string;
  /** Shorter labels under the bars, if labelFor is too long for them. */
  axisLabel?: (k: string, index: number) => string;
  compare?: { key: string; value: number }[];
  onPick?: (key: string) => void;
  time?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const top = Math.max(1, ...data.map((d) => d.value), ...(compare || []).map((d) => d.value));
  const step = niceStep(top, time);
  const max = Math.ceil(top / step) * step;
  const n = Math.max(1, data.length);
  const W = 1000;
  const gap = n > 40 ? 1 : 4;
  const bw = W / n - gap;
  const ticks = Array.from({ length: Math.round(max / step) }, (_, i) => ((i + 1) * step) / max);
  const tickLabel = (v: number) => (time ? (v >= 3600 ? `${+(v / 3600).toFixed(1)}h` : `${Math.round(v / 60)}m`) : v.toLocaleString());
  const labelEvery = Math.ceil(n / 12);
  return (
    <div className="chart">
      <div className="chart-scale" aria-hidden>
        {ticks.map((t) => (
          <span key={t} style={{ top: height - t * (height - 6) }}>
            {tickLabel(t * max)}
          </span>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" style={{ height }}>
        {ticks.map((t) => (
          <line key={t} x1={0} x2={W} y1={height - t * (height - 6)} y2={height - t * (height - 6)} className="grid" />
        ))}
        {data.map((d, i) => {
          const h = (d.value / max) * (height - 6);
          const c = compare?.[i];
          const ch = c ? (c.value / max) * (height - 6) : 0;
          return (
            <g key={d.key} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={() => onPick?.(d.key)} style={{ cursor: onPick ? 'pointer' : undefined }}>
              <rect x={i * (bw + gap)} y={0} width={bw + gap} height={height} fill="transparent" />
              {c && <rect x={i * (bw + gap)} y={height - ch} width={bw} height={ch} className="bar compare" rx={2} />}
              <rect x={i * (bw + gap) + (c ? bw * 0.25 : 0)} y={height - h} width={c ? bw * 0.75 : bw} height={Math.max(h, d.value ? 1 : 0)} className={'bar' + (hover === i ? ' hover' : '')} rx={2} />
            </g>
          );
        })}
      </svg>
      <div className="chart-labels">
        {data.map((d, i) => (
          <span key={d.key} style={{ left: `${((i + 0.5) / n) * 100}%` }}>
            {i % labelEvery === 0 ? axisLabel(d.key, i) : ''}
          </span>
        ))}
      </div>
      {hover != null && data[hover] && (
        <div className="chart-tip" style={{ left: `${((hover + 0.5) / n) * 100}%` }}>
          <b>{labelFor(data[hover].key)}</b>
          <span>{format(data[hover].value)}</span>
          {compare?.[hover] && <span className="muted">vs {format(compare[hover].value)}</span>}
        </div>
      )}
    </div>
  );
}

/** 7×24 listening-habits heat map. */
export function Heatmap({ cells }: { cells: [number, number, number][] }) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const [d, h, n] of cells) grid[d][h] = n;
  const max = Math.max(1, ...cells.map((c) => c[2]));
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const order = [1, 2, 3, 4, 5, 6, 0];
  return (
    <div className="heatmap">
      {order.map((d) => (
        <div key={d} className="hm-row">
          <span className="hm-day">{days[d]}</span>
          {grid[d].map((n: number, h: number) => (
            <span key={h} className="hm-cell" style={{ opacity: n ? 0.15 + (n / max) * 0.85 : 0.06 }} title={`${days[d]} ${h}:00 — ${n} plays`} />
          ))}
        </div>
      ))}
      <div className="hm-row hm-hours">
        <span className="hm-day" />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="hm-hour">
            {h % 6 === 0 ? h : ''}
          </span>
        ))}
      </div>
    </div>
  );
}
