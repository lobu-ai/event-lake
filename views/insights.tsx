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
import { funnel, retention, offsets } from "./metrics.ts";
import { Paths, Stickiness, Lifecycle } from "./behavior.tsx";
import {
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
function Trend({
  events,
  cfg,
  change,
  start,
  end,
}: {
  events: LakeEvent[];
  cfg: Config;
  change: Update;
  start: number;
  end: number;
}) {
  const days = Array.from(
    { length: cfg.days === "yesterday" ? 1 : +cfg.days },
    (_, i) => date(start + i * day),
  );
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
  const data = groups.slice(0, 7).map(({ label, items, total }, i) => {
    const buckets = days.map(() => [] as LakeEvent[]);
    for (const e of items) buckets[Math.floor((e.at - start) / day)]?.push(e);
    return {
      label,
      values: buckets.map((v) => measure(v)),
      color: colors[i],
      total,
    };
  });
  const [selected, select] = useState<string | null>(null);
  const chosen = groups.find((s) => s.label === selected)?.items ?? [];
  return (
    <section className="panel">
      <div className="row">
        <h2>
          {cfg.measure === "events" ? "Total events" : "Unique users"} ·{" "}
          {short(date(start))} – {short(date(end))}
        </h2>
        <div className="pair">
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
          {groups.length > 7 && (
            <p className="muted">
              Showing the top 7 of {groups.length} series.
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
          {chosen.length > 0 ? (
            <People ids={Array.from(new Set(chosen.map((e) => e.person)))} />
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
function People({ ids }: { ids: string[] }) {
  const { openLink } = useHost();
  const [failed, setFailed] = useState(false);
  return (
    <div style={{ marginTop: 12 }}>
      <b>{fmt(ids.length)} users</b>
      <p className="muted">
        Pseudonymous IDs{ids.length > 20 ? " · first 20 shown" : ""}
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
function Conversion({
  events,
  steps,
  deadline,
}: {
  events: LakeEvent[];
  steps: string[];
  deadline: string;
}) {
  const { counts, people } = funnel(events, steps, Number(deadline));
  const [chosen, select] = useState(-1);
  const i = chosen > 0 && chosen < people.length ? chosen : -1;
  const reached = new Set(people[i] ?? []);
  return (
    <section className="panel">
      <div className="row">
        <h2>Ordered funnel</h2>
        <strong style={{ fontSize: 20, color: "var(--blue)" }}>
          {pct(counts[counts.length - 1], counts[0])} converted
        </strong>
      </div>
      <FunnelPlot steps={steps} counts={counts} />
      <div className="scroll" style={{ marginTop: 20 }}>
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
        <People ids={people[i - 1].filter((person) => !reached.has(person))} />
      ) : (
        <p className="muted">
          Select a drop count to inspect those users. Each step must occur
          strictly after the previous one.
        </p>
      )}
    </section>
  );
}

export default function Insights() {
  const [params, patch] = useParams();
  const cfg = toConfig(params);
  const { events, limited, refetch, error, loading } = useExplorer();
  const settings = useQuery<{ metadata: { steps: string[]; demo: boolean } }[]>(
    sql`SELECT metadata FROM entities WHERE entity_type='lake-window' AND slug='lake-month' LIMIT 1`,
  );
  const configured = settings.data?.[0]?.metadata;
  const change: Update = (v) => patch(v);
  if (error || (!events.length && loading))
    return (
      <main className="lake">
        <style>{styles}</style>
        {error ? (
          <p role="alert">
            {error} <button onClick={refetch}>Retry</button>
          </p>
        ) : (
          <p>Loading activity…</p>
        )}
      </main>
    );
  const now = Date.now();
  const yesterday = cfg.days === "yesterday";
  const end = yesterday ? Math.floor(now / day) * day - 1 : now;
  const start =
    (Math.floor(end / day) - (yesterday ? 1 : Number(cfg.days)) + 1) * day;
  const names = Array.from(new Set(events.map((e) => e.name))).sort();
  const steps = fromSteps(
    cfg.sequence,
    configured?.steps ?? ["signup", "connect", "run"],
  );
  const kind = cfg.kind;
  const filtered = events.filter(
    (e) =>
      (!cfg.channel || e.channel === cfg.channel) &&
      (!cfg.plan || e.plan === cfg.plan) &&
      e.at <= end,
  );
  const inside = filtered.filter((e) => e.at >= start);
  const first = cfg.first || steps[0],
    last = cfg.last || steps[steps.length - 1];
  const startEvent =
    cfg.startEvent ||
    (names.includes("landing")
      ? "landing"
      : (names.find((n) => n !== "$identify") ?? ""));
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
    const values = Array.from(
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
  .editor{margin-bottom:14px;display:flex;gap:11px;flex-wrap:wrap;align-items:center}
  .seq{display:flex;align-items:center;gap:0}.seq select{max-width:180px;border-radius:0 5px 5px 0}.seq span{background:#eaf0ff;color:var(--blue);padding:6px 10px;height:32px;border-radius:5px 0 0 5px;font-weight:650;border:1px solid #cbd7ff;border-right:0}
  .builder .plot{height:245px}.builder .muted{margin:6px 0}.builder .toolbar select{max-width:min(100%,200px)}.builder .fbar{height:200px}.builder .funnel{min-width:0;gap:10px}
  @media(max-width:600px){.builder .plot{height:175px}.builder .fbar{height:135px}.library{left:0;right:auto}.builder .funnel{gap:5px}.seq select{max-width:155px}}
  `}
      </style>
      <div className="titlebar">
        <div className="pair">
          <h1>Insights</h1>
          {configured?.demo && <span className="chip">Demo data</span>}
        </div>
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
        {kinds.map((k) => (
          <button
            key={k}
            aria-pressed={kind === k}
            onClick={() => change({ kind: k })}
          >
            {k}
          </button>
        ))}
      </div>
      <div className="toolbar">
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
        {dimension("channel", "Channel")}
        {dimension("plan", "Plan")}
        <button className="plain" onClick={() => change({ ...defaults, kind })}>
          Reset
        </button>
        <span className="muted push">
          {fmt(inside.length)} matching events · UTC
        </span>
        <button
          className="sq"
          aria-label="Refresh"
          onClick={() => {
            refetch();
            settings.refetch();
          }}
        >
          <Icon name="refresh" />
        </button>
      </div>
      {limited && (
        <p className="warn">
          Partial history. This analysis uses up to 10,000 events from the last
          250 deliveries. Earlier identities and first visits can be missing.
        </p>
      )}
      <div className="panel editor">
        {kind === "Funnels" ? (
          <>
            {steps.map((s, i) => (
              <label key={i} className="seq">
                <span>{i + 1}</span>
                {eventSelect(s, "Step " + (i + 1), (v) =>
                  setSteps(steps.map((x, j) => (j === i ? v : x))),
                )}
                {steps.length > 2 && (
                  <button
                    className="plain"
                    aria-label={"Remove step " + (i + 1)}
                    onClick={() => setSteps(steps.filter((_, j) => i !== j))}
                  >
                    ×
                  </button>
                )}
              </label>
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
            First time{" "}
            {eventSelect(first, "First event", (v) => change({ first: v }))}{" "}
            then returned for{" "}
            {eventSelect(last, "Return event", (v) => change({ last: v }))}
          </>
        ) : kind === "User paths" ? (
          <>
            Start session path at{" "}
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
              <select
                aria-label="Measure"
                value={cfg.measure}
                onChange={(e) => change({ measure: e.target.value })}
              >
                <option value="people">Unique users</option>
                <option value="events">Total events</option>
              </select>
            )}
          </>
        )}
      </div>
      {!events.length ? (
        <p className="panel empty">
          Capture your first event to start exploring.
        </p>
      ) : kind === "Trends" ? (
        <Trend
          events={inside}
          start={start}
          end={end}
          cfg={cfg}
          change={change}
        />
      ) : kind === "Funnels" ? (
        <Conversion events={inside} steps={steps} deadline={cfg.deadline} />
      ) : kind === "Retention" ? (
        <section className="panel">
          <h2>Retention by cohort</h2>
          <p className="muted">
            Exact UTC days after the first matching entry. Incomplete days are
            excluded from the overall rate.
          </p>
          <Heatmap
            cohorts={retention(filtered, first, last, start, end)}
            offsets={offsets}
          />
        </section>
      ) : kind === "User paths" ? (
        <Paths events={inside} event={startEvent} />
      ) : kind === "Stickiness" ? (
        <Stickiness events={inside} event={cfg.event} />
      ) : (
        <Lifecycle
          events={filtered}
          event={cfg.event}
          start={start}
          end={end}
        />
      )}
    </main>
  );
}
