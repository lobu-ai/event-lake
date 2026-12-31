import { defineView, sql, useQuery } from "@lobu/views";
import { useState } from "react";

export const view = defineView({
  key: "activation",
  name: "Activation",
  description:
    "Follow product events through signup, activation and day-seven retention.",
  attach: [{ workspace: true }],
});

type Window = {
  demo: boolean;
  as_of: string;
  start: string;
  end: string;
  events: number;
  people: number;
  accounts: number;
  sessions: number;
  steps: string[];
  stages: number[];
  daily: { day: string; people: number; events: number }[];
  top: { name: string; count: number }[];
  retention: { day: string; eligible: number; returned: number }[];
  mirror: boolean;
  pending: number;
};
type Recent = {
  item: {
    id: string;
    name: string;
    at_ms: number;
    actor: string;
    session: string | null;
    account: string | null;
  };
};
const periods = {
  today: "Today",
  yesterday: "Yesterday",
  week: "7 days",
  month: "30 days",
};
type Period = keyof typeof periods;
const n = (x: number) => x.toLocaleString("en-US");
const pct = (a: number, b: number) =>
  b ? ((100 * a) / b).toFixed(1).replace(/\.0$/, "") + "%" : "—";
const date = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

function Traffic({ data }: { data: Window }) {
  const [metric, setMetric] = useState<"people" | "events">("people");
  const [hover, setHover] = useState<number | null>(null);
  const point = data.daily[hover ?? -1] ?? data.daily[data.daily.length - 1];
  const high = Math.max(1, ...data.daily.map((d) => d[metric]));
  return (
    <section>
      <div className="line">
        <h2>Daily activity</h2>
        <div className="switch">
          {(["people", "events"] as const).map((k) => (
            <button
              key={k}
              aria-pressed={metric === k}
              onClick={() => setMetric(k)}
            >
              {k === "people" ? "People" : "Events"}
            </button>
          ))}
        </div>
      </div>
      <p>
        {date(point.day)} ·{" "}
        <strong>
          {n(point[metric])} {metric}
        </strong>
      </p>
      <div className="chart" onMouseLeave={() => setHover(null)}>
        {data.daily.map((d, i) => (
          <button
            key={d.day}
            aria-label={date(d.day) + " · " + d[metric] + " " + metric}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            onMouseEnter={() => setHover(i)}
            onClick={() => setHover(i)}
            style={{ opacity: hover === null || hover === i ? 1 : 0.52 }}
          >
            <i style={{ height: (100 * d[metric]) / high + "%" }} />
          </button>
        ))}
      </div>
      <div className="line note">
        <span>{date(data.start)}</span>
        {data.start !== data.end && <span>{date(data.end)}</span>}
      </div>
    </section>
  );
}
function Funnel({ data }: { data: Window }) {
  const [a, b, c] = data.stages;
  const i = a - b >= b - c ? 0 : 1;
  return (
    <section>
      <div className="line">
        <h2>Activation funnel</h2>
        <strong className="rate">{pct(c, a)}</strong>
      </div>
      <p>People reaching each step in order</p>
      {data.steps.map((name, j) => (
        <div key={j} className="stage">
          <div className="line">
            <span>
              {j + 1} &nbsp; {name}
            </span>
            <strong>
              {n(data.stages[j])} <small>{pct(data.stages[j], a)}</small>
            </strong>
          </div>
          <div className="track">
            <i style={{ width: (a ? (100 * data.stages[j]) / a : 0) + "%" }} />
          </div>
        </div>
      ))}
      <p className="finding">
        {!a ? (
          "No one entered this funnel."
        ) : a === c ? (
          "Everyone who entered completed all three steps."
        ) : (
          <>
            <b>{n(data.stages[i] - data.stages[i + 1])} people</b> stopped
            between {data.steps[i]} and {data.steps[i + 1]} in this window.
          </>
        )}
      </p>
    </section>
  );
}
function Retention({ data }: { data: Window }) {
  const eligible = data.retention.reduce((s, r) => s + r.eligible, 0);
  const returned = data.retention.reduce((s, r) => s + r.returned, 0);
  return (
    <section>
      <div className="line">
        <h2>Day 7 retention</h2>
        <strong className="rate">{pct(returned, eligible)}</strong>
      </div>
      <p>
        {eligible ? (
          <>
            <strong>
              {n(returned)} of {n(eligible)}
            </strong>{" "}
            people recorded <b>{data.steps[2]}</b> exactly seven UTC days after
            their first <b>{data.steps[0]}</b>.
          </>
        ) : (
          "No eligible cohorts. The full seventh UTC day must have ended."
        )}
      </p>
      {eligible > 0 && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>First step</th>
                <th>Returned</th>
                <th>Rate</th>
              </tr>
            </thead>
            <tbody>
              {[...data.retention].reverse().map((r) => (
                <tr key={r.day}>
                  <td>{date(r.day)}</td>
                  <td>
                    {r.returned} / {r.eligible}
                  </td>
                  <td>{pct(r.returned, r.eligible)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
function Stream() {
  // Expand at most 12 recent batches, regardless of the length of the log.
  const q = useQuery<Recent[]>(sql`
    WITH recent AS (
      SELECT id, payload_data FROM events
      WHERE connector_key='webhook:lake-input' AND semantic_type='product_event_batch'
      ORDER BY id DESC LIMIT 12
    )
    SELECT x.item FROM recent r CROSS JOIN LATERAL
      jsonb_array_elements(r.payload_data->'items') WITH ORDINALITY AS x(item,pos)
    ORDER BY r.id DESC, x.pos DESC LIMIT 12`);
  if (q.error || q.truncated || q.truncatedColumns?.length)
    return (
      <p role="alert">
        Event stream unavailable. Check the lake-input connection.
      </p>
    );
  return (
    <section>
      <div className="line">
        <h2>Latest deliveries</h2>
        <button onClick={q.refetch}>Refresh stream</button>
      </div>
      <p>
        Latest 12 events received by Lobu, across all dates. Times show when
        events occurred. IDs are shortened pseudonyms.
      </p>
      {!q.data ? (
        <p>Reading events…</p>
      ) : !q.data.length ? (
        <p>Waiting for the first batch.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Event</th>
                <th>UTC time</th>
                <th>Actor</th>
                <th>Account</th>
                <th>Session</th>
              </tr>
            </thead>
            <tbody>
              {q.data.map(({ item }, i) => (
                <tr key={i}>
                  <td>{item.name}</td>
                  <td>
                    {new Date(item.at_ms)
                      .toISOString()
                      .slice(5, 19)
                      .replace("T", " ")}
                  </td>
                  {[item.actor, item.account, item.session].map((v, j) => (
                    <td key={j}>
                      <code>{v?.slice(0, 8) ?? "—"}</code>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function Activation() {
  const [period, choose] = useState<Period>("month");
  const [stream, show] = useState(false);
  const q = useQuery<{ slug: string; metadata: Window }[]>(sql`
    SELECT slug,metadata FROM entities WHERE entity_type='lake-window'
    AND slug IN ('lake-today','lake-yesterday','lake-week','lake-month') LIMIT 4`);
  if (q.error || q.truncated || q.truncatedColumns?.length)
    return (
      <p role="alert">
        Incomplete activity data. Check the Event Lake sync.{" "}
        <button onClick={q.refetch}>Retry</button>
      </p>
    );
  const data = q.data?.find((r) => r.slug === "lake-" + period)?.metadata;
  if (!data)
    return (
      <p>
        {q.loading
          ? "Reading product activity…"
          : "Waiting for the first Event Lake sync."}{" "}
        <button onClick={q.refetch}>Refresh</button>
      </p>
    );
  return (
    <main>
      <style>{styles}</style>
      <div className="line head">
        <div>
          <div className="eyebrow">
            EVENT LAKE {data.demo && <span>Synthetic demo</span>}
          </div>
          <h1>Product activity</h1>
        </div>
        <div className="switch">
          <button aria-pressed={!stream} onClick={() => show(false)}>
            Overview
          </button>
          <button aria-pressed={stream} onClick={() => show(true)}>
            Event stream
          </button>
        </div>
      </div>
      {stream ? (
        <Stream />
      ) : (
        <>
          <div className="line bar">
            <div className="switch">
              {(Object.keys(periods) as Period[]).map((k) => (
                <button
                  key={k}
                  onClick={() => choose(k)}
                  aria-pressed={period === k}
                >
                  {periods[k]}
                </button>
              ))}
            </div>
            <button className="updated" onClick={q.refetch}>
              {date(data.end)} · {data.as_of.slice(11, 16)} UTC &nbsp; ↻
            </button>
          </div>
          <div className="totals">
            {(["events", "people", "accounts", "sessions"] as const).map(
              (k) => (
                <div key={k}>
                  {k}
                  <strong data-metric={k}>{n(data[k])}</strong>
                </div>
              ),
            )}
          </div>
          {!data.events ? (
            <p>
              There are no events for this period. Send a capture or choose
              another window.
            </p>
          ) : (
            <div className="grid">
              <Funnel data={data} />
              <Traffic data={data} key={period} />
              <section>
                <h2>Top events</h2>
                <p>All occurrences, including identity events</p>
                <div className="scroll">
                  {data.top.map((e) => (
                    <div key={e.name} className="line event">
                      <span>{e.name}</span>
                      <strong>{n(e.count)}</strong>
                    </div>
                  ))}
                </div>
              </section>
              {period === "month" ? (
                <Retention data={data} />
              ) : (
                <section>
                  <h2>Day 7 retention</h2>
                  <p>
                    These cohorts are too recent to measure a full seventh day.
                  </p>
                  <button onClick={() => choose("month")}>
                    See 30-day cohorts →
                  </button>
                </section>
              )}
            </div>
          )}
          <p className="note">
            Collector totals ·{" "}
            {period === "yesterday"
              ? "Closed UTC day"
              : "Includes today so far"}{" "}
            · Accounts and sessions require IDs ·{" "}
            {data.mirror
              ? "S3 Tables queue " + n(data.pending)
              : "S3 Tables off"}
          </p>
        </>
      )}
    </main>
  );
}

const styles = `
*{box-sizing:border-box}body{margin:0}main{--ink:#152e2b;--soft:#59716b;--green:#00775e;--line:#dce5e1;max-width:1180px;margin:auto;background:white;padding:clamp(12px,3vw,32px);color:var(--ink);font:14px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.line{display:flex;align-items:center;justify-content:space-between;gap:8px}.head,.bar{flex-wrap:wrap}.head{margin-bottom:20px}.bar{margin-bottom:14px}.eyebrow{font-size:11px;letter-spacing:2px;font-weight:750;color:var(--green)}.eyebrow span{margin-left:8px;background:#edf5ed;padding:3px 6px;letter-spacing:0;font-weight:550}
h1,h2,p{margin:0}h1{font-size:clamp(26px,4vw,34px);letter-spacing:-1.3px;line-height:1.18;margin-top:7px}h2{font-size:17px;letter-spacing:-.5px;font-weight:650}p,.note,small,.updated{font-size:13px;color:var(--soft)}p{margin:6px 0 14px}strong,b{font-weight:650}button{font:inherit;font-size:13px;color:var(--soft);border:0;border-radius:5px;background:transparent;padding:7px 10px;cursor:pointer}button:hover{background:#dfeee7;color:var(--ink)}button:focus-visible{outline:2px solid #ad5600}.switch{display:flex;flex-wrap:wrap;gap:2px;padding:3px;border-radius:7px;background:#f2f5f3}.switch button[aria-pressed=true]{color:white;background:#164e41}
.totals{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--line);border-radius:10px;margin-bottom:14px;background:#f7faf8;padding:16px 0}.totals div{text-transform:capitalize;color:var(--soft);padding:0 18px;border-right:1px solid var(--line)}.totals div:last-child{border:none}.totals strong{display:block;font-size:clamp(23px,3vw,31px);letter-spacing:-1px;color:var(--ink)}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-bottom:14px}section{border:1px solid var(--line);border-radius:10px;padding:clamp(14px,2vw,21px)}.rate{color:var(--green);font-size:21px;letter-spacing:-.7px}.stage{margin-top:14px}.stage strong{white-space:nowrap}.stage small{display:inline-block;width:58px;text-align:right;font-weight:450}.track{height:10px;background:#edf3f1;margin-top:5px;border-radius:2px}.track i,.chart i{display:block;background:var(--green);height:100%;border-radius:2px}.finding{margin:18px 0 0;background:#f8f5ed;padding:10px 12px;border-left:3px solid #c58734;color:#624717}
.chart{height:168px;border-bottom:1px solid var(--line);display:flex;justify-content:center;gap:clamp(1px,.3vw,5px);margin:18px 0 9px;background:repeating-linear-gradient(to top,transparent 0,transparent 41px,#edf3f1 41px,#edf3f1 42px)}.chart button{flex:1;min-width:0;max-width:48px;display:flex;align-items:end;padding:0}.chart i{width:100%;background:#47817a;border-radius:2px 2px 0 0}.chart button:last-child i{background:#cf8635}
.scroll{max-height:246px;overflow:auto}table{border-collapse:collapse;width:100%;text-align:right;white-space:nowrap}td,th{padding:9px 6px;font-size:13px;border-bottom:1px solid var(--line)}td:first-child,th:first-child{text-align:left}th{position:sticky;top:0;background:white;color:var(--soft);font-weight:500}.event{border-bottom:1px solid var(--line);padding:9px 0}.note{margin-bottom:0}
@media(max-width:710px){.grid{grid-template-columns:1fr}.totals{grid-template-columns:1fr 1fr;row-gap:12px}.totals div:nth-child(even){border:none}.switch button{padding:6px 8px}.updated{padding-left:0}.chart{height:126px}}@media(max-width:370px){.switch button{font-size:12px;padding:6px}.line:not(.stage .line){flex-wrap:wrap}}
`;
