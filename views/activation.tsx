import { defineView, sql, useHost, useQuery } from "@lobu/views";
import { useState } from "react";
import {
  ContextBar,
  colors,
  fmt,
  pct,
  short,
  FunnelPlot,
  Heatmap,
  Icon,
  Spark,
  TimePlot,
} from "./charts.tsx";
import { useDashboardSource } from "./source.ts";
import { styles } from "./styles.ts";

export const view = defineView({
  key: "activation",
  name: "Product overview",
  attach: [{ workspace: true }],
  description:
    "Track people, sessions and conversion. Open an insight to investigate a change.",
});

const periods = {
  today: "Today",
  yesterday: "Yesterday",
  week: "7 days",
  month: "30 days",
};
type Period = keyof typeof periods;
const metrics = {
  people: "Unique users",
  events: "Total events",
  sessions: "Sessions",
  accounts: "Active groups",
};
type Metric = keyof typeof metrics;
type PeriodData = Record<Metric, number> & {
  demo: boolean;
  start: string;
  end: string;
  as_of: string;
  steps: string[];
  stages: number[];
  mirror: boolean;
  pending: number;
  daily: (Record<Metric, number> & { day: string })[];
  top: { name: string; count: number }[];
  cohorts: {
    day: string;
    size: number;
    d1: number | null;
    d3: number | null;
    d7: number | null;
    d14: number | null;
  }[];
  retention: { day: string; eligible: number; returned: number }[];
};
const metricKeys = Object.keys(metrics) as Metric[];
const periodKeys = Object.keys(periods) as Period[];

export default function Dashboard() {
  const [period, select] = useState<Period>("month");
  const range = { today: "1", yesterday: "yesterday", week: "7", month: "30" }[
    period
  ];
  const [metric, choose] = useState<Metric>("people");
  const [bars, display] = useState(false);
  const [failure, failed] = useState(false);
  const { openLink } = useHost();
  const link = (href: string) => {
    failed(false);
    void openLink(href).catch(() => failed(true));
  };
  const q = useDashboardSource<PeriodData>();
  const [full, setFull] = useState("");
  const review = useQuery<
    { metadata: { day: string; finding: string; iceberg?: boolean } }[]
  >(sql`
   SELECT metadata FROM entities WHERE entity_type='lake-review' ORDER BY slug DESC LIMIT 1`);
  const data: PeriodData | undefined = q.data?.find(
    (r) => r.slug === "lake-" + period,
  )?.metadata;
  if (q.error || q.truncated || q.truncatedColumns?.length)
    return (
      <p role="alert">
        {q.error || "Incomplete dashboard data. Check the Event Lake sync."}{" "}
        <button onClick={q.refetch}>Retry</button>
      </p>
    );
  if (!data)
    return (
      <main className="lake">
        <style>{styles}</style>
        <p className="panel">
          {q.loading
            ? "Loading product activity…"
            : "Waiting for the collector to finish syncing."}{" "}
          <button onClick={q.refetch}>Refresh</button>
        </p>
      </main>
    );
  const [a, b, c] = data.stages;
  // Keep incomplete days out of the denominator even if a numeric field was defaulted in transit.
  const dayMs = 86_400_000;
  const complete = Math.floor((Date.parse(data.as_of) + 1) / dayMs);
  const offsets = [1, 3, 7, 14];
  const loss = a - b >= b - c ? 0 : 1;
  const eligible = data.retention.reduce((s, r) => s + r.eligible, 0);
  const returned = data.retention.reduce((s, r) => s + r.returned, 0);
  const values = data.daily.map((d) => d[metric]);
  const color = colors[metricKeys.indexOf(metric)];
  const latest = review.data?.[0]?.metadata;
  const lastReview =
    (latest?.iceberg === true) === (q.source === "iceberg")
      ? latest
      : undefined;
  const toggle = (id: string) => (
    <button
      className="sq"
      aria-label={full === id ? "Return to dashboard" : "Expand " + id}
      title={full === id ? "Return to dashboard" : "Expand " + id}
      onClick={() => setFull(full === id ? "" : id)}
    >
      <Icon name={full === id ? "collapse" : "expand"} size={15} />
    </button>
  );
  const heading = (kind: string, title: string) => (
    <div className="chart-heading">
      <div className="chart-label">
        {kind} · {periods[period]}
      </div>
      <h2>{title}</h2>
    </div>
  );
  return (
    <main className="lake">
      <style>
        {styles +
          `
 .duo[hidden],.duo>*[hidden]{display:none}
 .duo.focus{grid-template-columns:minmax(0,1fr)}.duo.focus .plot{height:320px}.duo.focus .fbar{height:260px}
 .duo.focus .scroll{max-height:550px!important}.duo.focus .toprow{height:41px}
 .toprow:hover{background:#f6f8fe}.toprow:hover span{text-decoration:underline}
 .dashboard-head{margin-bottom:14px}.dashboard-head h1{font-weight:680}
 .overview-name .chip{background:#ecece5;color:#5a5a54}
 .duo .panel{padding:14px}
 .duo .chart-heading{flex:1}.duo .row:first-child{gap:9px}
 .duo .legend{margin:10px 0 0}
 .duo .fsummary{margin-top:11px}
 .duo .funnel{padding-top:10px}
 .duo .muted.callout{margin:11px 0 7px}
 .duo .row .smallnum{white-space:normal}
 @media(max-width:355px){.duo .panel{padding:11px}.duo .chart-heading{flex:1 1 115px}.duo .smallnum{font-size:11px}}
 .overview-name{gap:10px}.period{display:flex;align-items:center;border:1px solid #d7d8d3;border-radius:7px;background:#fff;padding:2px;max-width:100%}
 .period button{border:none;background:none;box-shadow:none;color:#646664;padding:0 10px;height:27px;font-size:12px}.period button[aria-pressed=true]{color:#1941bf;background:#e9eeff;font-weight:610}
 .period button:hover{background:#f3f4f7}.herofoot{margin:15px 0 6px}.introline{gap:14px;margin-bottom:17px}
 .smallnum{font-size:12px;font-weight:550;background:#eef3ff;color:#2552ca;border-radius:4px;padding:3px 7px}
 @media(max-width:425px){.period button{padding:0 6px}.overview-name .chip{display:none}.introline{gap:6px}}
 `}
      </style>
      <ContextBar page="Dashboard" source={q.source} />
      <header className="titlebar dashboard-head">
        <div className="pair overview-name">
          <h1>Product overview</h1>
        </div>
        <div className="actions">
          <button onClick={() => link("event-explorer")}>
            <Icon name="list" />
            Event stream
          </button>
          <button
            className="primary"
            onClick={() => link("insights?days=" + range)}
          >
            <Icon name="plus" />
            New insight
          </button>
        </div>
      </header>
      <div className="row introline">
        <div className="pair">
          <div className="period">
            {periodKeys.map((p) => (
              <button
                key={p}
                aria-pressed={period === p}
                onClick={() => {
                  select(p);
                  setFull("");
                }}
              >
                {periods[p]}
              </button>
            ))}
          </div>
        </div>
        <div className="pair muted">
          <Icon name="calendar" size={14} />
          {data.start === data.end
            ? short(data.end)
            : short(data.start) + " – " + short(data.end)}{" "}
          · {data.as_of.slice(11, 16)} UTC
          <button
            className="sq small"
            title="Refresh"
            aria-label="Refresh"
            onClick={() => {
              q.refetch();
              review.refetch();
            }}
          >
            <Icon name="refresh" size={14} />
          </button>
        </div>
      </div>
      {failure && (
        <p role="alert">
          Open Insights or Event explorer in the workspace sidebar.
        </p>
      )}
      <div className="tilegrid">
        {metricKeys.map((m, i) => (
          <button
            aria-pressed={m === metric}
            key={m}
            className="panel tile"
            onClick={() => {
              choose(m);
              if (full) setFull("trends");
            }}
          >
            <span className="muted">
              <Icon name={m === "events" ? "event" : m} size={14} />
              {metrics[m]}
            </span>
            <strong data-metric={m}>{fmt(data[m])}</strong>
            <Spark values={data.daily.map((d) => d[m])} color={colors[i]} />
          </button>
        ))}
      </div>
      {!data.events ? (
        <section className="panel empty">
          No events in this period. Try a wider range or send a capture to the
          collector.
        </section>
      ) : (
        <>
          <div
            className={full ? "duo focus" : "duo"}
            hidden={!!full && full !== "trends" && full !== "funnel"}
          >
            <section className="panel" hidden={!!full && full !== "trends"}>
              <div className="row">
                {heading(
                  "Trends",
                  metric === "people"
                    ? "Daily active users"
                    : metrics[metric] + " by day",
                )}
                <div className="chart-tools">
                  <select
                    className="small"
                    aria-label="Chart type"
                    value={bars ? "bars" : "line"}
                    onChange={(e) => display(e.target.value === "bars")}
                  >
                    <option value="line">Line chart</option>
                    <option value="bars">Bar chart</option>
                  </select>
                  {toggle("trends")}
                </div>
              </div>
              <TimePlot
                days={data.daily.map((d) => d.day)}
                series={[{ label: metrics[metric], values, color }]}
                bars={bars}
              />
            </section>
            <section className="panel" hidden={!!full && full !== "funnel"}>
              <div className="row">
                {heading("Funnels", "Activation funnel")}
                <div className="chart-tools">
                  <span className="smallnum">{pct(c, a)} converted</span>
                  <button
                    title="Explore funnel"
                    className="sq"
                    aria-label="Explore funnel"
                    onClick={() => link("insights?kind=Funnels&days=" + range)}
                  >
                    <Icon name="arrow" />
                  </button>
                  {toggle("funnel")}
                </div>
              </div>
              <FunnelPlot steps={data.steps} counts={data.stages} />
              <p className="fsummary">
                {!a ? (
                  "No one entered this funnel."
                ) : c === a ? (
                  "All entrants converted."
                ) : (
                  <>
                    <b>
                      {fmt(data.stages[loss] - data.stages[loss + 1])} users
                    </b>{" "}
                    dropped between {data.steps[loss]} and{" "}
                    {data.steps[loss + 1]}.
                  </>
                )}
              </p>
            </section>
          </div>
          <div
            className={full ? "duo focus" : "duo"}
            hidden={!!full && full !== "retention" && full !== "events"}
          >
            <section className="panel" hidden={!!full && full !== "retention"}>
              <div className="row">
                {heading("Retention", "Retention by cohort")}
                <div className="chart-tools">
                  {eligible > 0 && (
                    <span
                      className="smallnum"
                      title={returned + " of " + eligible + " eligible users"}
                    >
                      Day 7 retention · {pct(returned, eligible)}
                    </span>
                  )}
                  <button
                    className="sq"
                    aria-label="Explore retention"
                    title="Explore retention"
                    onClick={() =>
                      link("insights?kind=Retention&days=" + range)
                    }
                  >
                    <Icon name="arrow" />
                  </button>
                  {toggle("retention")}
                </div>
              </div>
              <p className="muted callout">
                First {data.steps[0]} → {data.steps[2]} on the specified day.
                Dashes mark incomplete days.
              </p>
              <Heatmap
                compact
                offsets={offsets}
                cohorts={(data.cohorts ?? []).map((d) => ({
                  day: d.day,
                  size: d.size,
                  values: [d.d1, d.d3, d.d7, d.d14].map((n, i) =>
                    Date.parse(d.day) / dayMs + offsets[i] < complete
                      ? (n ?? null)
                      : null,
                  ),
                }))}
              />
            </section>
            <section className="panel" hidden={!!full && full !== "events"}>
              <div className="row">
                {heading("Breakdown", "Top events")}
                <div className="chart-tools">
                  <span className="muted">Occurrences</span>
                  <button
                    className="sq"
                    aria-label="Explore event trends"
                    title="Explore event trends"
                    onClick={() =>
                      link(
                        "insights?kind=Trends&measure=events&split=event&days=" +
                          range,
                      )
                    }
                  >
                    <Icon name="arrow" />
                  </button>
                  {toggle("events")}
                </div>
              </div>
              <div className="scroll" style={{ maxHeight: 292, marginTop: 10 }}>
                {data.top.map((e, i) => (
                  <button
                    key={e.name}
                    className="toprow"
                    title={"View trend for " + e.name}
                    onClick={() =>
                      link(
                        "insights?kind=Trends&measure=events&days=" +
                          range +
                          "&event=" +
                          encodeURIComponent(e.name),
                      )
                    }
                  >
                    <span title={e.name}>{e.name}</span>
                    <div className="topbar">
                      <i
                        style={{
                          width: pct(e.count, data.top[0].count),
                          background: colors[i % colors.length],
                        }}
                      />
                    </div>
                    <b className="num">{fmt(e.count)}</b>
                  </button>
                ))}
              </div>
            </section>
          </div>
        </>
      )}
      {lastReview && (
        <section className="panel">
          <h3>Daily review · {short(lastReview.day)}</h3>
          <p>{lastReview.finding}</p>
        </section>
      )}
      <div className="row muted herofoot">
        <span>
          {period === "yesterday" ? "Closed UTC day" : "Includes today so far"}{" "}
          · Groups and sessions require explicit IDs.
        </span>
        <span>
          {q.source === "iceberg"
            ? "Iceberg summary · " + data.as_of.slice(0, 10)
            : data.mirror
              ? "S3 Tables · " + fmt(data.pending) + " queued"
              : "Local workspace"}
        </span>
      </div>
    </main>
  );
}
