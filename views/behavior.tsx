import { useMemo, useState } from "react";
import { lifecycle, paths, stickiness } from "./metrics.ts";
import type { LakeEvent } from "./source.ts";

type Selection = { events: LakeEvent[]; event: string };
const colors = ["#3461df", "#159477", "#7b55cc", "#e97937"];
const number = (n: number) => n.toLocaleString("en-US");
const amount = (n: number, one: string, many = one + "s") =>
  number(n) + " " + (n === 1 ? one : many);

const css = `
.behavior{min-width:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;container-type:inline-size}
.behavior svg{display:block;width:100%;overflow:visible;font:12px system-ui,sans-serif}
.behavior .scroll{max-width:100%;overflow:auto}
.behavior h3{margin:20px 0 8px}
.behavior p{line-height:1.5;margin-top:6px}
.behavior .legend{display:flex;align-items:center;gap:7px 16px;flex-wrap:wrap;font-size:13px;margin:15px 0}
.behavior .key{display:inline-flex;align-items:center;gap:6px}
.behavior .dot{width:9px;height:9px;display:inline-block;border-radius:3px;flex:none}
.behavior .flow{min-width:720px;max-width:1100px;margin-inline:auto}
.behavior .flow-label{fill:#23324c;font-size:14px;font-weight:600;paint-order:stroke;stroke:white;stroke-width:4;stroke-linejoin:round}
.behavior svg g[tabindex]{cursor:crosshair;transition:opacity .14s}
.behavior .flow-note{display:flex;gap:5px 14px;font-size:13px;margin:16px 0 8px;color:#46546b}
.behavior .flow-note span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.behavior .flow-note em{font-style:normal}
.behavior .sequence{white-space:normal;overflow-wrap:anywhere;min-width:222px;max-width:560px}
.behavior .sequence span{display:inline;margin-right:7px}
.behavior .sequence>span{display:inline-block;max-width:100%}
.behavior .arrow{color:#8290a8}
.behavior table{width:100%;font-variant-numeric:tabular-nums}
.behavior table :is(th,td):not(:first-child){text-align:right}
.behavior tr[data-highlight=true]{background:#edf3ff}
.behavior .axis{color:#586882;font-size:12px}
.behavior .axis.bottom{text-align:center;margin-top:2px}
.behavior .bars{padding:4px 12px 0 47px}
.behavior .bars text{fill:#60708a;font-size:12px}
.behavior .history{max-height:310px}
.behavior .history thead th{position:sticky;top:0;background:#f7f9fc;z-index:1}
.behavior .history td:first-child{white-space:nowrap}
@container (max-width: 480px){
  .behavior .flow-note{display:grid;grid-template-columns:minmax(0,1fr)}
  .behavior .bars text.extra,.behavior .flow-note em{display:none}
}
`;

type Routes = ReturnType<typeof paths>;
type Node = {
  name: string;
  x: number;
  y: number;
  count: number;
  routes: number[];
};

// Each path keeps the same thickness across columns. A shared node stacks
// its paths in adjacent slots, including sessions that end at this event.
function flowLayout(routes: Routes) {
  const total = routes.reduce((sum, r) => sum + r.count, 0);
  const scale = total ? 194 / total : 0;
  const columns: Map<string, Node>[] = [];
  const ribbons = routes.map(() => [] as string[]);
  routes.forEach(({ steps, count }, index) => {
    steps.forEach((name, col) => {
      const column = (columns[col] ??= new Map());
      const node = column.get(name) ?? {
        name,
        count: 0,
        x: 12 + col * 218,
        y: 0,
        routes: [],
      };
      node.count += count;
      node.routes.push(index);
      column.set(name, node);
    });
  });
  const gap = 42;
  const height = 254 + gap * (Math.max(1, ...columns.map((c) => c.size)) - 1);
  const previous = new Map<number, { x: number; y: number }>();
  const nodes = columns.map((column) => {
    const list = Array.from(column.values());
    const used =
      list.reduce((sum, n) => sum + n.count * scale, 0) +
      gap * (list.length - 1);
    let y = (height - used) / 2 + 10;
    for (const node of list) {
      node.y = y;
      for (const index of node.routes) {
        const from = previous.get(index);
        const h = routes[index].count * scale;
        const x = node.x;
        if (from) {
          const mid = (from.x + x) / 2;
          ribbons[index].push(
            `M${from.x} ${from.y} C${mid} ${from.y} ${mid} ${y} ${x} ${y}
             V${y + h} C${mid} ${y + h} ${mid} ${from.y + h} ${from.x} ${from.y + h} Z`,
          );
        }
        previous.set(index, { x: x + 11, y });
        y += h;
      }
      y += gap;
    }
    return list;
  });
  return { total, height, nodes, ribbons, scale };
}

function shortName(name: string) {
  const chars = Array.from(name);
  const max = /[^\x00-\x7F]/.test(name) ? 9 : 16;
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : name;
}

export function Paths({ events, event }: Selection) {
  const routes = useMemo(() => paths(events, event), [events, event]);
  const { total, height, nodes, ribbons, scale } = useMemo(
    () => flowLayout(routes),
    [routes],
  );
  const [hover, setHover] = useState<number | null>(null);
  const active = hover !== null ? routes[hover] : null;
  const describe = (route: Routes[number]) =>
    route.steps.join(" → ") + " · " + amount(route.count, "session");
  const highlight = (index: number) => ({
    tabIndex: 0,
    onMouseEnter: () => setHover(index),
    onMouseLeave: () => setHover(null),
    onFocus: () => setHover(index),
    onBlur: () => setHover(null),
  });

  return (
    <section className="panel behavior">
      <style>{css}</style>
      <h2>Session paths</h2>
      <p className="muted">
        Each session starts at the first matching event and shows up to four
        steps. Only events with a session ID count. Identity updates are
        skipped.
      </p>
      {!total ? (
        <p>No sessions matched this starting event.</p>
      ) : (
        <>
          <div className="flow-note">
            <strong>{amount(total, "session")} shown</strong>
            <span title={active ? describe(active) : undefined}>
              {active ? (
                describe(active)
              ) : nodes.length === 1 ? (
                "No later events in these sessions."
              ) : (
                <>
                  Wider bands mean more sessions.
                  <em> Hover a path to follow it.</em>
                </>
              )}
            </span>
          </div>
          <div className="scroll">
            <svg
              className="flow"
              data-chart="paths"
              viewBox={`0 0 840 ${height}`}
              aria-label="Session flow for the most common paths"
            >
              {ribbons.map(
                (parts, i) =>
                  parts.length > 0 && (
                    <g
                      key={i}
                      {...highlight(i)}
                      aria-label={describe(routes[i])}
                      fill={colors[i % colors.length]}
                      opacity={active ? (hover === i ? 0.78 : 0.075) : 0.34}
                    >
                      <title>{describe(routes[i])}</title>
                      {parts.map((d, j) => (
                        <path key={j} d={d} />
                      ))}
                    </g>
                  ),
              )}
              {nodes.map((column, i) => (
                <g key={i}>
                  <text
                    x={column[0].x}
                    y="16"
                    fill="#687994"
                    fontWeight="600"
                    letterSpacing="0.8"
                  >
                    {i === 0 ? "START" : "STEP " + (i + 1)}
                  </text>
                  {column.map(({ name, x, y, count, routes: indices }) => {
                    const h = count * scale;
                    const selected =
                      active && hover !== null && indices.includes(hover);
                    return (
                      <g key={name} opacity={active && !selected ? 0.28 : 1}>
                        <title>
                          {name} · {amount(count, "session")}
                        </title>
                        <rect
                          x={x}
                          y={y}
                          width="11"
                          height={h}
                          rx="3"
                          fill={
                            selected && hover !== null
                              ? colors[hover % colors.length]
                              : "#334967"
                          }
                        />
                        <text
                          className="flow-label"
                          x={x + 18}
                          y={y + h / 2 - 2}
                          pointerEvents="none"
                        >
                          {shortName(name)}
                          <tspan
                            x={x + 18}
                            dy="17"
                            fontSize="12"
                            fontWeight="500"
                            fill="#485a74"
                          >
                            {number(count)}
                          </tspan>
                        </text>
                      </g>
                    );
                  })}
                </g>
              ))}
            </svg>
          </div>
          <h3>Top paths</h3>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Event sequence</th>
                  <th>Sessions</th>
                  <th>Share shown</th>
                </tr>
              </thead>
              <tbody>
                {routes.map((r, i) => (
                  <tr key={i} {...highlight(i)} data-highlight={hover === i}>
                    <td className="sequence">
                      <span
                        className="dot"
                        style={{ background: colors[i % colors.length] }}
                      />
                      {r.steps.map((s, j) => (
                        <span key={j}>
                          {j > 0 && <span className="arrow">→</span>}
                          {s}
                        </span>
                      ))}
                    </td>
                    <td>{number(r.count)}</td>
                    <td>{((100 * r.count) / total).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">
            Shares use only the sessions in the top 12 paths. Today’s UTC data
            is incomplete.
          </p>
        </>
      )}
    </section>
  );
}

type Bar = { label: string; tick: string; values: number[] };
type Series = { label: string; color: string };

function Bars({
  kind,
  rows,
  series,
  axis,
}: {
  kind: "lifecycle" | "stickiness";
  rows: Bar[];
  series: Series[];
  axis: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const active = rows[hover ?? -1] ?? rows.at(-1);
  if (!active) return <p>No activity in this period.</p>;
  const top = Math.max(
    1,
    ...rows.map((r) => r.values.reduce((sum, n) => sum + Math.max(n, 0), 0)),
  );
  const bottom = Math.min(0, ...rows.map((r) => Math.min(...r.values)));
  const rough = (top - bottom) / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = Math.max(
    1,
    ([1, 2, 5, 10].find((n) => n * power >= rough) ?? 10) * power,
  );
  const max = Math.ceil(top / unit) * unit;
  const min = Math.floor(bottom / unit) * unit;
  const y = (value: number) => 12 + (214 * (max - value)) / (max - min);
  const ticks = Array.from(
    { length: 1 + Math.round((max - min) / unit) },
    (_, i) => max - i * unit,
  );
  const width = 100 / rows.length;
  const stride = Math.ceil(rows.length / (kind === "lifecycle" ? 6 : 12));
  const details = (r: Bar) =>
    [
      r.label,
      ...series.map((s, i) => s.label + " " + number(Math.abs(r.values[i]))),
    ].join(" · ");

  return (
    <>
      <div className="legend">
        <strong>{active.label}</strong>
        {series.map((s, i) => (
          <span key={s.label} className="key">
            <span className="dot" style={{ background: s.color }} />
            {s.label} <b>{number(Math.abs(active.values[i]))}</b>
          </span>
        ))}
      </div>
      <div className="axis">People</div>
      <div className="scroll">
        <div
          className="bars"
          style={{ minWidth: Math.max(210, rows.length * 7 + 59) }}
        >
          <svg height="255" data-chart={kind} aria-label={"People by " + axis}>
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1="0"
                  x2="100%"
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke={tick === 0 ? "#7c8ea9" : "#e3e9f2"}
                  strokeDasharray={tick === 0 ? undefined : "3 3"}
                />
                <text x="-9" y={y(tick) + 4} textAnchor="end">
                  {number(tick)}
                </text>
              </g>
            ))}
            {rows.map((r, i) => {
              let positive = 0;
              const x = (i + 0.5) * width;
              return (
                <g
                  key={r.label}
                  tabIndex={0}
                  aria-label={details(r)}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  opacity={hover === null || hover === i ? 1 : 0.54}
                >
                  <title>{details(r)}</title>
                  <rect
                    x={i * width + "%"}
                    y="0"
                    width={width + "%"}
                    height="229"
                    fill="transparent"
                  />
                  {r.values.map((n, j) => {
                    if (!n) return null;
                    const base = n < 0 ? 0 : positive;
                    if (n > 0) positive += n;
                    const w = Math.min(width * 0.69, 12);
                    return (
                      <rect
                        key={j}
                        x={x - w / 2 + "%"}
                        width={w + "%"}
                        fill={series[j].color}
                        y={y(Math.max(base, base + n))}
                        height={Math.abs(y(base + n) - y(base))}
                      />
                    );
                  })}
                  {kind === "stickiness" &&
                    r.values[0] > 0 &&
                    rows.length < 14 && (
                      <text
                        x={x + "%"}
                        y={y(r.values[0]) - 5}
                        textAnchor="middle"
                        className="extra"
                      >
                        {number(r.values[0])}
                      </text>
                    )}
                  {i % stride === 0 && (
                    <text
                      x={x + "%"}
                      y="247"
                      textAnchor="middle"
                      className={i % (2 * stride) === 0 ? "" : "extra"}
                    >
                      {r.tick}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>
      <div className="axis bottom">{axis}</div>
    </>
  );
}

export function Stickiness({ events, event }: Selection) {
  const distribution = useMemo(
    () => stickiness(events, event),
    [events, event],
  );
  const people = distribution.reduce((sum, r) => sum + r.people, 0);
  const byDay = new Map(distribution.map((r) => [r.days, r.people]));
  const rows = Array.from(
    { length: distribution.at(-1)?.days ?? 0 },
    (_, i) => ({
      tick: String(i + 1),
      label: amount(i + 1, "active day"),
      values: [byDay.get(i + 1) ?? 0],
    }),
  );
  return (
    <section className="panel behavior">
      <style>{css}</style>
      <h2>Stickiness</h2>
      <p className="muted">
        {amount(people, "person", "people")} had matching activity. Each person
        counts once at their exact number of active UTC days. Today’s count can
        still change.
      </p>
      <Bars
        kind="stickiness"
        rows={rows}
        series={[{ label: "People", color: colors[0] }]}
        axis="Active days per person"
      />
    </section>
  );
}

const stages = [
  { label: "New", color: colors[0] },
  { label: "Returning", color: colors[1] },
  { label: "Resurrected", color: colors[2] },
  { label: "Dormant", color: "#dc5348" },
];

export function Lifecycle({
  events,
  event,
  start,
  end,
}: Selection & { start: number; end: number }) {
  const data = useMemo(
    () => lifecycle(events, event, start, end),
    [events, event, start, end],
  );
  const rows = data.map((r) => ({
    label: r.day,
    tick: r.day.slice(5),
    values: [r.fresh, r.returning, r.resurrected, -r.dormant],
  }));
  return (
    <section className="panel behavior">
      <style>{css}</style>
      <h2>Lifecycle</h2>
      <p className="muted">
        New people appear for the first time in the loaded history. Returning
        people were active yesterday. Resurrected people came back after a gap.
      </p>
      <Bars kind="lifecycle" rows={rows} series={stages} axis="Date (UTC)" />
      <p className="muted">
        Dormant people were active the previous day and absent on the selected
        day. Their bars extend below zero. Today’s count can fall until midnight
        UTC.
      </p>
      <h3>Daily counts</h3>
      <div className="scroll history">
        <table>
          <thead>
            <tr>
              <th>Date (UTC)</th>
              {stages.map((s) => (
                <th key={s.label}>{s.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows
              .slice()
              .reverse()
              .map((r) => (
                <tr key={r.label}>
                  <td>{r.label}</td>
                  {r.values.map((v, i) => (
                    <td key={i}>{number(Math.abs(v))}</td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
