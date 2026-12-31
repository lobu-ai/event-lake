import { useState } from "react";
export const fmt = (n: number) => n.toLocaleString("en-US");
export const pct = (a: number, b: number) =>
  b ? Number(((100 * a) / b).toFixed(1)) + "%" : "—";
export const short = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
export const colors = [
  "#3461df",
  "#139881",
  "#8155cd",
  "#d96736",
  "#cc4670",
  "#5c8d26",
  "#71717a",
];
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const glyphs: Record<string, string> = {
    refresh: "M20 11a8 8 0 1 0-2 6 M20 4v7h-7",
    chart: "M3 3v18h18 M7 14l5-6 4 3 5-7",
    plus: "M12 5v14M5 12h14",
    grid: "M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z",
    event: "M13 2 4 14h7l-1 8L20 9h-8Z",
    people:
      "M16 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2 M9 3a4 4 0 1 0 .01 0 M17 4a4 4 0 0 1 0 7 M22 21v-2a5 5 0 0 0-4-5",
    sessions: "M12 3a9 9 0 1 0 .01 0 M12 7v5l4 2",
    accounts: "M4 21V4h11v17M15 10h5v11M2 21h20M8 8h3M8 12h3M8 16h3",
    funnel: "M2 4h20l-8 9v6l-4 2v-8Z",
    arrow: "M6 18 18 6 M6 6h12v12",
    calendar: "M3 5h18v16H3ZM3 10h18M8 3v4M16 3v4",
    save: "M5 3h14v18l-7-5-7 5Z",
    list: "M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5",
    back: "M20 12H4M11 5l-7 7 7 7",
  };
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={glyphs[name]} />
    </svg>
  );
}

const line = (values: number[], high: number) =>
  values
    .map((v, i) =>
      [
        values.length === 1 ? 50 : (i * 100) / (values.length - 1),
        100 - (100 * v) / high,
      ].join(","),
    )
    .join(" ");
export function Spark({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return null;
  const points = line(values, Math.max(1, ...values) * 1.06);
  return (
    <svg
      aria-hidden="true"
      className="spark"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
    >
      <polygon
        fill={color}
        opacity=".09"
        points={"0,100 " + points + " 100,100"}
      />
      <polyline
        points={points}
        vectorEffect="non-scaling-stroke"
        stroke={color}
        strokeWidth="1.55"
        fill="none"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export type Series = { label: string; values: number[]; color: string };
export function TimePlot({
  days,
  series,
  bars = false,
}: {
  days: string[];
  series: Series[];
  bars?: boolean;
}) {
  const [hover, focus] = useState<number | null>(null);
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const mag = Math.pow(10, Math.floor(Math.log10(max / 4)));
  const high = Math.max(4, Math.ceil(max / (4 * mag)) * mag * 4);
  const pos = (i: number) =>
    days.length === 1 ? 50 : (i * 100) / (days.length - 1);
  const hot = hover != null && hover < days.length ? hover : null;
  const idx = Array.from(
    new Set(
      [0, 0.25, 0.5, 0.75, 1].map((k) => Math.round(k * (days.length - 1))),
    ),
  );
  const column = bars || days.length === 1;
  return (
    <>
      <div className="legend">
        {series.map((s, i) => (
          <span key={i}>
            <i className="dot" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      <div
        className="plot"
        tabIndex={0}
        aria-label="Daily chart. Use left and right arrows to inspect each date."
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          focus(
            Math.max(
              0,
              Math.min(
                days.length - 1,
                Math.round(
                  ((e.clientX - r.left) * (days.length - 1)) / r.width,
                ),
              ),
            ),
          );
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            focus(
              Math.max(
                0,
                Math.min(
                  days.length - 1,
                  (hot ?? 0) + (e.key === "ArrowLeft" ? -1 : 1),
                ),
              ),
            );
          }
        }}
        onPointerLeave={() => focus(null)}
        onBlur={() => focus(null)}
      >
        {[0, 1, 2, 3, 4].map((i) => (
          <div className="guide" key={i} style={{ bottom: i * 25 + "%" }}>
            <span className="tick">{fmt((i * high) / 4)}</span>
          </div>
        ))}
        {idx.map((i, j) => (
          <span
            key={i}
            className="xtick"
            style={{
              left: pos(i) + "%",
              transform:
                "translateX(-" +
                (idx.length === 1
                  ? 50
                  : j === 0
                    ? 0
                    : j === idx.length - 1
                      ? 100
                      : 50) +
                "%)",
            }}
          >
            {short(days[i])}
          </span>
        ))}
        {column ? (
          <div
            style={{
              display: "flex",
              position: "absolute",
              inset: 0,
              alignItems: "end",
              gap: "1%",
            }}
          >
            {days.map((day, j) => (
              <div
                key={day}
                style={{
                  flex: 1,
                  display: "flex",
                  justifyContent: "center",
                  alignItems: "end",
                  height: "100%",
                }}
              >
                {series.map((s, k) => (
                  <i
                    key={k}
                    style={{
                      flex: 1,
                      maxWidth: 48,
                      height: (100 * s.values[j]) / high + "%",
                      background: s.color,
                      opacity: hot === null || hot === j ? 1 : 0.64,
                      borderRadius: "2px 2px 0 0",
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
        ) : (
          <svg
            width="100%"
            height="100%"
            style={{ position: "absolute", overflow: "visible" }}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {series.map((s, i) => (
              <g key={i}>
                <defs>
                  <linearGradient id={"shade" + i} x1="0" x2="0" y1="0" y2="1">
                    <stop
                      offset="0"
                      stopColor={s.color}
                      stopOpacity={series.length === 1 ? 0.34 : 0.18}
                    />
                    <stop offset="1" stopColor={s.color} stopOpacity=".025" />
                  </linearGradient>
                </defs>
                <polygon
                  points={"0,100 " + line(s.values, high) + " 100,100"}
                  fill={"url(#shade" + i + ")"}
                />
                <polyline
                  points={line(s.values, high)}
                  stroke={s.color}
                  vectorEffect="non-scaling-stroke"
                  fill="none"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                />
              </g>
            ))}
          </svg>
        )}
        {hot !== null && (
          <>
            <div className="cursor" style={{ left: pos(hot) + "%" }} />
            <div
              className="tip"
              style={
                pos(hot) < 50
                  ? { left: pos(hot) + 1 + "%" }
                  : { right: 101 - pos(hot) + "%" }
              }
            >
              <b>{short(days[hot])}</b>
              {series.map((s, i) => (
                <div key={i} className="row">
                  <span style={{ color: s.color }}>{s.label}</span>
                  <b>{fmt(s.values[hot])}</b>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

export function FunnelPlot({
  steps,
  counts,
}: {
  steps: string[];
  counts: number[];
}) {
  const base = counts[0];
  return (
    <div className="funnel">
      {steps.map((name, i) => (
        <div className="fstep" key={i}>
          <div className="pair">
            <strong>{fmt(counts[i])}</strong>
            <span className="muted">{pct(counts[i], base)}</span>
          </div>
          <div
            className="fbar"
            title={name + " · " + fmt(counts[i]) + " people"}
          >
            <i
              style={{ height: (base ? (100 * counts[i]) / base : 0) + "%" }}
            />
          </div>
          <div className="flabel" title={name}>
            {i + 1}. {name}
          </div>
          <small>
            {i === 0 ? "Entered" : fmt(counts[i - 1] - counts[i]) + " dropped"}
          </small>
        </div>
      ))}
    </div>
  );
}
export type Cohort = { day: string; size: number; values: (number | null)[] };
export function Heatmap({
  cohorts,
  offsets,
  compact = false,
}: {
  cohorts: Cohort[];
  offsets: number[];
  compact?: boolean;
}) {
  if (!cohorts.length)
    return <p className="empty">No first entries in this range.</p>;
  const rows = compact ? cohorts : [...cohorts].reverse();
  const summary = offsets.map((_, i) =>
    cohorts.reduce(
      (r, c) =>
        c.values[i] == null ? r : [r[0] + (c.values[i] ?? 0), r[1] + c.size],
      [0, 0],
    ),
  );
  const cell = (a: number | null, b: number, i: number) =>
    a == null || !b ? (
      <td key={i} data-null="true" title="Observation day incomplete">
        —
      </td>
    ) : (
      <td
        key={i}
        title={fmt(a) + " of " + fmt(b) + " people"}
        style={{
          background:
            "rgba(48,89,222," +
            (a ? Math.min(0.96, 0.12 + (1.55 * a) / b) : 0.035) +
            ")",
          color: a / b > 0.29 ? "white" : "#173982",
        }}
      >
        {pct(a, b)}
      </td>
    );
  return (
    <div className="scroll" style={{ maxHeight: compact ? 258 : 520 }}>
      <table className="matrix">
        <thead>
          <tr>
            <th>Cohort</th>
            <th>Size</th>
            {offsets.map((n) => (
              <th key={n}>Day {n}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="all">
            <td>All</td>
            <td>{fmt(cohorts.reduce((s, r) => s + r.size, 0))}</td>
            {summary.map(([a, b], i) => cell(a, b, i))}
          </tr>
          {rows.map((c) => (
            <tr key={c.day}>
              <td>{short(c.day)}</td>
              <td>{fmt(c.size)}</td>
              {c.values.map((a, i) => cell(a, c.size, i))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
