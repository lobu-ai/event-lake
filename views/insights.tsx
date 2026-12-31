import {
  defineView,
  sql,
  useQuery,
  useParams,
  useHost,
  useAction,
} from "@lobu/views";
import { useState } from "react";
import { styles } from "./styles.ts";
import { type LakeEvent, useExplorer } from "./source.ts";
import {
  funnel,
  retention,
  offsets,
  paths,
  stickiness,
  lifecycle,
} from "./metrics.ts";
import { type Insight, useInsight } from "./remote.ts";
import { Paths, Stickiness, Lifecycle } from "./behavior.tsx";
import {
  ContextBar,
  Icon,
  TimePlot,
  Heatmap,
  FunnelPlot,
  colors,
  pct,
  fmt,
  short,
} from "./charts.tsx";

const kinds = [
  "Trends",
  "Funnels",
  "Retention",
  "User paths",
  "Stickiness",
  "Lifecycle",
];
const kindIcons = [
  "chart",
  "funnel",
  "retention",
  "paths",
  "bars",
  "lifecycle",
];
const day = 86400000;
const date = (n: number) => new Date(n).toISOString().slice(0, 10);
const defaults = {
  kind: "Trends",
  days: "30",
  channel: "",
  plan: "",
  event: "",
  measure: "people",
  split: "",
  chart: "line",
  sequence: "",
  deadline: "0",
  group: "",
  first: "",
  last: "",
  startEvent: "",
};
type Config = typeof defaults;
export const view = defineView({
  key: "insights",
  name: "Insights",
  description:
    "Explore product usage, build a funnel and save the definition for the team.",
  attach: [{ workspace: true }, { collection: "lake-board" }],
  params: {
    kind: { type: "string", default: "Trends" },
    days: { type: "string", default: "30" },
    channel: { type: "string", default: "" },
    plan: { type: "string", default: "" },
    event: { type: "string", default: "" },
    measure: { type: "string", default: "people" },
    split: { type: "string", default: "" },
    chart: { type: "string", default: "line" },
    sequence: { type: "string", default: "" },
    deadline: { type: "string", default: "0" },
    group: { type: "string", default: "" },
    first: { type: "string", default: "" },
    last: { type: "string", default: "" },
    startEvent: { type: "string", default: "" },
  },
  actions: {
    save: { updates: { entityType: "lake-board", fields: ["saved"] } },
  },
});
type Stored = { title: string; config: string };
type Board = { id: number; metadata: { saved: Stored[] } };
function toConfig(obj: unknown): Config {
  const cfg = { ...defaults };
  if (typeof obj !== "object" || obj === null) return cfg;
  for (const k of Object.keys(defaults) as (keyof Config)[]) {
    const raw = (obj as Record<string, unknown>)[k];
    if (typeof raw === "string") cfg[k] = raw;
  }
  if (!kinds.includes(cfg.kind)) cfg.kind = "Trends";
  if (!["1", "yesterday", "7", "14", "30"].includes(cfg.days)) cfg.days = "30";
  if (!["0", "1", "7", "14"].includes(cfg.deadline)) cfg.deadline = "0";
  return cfg;
}
function fromSteps(value: string, fallback: string[]): string[] {
  try {
    const result = JSON.parse(value);
    if (
      Array.isArray(result) &&
      result.length >= 2 &&
      result.length <= 5 &&
      result.every((s) => typeof s === "string" && s.length > 0)
    )
      return result;
  } catch {}
  return fallback;
}
function Library({
  cfg,
  change,
}: {
  cfg: Config;
  change: (c: Config) => void;
}) {
  const [menu, toggle] = useState<"off" | "save" | "list">("off");
  const [name, rename] = useState("");
  const [notice, say] = useState("");
  const [busy, sending] = useState(false);
  const query = useQuery<Board[]>(
    sql`SELECT id,metadata FROM entities WHERE entity_type='lake-board' AND slug='product-insights' LIMIT 1`,
  );
  const save = useAction("save");
  const board = query.data?.[0];
  const saved = board?.metadata.saved ?? [];
  const ready =
    board &&
    !query.truncated &&
    !query.truncatedColumns?.length &&
    !query.error;
  const matches = saved.some((s) => s.title === name.trim());
  async function write(next: Stored[], message: string) {
    if (!ready || busy) return;
    if (next.length > 10) {
      say("Remove an insight before saving another. The workspace holds ten.");
      return;
    }
    if (
      next.some((s) => s.config.length > 1600) ||
      new TextEncoder().encode(JSON.stringify(next)).length > 14000
    ) {
      say(
        "These settings exceed the workspace size limit. Shorten your selection.",
      );
      return;
    }
    sending(true);
    say("");
    try {
      const r = await save(
        { entity_id: board.id, set: { saved: next } },
        { expected: { saved } },
      );
      if (!r.ok) {
        say(r.error || "Could not save. Refresh the list and try again.");
        return;
      }
      if ((r.result as { pendingApproval?: unknown })?.pendingApproval) {
        say("Waiting for workspace approval.");
        return;
      }
      say(message);
      toggle("off");
      rename("");
    } catch {
      say("Save not confirmed. Check the saved list before retrying.");
    } finally {
      query.refetch();
      sending(false);
    }
  }
  return (
    <div className="actions collection">
      <button
        onClick={() => {
          toggle(menu === "list" ? "off" : "list");
          say("");
          query.refetch();
        }}
      >
        <Icon name="list" />
        Saved ({saved.length})
      </button>
      <button
        className="primary"
        onClick={() => {
          toggle(menu === "save" ? "off" : "save");
          say("");
        }}
      >
        <Icon name="save" />
        Save insight
      </button>
      {menu !== "off" && (
        <div className="panel library">
          <div className="row">
            <h2>{menu === "save" ? "Save to workspace" : "Saved insights"}</h2>
            <button className="plain" onClick={() => toggle("off")}>
              Close
            </button>
          </div>
          {!ready ? (
            <p className="muted">
              {query.loading
                ? "Loading…"
                : "Check that the dashboard record has synced."}
            </p>
          ) : menu === "save" ? (
            <>
              <input
                aria-label="Insight title"
                placeholder="Name this insight"
                maxLength={70}
                value={name}
                onChange={(e) => rename(e.target.value)}
              />
              <p className="muted">
                Save the event choices, date range and filters. Results update
                as data arrives.
              </p>
              <button
                disabled={busy || !name.trim()}
                className="primary"
                onClick={() =>
                  write(
                    [
                      ...saved.filter((s) => s.title !== name.trim()),
                      { title: name.trim(), config: JSON.stringify(cfg) },
                    ],
                    "Insight saved",
                  )
                }
              >
                {matches ? "Replace same title" : "Save"}
              </button>
            </>
          ) : saved.length ? (
            saved.map((s, i) => (
              <div className="row" key={i}>
                <button
                  className="plain saved-link"
                  onClick={() => {
                    try {
                      change(toConfig(JSON.parse(s.config)));
                      toggle("off");
                      say("");
                    } catch {
                      say("This saved definition is unreadable.");
                    }
                  }}
                >
                  {s.title}
                </button>
                <button
                  className="small"
                  disabled={busy}
                  onClick={() =>
                    write(
                      saved.filter((_, j) => i !== j),
                      "Insight removed",
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ))
          ) : (
            <p className="muted">No saved insights yet.</p>
          )}
          {notice && <p role="status">{notice}</p>}
        </div>
      )}
      {menu === "off" && notice && (
        <span className="muted" role="status">
          {notice}
        </span>
      )}
    </div>
  );
}
type Update = (patch: Partial<Config>) => void;
function localTrends(
  events: LakeEvent[],
  cfg: Config,
  start: number,
  days: string[],
) {
  const series = new Map<string, LakeEvent[]>();
  const measure = (list: LakeEvent[]) =>
    cfg.measure === "events"
      ? list.length
      : new Set(list.map((e) => e.person)).size;
  for (const e of events) {
    if (cfg.event && cfg.event !== e.name) continue;
    const key =
      cfg.split === "channel"
        ? (e.channel ?? "Unknown")
        : cfg.split === "plan"
          ? (e.plan ?? "Unknown")
          : cfg.split === "event"
            ? e.name
            : cfg.event || "All events";
    if (!series.has(key)) series.set(key, []);
    series.get(key)!.push(e);
  }
  const groups = Array.from(series, ([label, items]) => ({
    label,
    items,
    total: measure(items),
  })).sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  const data = groups.slice(0, 7).map(({ label, items, total }) => {
    const buckets = days.map(() => [] as LakeEvent[]);
    for (const e of items) buckets[Math.floor((e.at - start) / day)]?.push(e);
    const users = [...new Set(items.map((e) => e.person))];
    return {
      label,
      values: buckets.map(measure),
      total,
      people: users.slice(0, 20),
      users: users.length,
    };
  });
  return { trends: data, seriesCount: groups.length };
}

function Trend({
  trends,
  seriesCount,
  days,
  cfg,
  change,
}: {
  trends: NonNullable<Insight["trends"]>;
  seriesCount: number;
  days: string[];
  cfg: Config;
  change: Update;
}) {
  const data = trends.map((s, i) => ({
    ...s,
    color: colors[i % colors.length],
  }));
  const [selected, select] = useState<string | null>(null);
  const chosen = trends.find((s) => s.label === selected);
  return (
    <section className="panel">
      <div className="row">
        <h2>
          {cfg.measure === "events" ? "Total events" : "Unique users"} ·{" "}
          {short(days[0])} – {short(days[days.length - 1])}
        </h2>
        <div className="pair">
          <select
            aria-label="Trend chart"
            value={cfg.chart}
            onChange={(e) => change({ chart: e.target.value })}
          >
            <option value="line">Line chart</option>
            <option value="bars">Bar chart</option>
          </select>
        </div>
      </div>
      {!data.length ? (
        <p className="empty">No events match these filters.</p>
      ) : (
        <>
          <TimePlot series={data} days={days} bars={cfg.chart === "bars"} />
          <h3 className="result-title">Detailed results</h3>
          {seriesCount > 7 && (
            <p className="muted">
              Showing the top 7 of {fmt(seriesCount)} series.
            </p>
          )}
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Series</th>
                  <th className="num">Period total</th>
                  <th className="num">Daily average</th>
                  <th className="num">Peak</th>
                </tr>
              </thead>
              <tbody>
                {data.map((s) => (
                  <tr key={s.label}>
                    <td>
                      <button
                        className="plain"
                        onClick={() =>
                          select(selected === s.label ? null : s.label)
                        }
                      >
                        <i className="dot" style={{ background: s.color }} />
                        {s.label}
                      </button>
                    </td>
                    <td className="num">{fmt(s.total)}</td>
                    <td className="num">
                      {(
                        s.values.reduce((a, b) => a + b, 0) / s.values.length
                      ).toFixed(1)}
                    </td>
                    <td className="num">{fmt(Math.max(...s.values))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {chosen ? (
            <People ids={chosen.people} total={chosen.users} />
          ) : (
            <p className="muted">
              Select a series to inspect its users. A user can appear in more
              than one series.
            </p>
          )}
        </>
      )}
    </section>
  );
}
function People({ ids, total }: { ids: string[]; total: number }) {
  const { openLink } = useHost();
  const [failed, setFailed] = useState(false);
  return (
    <div style={{ marginTop: 12 }}>
      <b>{fmt(total)} users</b>
      <p className="muted">
        Pseudonymous IDs
        {total > ids.length ? " · " + fmt(ids.length) + " shown" : ""}
      </p>
      <div className="pair" style={{ marginTop: 7 }}>
        {ids.slice(0, 20).map((id) => (
          <button
            className="small person-link"
            key={id}
            title="Open person timeline"
            onClick={() => {
              setFailed(false);
              void openLink(
                "event-explorer?person=" + encodeURIComponent(id),
              ).catch(() => setFailed(true));
            }}
          >
            <code>{id}</code>
          </button>
        ))}
      </div>
      {failed && (
        <p role="alert">
          Search this ID in the event explorer to see the timeline.
        </p>
      )}
    </div>
  );
}
function cohortBreakdown(
  events: LakeEvent[],
  entry: string,
  people: string[][],
  key: "channel" | "plan",
) {
  const values = new Map<string, string>();
  const counts = new Map<string, number[]>();
  for (const e of events) {
    if (e.name === entry && !values.has(e.person))
      values.set(e.person, e[key] || "Unknown");
  }
  people.forEach((stage, i) => {
    for (const id of stage) {
      const label = values.get(id) || "Unknown";
      const row = counts.get(label) || people.map(() => 0);
      row[i]++;
      counts.set(label, row);
    }
  });
  return Array.from(counts, ([label, counts]) => ({ label, counts })).sort(
    (a, b) => b.counts[0] - a.counts[0] || a.label.localeCompare(b.label),
  );
}

function localFunnel(
  events: LakeEvent[],
  steps: string[],
  deadline: string,
  group: string,
) {
  const { counts, people } = funnel(events, steps, Number(deadline));
  // Attribute each person once, using their first matched entry. Future changes
  // to the label must not count the same journey in multiple groups.
  const groups =
    group === "channel" || group === "plan"
      ? cohortBreakdown(events, steps[0], people, group)
      : [];
  const drops = people.map((stage, i) => {
    if (!i) return [];
    const reached = new Set(stage);
    return people[i - 1].filter((person) => !reached.has(person)).slice(0, 20);
  });
  return { counts, groups, drops };
}

function Conversion({
  result,
  steps,
  group,
}: {
  result: NonNullable<Insight["funnel"]>;
  steps: string[];
  group: string;
}) {
  const { counts, drops } = result;
  const groups = result.groups.length
    ? result.groups.map((row, i) => ({
        ...row,
        color: colors[i % colors.length],
      }))
    : undefined;
  const [chosen, select] = useState(-1);
  const i = chosen > 0 && chosen < counts.length ? chosen : -1;
  return (
    <section className="panel">
      <div className="row">
        <h2>Ordered funnel</h2>
        <strong style={{ fontSize: 20, color: "var(--blue)" }}>
          {pct(counts[counts.length - 1], counts[0])} converted
        </strong>
      </div>
      <FunnelPlot steps={steps} counts={counts} groups={groups} />
      {groups && groups.length > 0 && (
        <>
          <p className="muted">
            Bars show conversion within each {group} at first entry. Step totals
            cover all entrants.
          </p>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>First {group}</th>
                  {steps.map((name, i) => (
                    <th key={i} className="num">
                      {name}
                    </th>
                  ))}
                  <th className="num">Converted</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.label}>
                    <td>
                      <i className="dot" style={{ background: g.color }} />{" "}
                      {g.label}
                    </td>
                    {g.counts.map((n, i) => (
                      <td key={i} className="num">
                        {fmt(n)}
                      </td>
                    ))}
                    <td className="num">
                      <b>{pct(g.counts[g.counts.length - 1], g.counts[0])}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <h3 className="result-title">Detailed results</h3>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Step</th>
              <th className="num">Users</th>
              <th className="num">Converted from previous</th>
              <th className="num">Dropped</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((s, j) => (
              <tr key={j}>
                <td>
                  {j + 1}. {s}
                </td>
                <td className="num">{fmt(counts[j])}</td>
                <td className="num">
                  {j ? pct(counts[j], counts[j - 1]) : "—"}
                </td>
                <td className="num">
                  {j ? (
                    <button
                      className="plain small"
                      onClick={() => select(i === j ? -1 : j)}
                    >
                      {fmt(counts[j - 1] - counts[j])} users
                    </button>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {i > 0 ? (
        <People ids={drops[i]} total={counts[i - 1] - counts[i]} />
      ) : (
        <p className="muted">
          Select a drop count to inspect those users. Each step must occur
          strictly after the previous one.
        </p>
      )}
    </section>
  );
}

type Query = Config & { steps: string[] };
function localInsight(
  events: LakeEvent[],
  cfg: Query,
  days: string[],
  start: number,
  end: number,
): Insight {
  const filtered = events.filter(
    (e) =>
      (!cfg.channel || e.channel === cfg.channel) &&
      (!cfg.plan || e.plan === cfg.plan) &&
      e.at <= end,
  );
  const inside = filtered.filter((e) => e.at >= start);
  const matched = inside.length;
  switch (cfg.kind) {
    case "Trends":
      return { matched, ...localTrends(inside, cfg, start, days) };
    case "Funnels":
      return {
        matched,
        funnel: localFunnel(inside, cfg.steps, cfg.deadline, cfg.group),
      };
    case "Retention":
      return {
        matched,
        cohorts: retention(filtered, cfg.first, cfg.last, start, end),
      };
    case "User paths":
      return { matched, paths: paths(inside, cfg.startEvent) };
    case "Stickiness":
      return { matched, stickiness: stickiness(inside, cfg.event) };
    default:
      return { matched, lifecycle: lifecycle(filtered, cfg.event, start, end) };
  }
}

function Results({
  data,
  cfg,
  days,
  change,
  retry,
}: {
  data: Insight;
  cfg: Query;
  days: string[];
  change: Update;
  retry: () => void;
}) {
  if (
    cfg.kind === "Trends" &&
    data.trends &&
    data.seriesCount != null &&
    data.trends.every((row) => row.values.length === days.length)
  )
    return (
      <Trend
        trends={data.trends}
        seriesCount={data.seriesCount}
        days={days}
        cfg={cfg}
        change={change}
      />
    );
  if (
    cfg.kind === "Funnels" &&
    data.funnel &&
    data.funnel.counts.length === cfg.steps.length &&
    data.funnel.drops.length === cfg.steps.length
  )
    return (
      <Conversion result={data.funnel} steps={cfg.steps} group={cfg.group} />
    );
  if (cfg.kind === "Retention" && data.cohorts)
    return (
      <section className="panel">
        <h2>Retention by cohort</h2>
        <p className="muted">
          Exact UTC days after the first matching entry. Incomplete days are
          excluded from the overall rate.
        </p>
        <Heatmap cohorts={data.cohorts} offsets={offsets} />
      </section>
    );
  if (cfg.kind === "User paths" && data.paths)
    return <Paths routes={data.paths} />;
  if (cfg.kind === "Stickiness" && data.stickiness)
    return <Stickiness distribution={data.stickiness} />;
  if (cfg.kind === "Lifecycle" && data.lifecycle)
    return <Lifecycle data={data.lifecycle} />;
  return (
    <p role="alert">
      This insight is incomplete. <button onClick={retry}>Retry</button>
    </p>
  );
}

export default function Insights() {
  const [params, patch] = useParams();
  const cfg = toConfig(params);
  const { events, limited, refetch, error, loading, source, options } =
    useExplorer(true);
  const settings = useQuery<{ metadata: { steps: string[]; demo: boolean } }[]>(
    sql`SELECT metadata FROM entities WHERE entity_type='lake-window' AND slug='lake-month' LIMIT 1`,
  );
  const configured = settings.data?.[0]?.metadata;
  const change: Update = (v) => patch(v);
  const now = Date.now();
  const yesterday = cfg.days === "yesterday";
  const end = yesterday ? Math.floor(now / day) * day - 1 : now;
  const start =
    (Math.floor(end / day) - (yesterday ? 1 : Number(cfg.days)) + 1) * day;
  const names = options
    ? options.map((o) => o.name).sort()
    : Array.from(new Set(events.map((e) => e.name))).sort();
  const steps = fromSteps(
    cfg.sequence,
    configured?.steps ?? ["signup", "connect", "run"],
  );
  const kind = cfg.kind;
  const first = cfg.first || steps[0],
    last = cfg.last || steps[steps.length - 1];
  const startEvent =
    cfg.startEvent ||
    (names.includes("landing")
      ? "landing"
      : (names.find((n) => n !== "$identify") ?? ""));
  const query = { ...cfg, steps, first, last, startEvent };
  const remote = useInsight(source, query);
  const iceberg = source === "iceberg";
  const days = Array.from(
    { length: yesterday ? 1 : Number(cfg.days) },
    (_, i) => date(start + i * day),
  );
  // In Iceberg mode, both selector options and chart data come from DuckDB.
  const problem = error || (iceberg ? remote.error : null);
  const pending = (!events.length && loading) || (iceberg && remote.loading);
  const data =
    problem || pending
      ? null
      : iceberg
        ? remote.data
        : localInsight(events, query, days, start, end);
  const refresh = () => {
    refetch();
    settings.refetch();
    if (iceberg) remote.refetch();
  };
  function eventSelect(
    value: string,
    label: string,
    set: (v: string) => void,
    all = false,
    skipIdentify = false,
  ) {
    return (
      <select
        aria-label={label}
        value={value}
        onChange={(e) => set(e.target.value)}
      >
        {all && <option value="">All events</option>}
        {value && !names.includes(value) && <option>{value}</option>}
        {names
          .filter((n) => !skipIdentify || n !== "$identify")
          .map((n) => (
            <option key={n}>{n}</option>
          ))}
      </select>
    );
  }
  function dimension(k: "channel" | "plan", label: string) {
    const values = options
      ? (options[0]?.[k] ?? [])
      : Array.from(
          new Set(events.map((e) => e[k]).filter((s): s is string => !!s)),
        ).sort();
    return (
      <select
        aria-label={label}
        value={cfg[k]}
        onChange={(e) => change({ [k]: e.target.value })}
      >
        <option value="">All {label.toLowerCase()}s</option>
        {cfg[k] && !values.includes(cfg[k]) && <option>{cfg[k]}</option>}
        {values.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    );
  }
  const setSteps = (list: string[]) =>
    change({ sequence: JSON.stringify(list) });
  return (
    <main className="lake builder">
      <style>
        {styles +
          `
  .collection{position:relative}.library{position:absolute;right:0;top:38px;z-index:5;width:min(330px,calc(100vw - 32px));box-shadow:0 10px 35px #292b401c;display:grid;gap:10px}.saved-link{white-space:normal;text-align:left;height:auto;max-width:64%}
  .workspace-grid{display:grid;grid-template-columns:clamp(240px,27%,315px) minmax(0,1fr);gap:12px;align-items:start}
  .editor{padding:0;overflow:hidden}
  .editor-head{padding:8px 12px 8px 15px;background:#fafaf8}
  .query-section{display:flex;flex-direction:column;gap:8px;padding:13px 14px 15px;border-top:1px solid #e5e5e0}
  .query-section h3:not(:first-child){margin-top:6px}
  .query-section select{width:100%;text-overflow:ellipsis}
  .query-section button:not(.plain){color:var(--blue);font-size:12px;border-style:dashed;box-shadow:none}
  .seq{display:flex;align-items:center;gap:0;min-width:0}
  .seq select{border-radius:0 5px 5px 0;flex:1}
  .seq span{display:grid;place-items:center;background:#eaf0ff;color:var(--blue);width:30px;height:32px;border-radius:5px 0 0 5px;font-weight:650;border:1px solid #cbd7ff;border-right:0}
  .seq button.plain{color:#787877;padding:0 1px;margin-left:4px}
  .builder .plot{height:245px}.builder p.muted{margin:8px 0}
  .builder .toolbar select{max-width:min(100%,200px)}
  .builder .fbar{height:184px}.builder .funnel{min-width:0;gap:10px}
  .builder .fstep{min-width:70px}
  .result-title{margin:22px 0 9px;font-size:14px}
  .builder .pair{min-width:0}
  .builder .toolbar{gap:10px}
  @media(max-width:820px){.workspace-grid{grid-template-columns:minmax(0,1fr)}.editor{display:grid;grid-template-columns:1fr 1fr;padding:0}.editor-head{grid-column:1/-1}.query-section:first-of-type{grid-column:1/-1}.query-section{min-width:0;padding:11px}.query-section:nth-child(2){grid-column:1/-1;display:flex;flex-direction:row;flex-wrap:wrap;align-items:center}.query-section:nth-child(2) select{width:auto;max-width:min(100%,160px)}.query-section:nth-child(2) h3:not(:first-child){margin:0}.seq{max-width:100%}.query-section:nth-child(3):last-child{grid-column:1/-1;display:flex;flex-wrap:wrap;flex-direction:row;align-items:center}.query-section:nth-child(3):last-child select{width:auto;max-width:100%}}
  @media(max-width:600px){.builder .plot{height:175px}.builder .fbar{height:135px}.library{left:0;right:auto}.builder .funnel{gap:5px}.query-section:nth-child(2) h3{flex-basis:100%}.editor-head{padding:4px 9px}.query-section{gap:6px}.query-section:nth-child(2) .seq{flex: 1 1 114px}.query-section:nth-child(2) .seq select{max-width:none}}
  `}
      </style>
      <ContextBar page="Insights" source={source} />
      <div className="titlebar">
        <h1>Insights</h1>
        <Library
          cfg={{
            ...cfg,
            sequence: JSON.stringify(steps),
            first,
            last,
            startEvent,
          }}
          change={change}
        />
      </div>
      <div className="tabs">
        {kinds.map((k, i) => (
          <button
            key={k}
            aria-pressed={kind === k}
            onClick={() => change({ kind: k })}
          >
            <Icon name={kindIcons[i]} size={16} />
            {k}
          </button>
        ))}
      </div>
      <div className="toolbar">
        <span className="pair">
          <Icon name="calendar" size={15} />
          <select
            aria-label="Date range"
            value={cfg.days}
            onChange={(e) => change({ days: e.target.value })}
          >
            {["1", "yesterday", "7", "14", "30"].map((d) => (
              <option key={d} value={d}>
                {d === "1"
                  ? "Today"
                  : d === "yesterday"
                    ? "Yesterday"
                    : "Last " + d + " days"}
              </option>
            ))}
          </select>
        </span>
        <span className="muted">
          {short(date(start))}
          {start + day <= end && " – " + short(date(end))} · UTC
        </span>
        <span className="muted push">
          {data
            ? fmt(data.matched) + " matching events"
            : pending && !problem
              ? "Loading…"
              : ""}
        </span>
        <button className="sq" aria-label="Refresh" onClick={refresh}>
          <Icon name="refresh" />
        </button>
      </div>
      {limited &&
        (iceberg ? (
          <p className="muted">
            The event menu lists the 250 most frequent names. Charts cover all
            matching events in the selected period.
          </p>
        ) : (
          <p className="warn">
            Partial history. Counts use only loaded events. Earlier identity
            links and first visits can be missing.
          </p>
        ))}
      <div className="workspace-grid">
        <aside className="panel editor" aria-label="Insight settings">
          <div className="row editor-head">
            <h2 className="pair">
              <Icon name="sliders" size={16} />
              Query
            </h2>
            <button
              className="plain small"
              onClick={() => change({ ...defaults, kind })}
            >
              Reset
            </button>
          </div>
          <div className="query-section">
            {kind === "Funnels" ? (
              <>
                <h3>Funnel steps</h3>
                {steps.map((s, i) => (
                  <div key={i} className="seq">
                    <span>{i + 1}</span>
                    {eventSelect(s, "Step " + (i + 1), (v) =>
                      setSteps(steps.map((x, j) => (j === i ? v : x))),
                    )}
                    {steps.length > 2 && (
                      <button
                        className="plain"
                        aria-label={"Remove step " + (i + 1)}
                        onClick={() =>
                          setSteps(steps.filter((_, j) => i !== j))
                        }
                      >
                        <Icon name="close" size={14} />
                      </button>
                    )}
                  </div>
                ))}
                {steps.length < 5 && (
                  <button
                    onClick={() =>
                      setSteps([
                        ...steps,
                        names.find(
                          (n) => !steps.includes(n) && n !== "$identify",
                        ) ?? steps[0],
                      ])
                    }
                  >
                    + Add step
                  </button>
                )}
                <h3>Conversion window</h3>
                <select
                  aria-label="Conversion window"
                  value={cfg.deadline}
                  onChange={(e) => change({ deadline: e.target.value })}
                >
                  {["0", "1", "7", "14"].map((d) => (
                    <option key={d} value={d}>
                      {d === "0"
                        ? "Within date range"
                        : "Within " + d + (d === "1" ? " day" : " days")}
                    </option>
                  ))}
                </select>
              </>
            ) : kind === "Retention" ? (
              <>
                <h3>First event</h3>
                {eventSelect(first, "First event", (v) =>
                  change({ first: v }),
                )}{" "}
                <h3>Returned for</h3>
                {eventSelect(last, "Return event", (v) => change({ last: v }))}
              </>
            ) : kind === "User paths" ? (
              <>
                <h3>Start session path at</h3>
                {eventSelect(
                  startEvent,
                  "Path start",
                  (v) => change({ startEvent: v }),
                  false,
                  true,
                )}
              </>
            ) : (
              <>
                <h3>Series</h3>
                <label className="seq">
                  <span>A</span>
                  {eventSelect(
                    cfg.event,
                    "Event",
                    (v) => change({ event: v }),
                    true,
                  )}
                </label>
                {kind === "Trends" && (
                  <>
                    <h3>Measure</h3>
                    <select
                      aria-label="Measure"
                      value={cfg.measure}
                      onChange={(e) => change({ measure: e.target.value })}
                    >
                      <option value="people">Unique users</option>
                      <option value="events">Total events</option>
                    </select>
                  </>
                )}
              </>
            )}
          </div>
          <div className="query-section">
            <h3 className="pair">
              <Icon name="funnel" size={14} />
              Filters
            </h3>
            {dimension("channel", "Channel")}
            {dimension("plan", "Plan")}
          </div>
          {(kind === "Trends" || kind === "Funnels") && (
            <div className="query-section">
              <h3 className="pair">
                <Icon name="bars" size={14} />
                Breakdown by
              </h3>
              {kind === "Trends" ? (
                <select
                  aria-label="Breakdown"
                  value={cfg.split}
                  onChange={(e) => change({ split: e.target.value })}
                >
                  <option value="">No breakdown</option>
                  <option value="channel">Channel</option>
                  <option value="plan">Plan</option>
                  <option value="event">Event name</option>
                </select>
              ) : (
                <select
                  aria-label="Funnel breakdown"
                  value={cfg.group}
                  onChange={(e) => change({ group: e.target.value })}
                >
                  <option value="">No breakdown</option>
                  <option value="channel">First channel</option>
                  <option value="plan">First plan</option>
                </select>
              )}
            </div>
          )}
        </aside>
        {problem ? (
          <p role="alert">
            {problem} <button onClick={refresh}>Retry</button>
          </p>
        ) : pending ? (
          <p className="panel empty" role="status">
            {iceberg ? "Loading insight from Iceberg…" : "Loading activity…"}
          </p>
        ) : !data ? (
          <p role="alert">
            This insight is unavailable.{" "}
            <button onClick={refresh}>Retry</button>
          </p>
        ) : !iceberg && !events.length ? (
          <p className="panel empty">
            Capture your first event to start exploring.
          </p>
        ) : (
          <Results
            data={data}
            cfg={query}
            days={days}
            change={change}
            retry={refresh}
          />
        )}
      </div>
    </main>
  );
}
