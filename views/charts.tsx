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
  "#2b53de",
  "#7b46b8",
  "#35817c",
  "#d96736",
  "#cc4670",
  "#5c8d26",
  "#71717a",
];
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const glyphs: Record<string, string> = {
    database:
      "M4 5a8 3 0 1 0 16 0 8 3 0 1 0-16 0m0 0v14a8 3 0 0 0 16 0V5M4 12a8 3 0 0 0 16 0",
    stack: "m2 7 10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5",
    arrowDown: "M12 3v18M6 15l6 6 6-6",
    arrowUp: "M12 21V3M6 9l6-6 6 6",
    activity: "M2 12h5l3-8 4 16 3-8h5",
    retention: "M3 4h18v16H3ZM3 9h18M3 14h18M9 4v16M15 4v16",
    paths:
      "M3 4v16M12 4v5M12 15v5M21 3v9M4 7h8M4 17h8M12 17c6 0 3-9 9-9M12 7h9",
    bars: "M4 4v16h17M8 15V9M13 15V5M18 15v-3",
    lifecycle:
      "M12 2v20M2 12h20M16 4l3 3 3-3M19 7c-2-3-5-4-7-4M8 20l-3-3-3 3M5 17c2 3 5 4 7 4",
    sliders:
      "M3 6h4m4 0h10M3 12h10m4 0h4M3 18h5m4 0h9M7 4h4v4H7ZM13 10h4v4h-4ZM8 16h4v4H8Z",
    search: "M10 3a7 7 0 1 0 .01 0M15 15l6 6",
    close: "m6 6 12 12M18 6 6 18",
    expand: "M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6",
    collapse: "M10 4v6H4M20 10h-6V4M14 20v-6h6M4 14h6v6",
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

export function ContextBar({
  page,
  source,
}: {
  page: string;
  source: "local" | "demo" | "iceberg";
}) {
  return (
    <div className="context-bar">
      <div className="pair">
        <span className="lake-mark">
          <Icon name="stack" size={14} />
        </span>
        <strong>Event Lake</strong>
        <span className="path-segment">
          <span>/</span> Product analytics
        </span>
        <span className="path-segment">
          <span>/</span> {page}
        </span>
      </div>
      <span className="source">
        <Icon name="database" size={13} />
        {source === "demo"
          ? "Demo data"
          : source === "iceberg"
            ? "Iceberg · DuckDB"
            : "Local"}
      </span>
    </div>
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
    bars || days.length === 1
      ? ((i + 0.5) * 100) / days.length
      : (i * 100) / (days.length - 1);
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
                column
                  ? Math.floor(((e.clientX - r.left) * days.length) / r.width)
                  : Math.round(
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
            className={
              "xtick" + (j === 1 || j === idx.length - 2 ? " span-tick" : "")
            }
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
              gap: 0,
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
                  padding: "0 0.28%",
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
                      stopOpacity={series.length === 1 ? 0.42 : 0.12}
                    />
                    <stop offset="1" stopColor={s.color} stopOpacity=".04" />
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
            {!column &&
              series.map((s, i) => (
                <i
                  key={i}
                  className="point"
                  style={{
                    background: s.color,
                    left: pos(hot) + "%",
                    bottom: (s.values[hot] / high) * 100 + "%",
                  }}
                />
              ))}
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
  groups,
}: {
  steps: string[];
  counts: number[];
  groups?: { label: string; counts: number[]; color: string }[];
}) {
  const base = counts[0];
  return (
    <div className="funnel-plot">
      {groups && (
        <div className="legend">
          {groups.map((g) => (
            <span key={g.label}>
              <i className="dot" style={{ background: g.color }} />
              {g.label} · {fmt(g.counts[0])}
            </span>
          ))}
        </div>
      )}
      <div className="funnel">
        {steps.map((name, i) => (
          <div className="fstep" key={i}>
            <div className="barslot">
              {(groups || [{ label: name, counts, color: colors[0] }]).map(
                (g, index) => (
                  <div
                    className="fbar"
                    key={index}
                    title={
                      g.label +
                      " · " +
                      fmt(g.counts[i]) +
                      " of " +
                      fmt(g.counts[0]) +
                      " people · " +
                      pct(g.counts[i], g.counts[0])
                    }
                  >
                    <i
                      style={{
                        background: g.color,
                        height:
                          (g.counts[0]
                            ? (100 * g.counts[i]) / g.counts[0]
                            : 0) + "%",
                      }}
                    />
                  </div>
                ),
              )}
            </div>
            <div className="flabel" title={name}>
              <span className="stepno">{i + 1}</span> {name}
            </div>
            <div className="fcount">
              <strong>{fmt(counts[i])}</strong>{" "}
              <span>{pct(counts[i], base)}</span>
            </div>
            <small>
              {!i ? "Entered" : fmt(counts[i - 1] - counts[i]) + " dropped"}
            </small>
          </div>
        ))}
      </div>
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
