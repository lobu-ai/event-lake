import { defineView, useParams } from "@lobu/views";
import { useEffect, useMemo, useRef, useState } from "react";
import { useExplorer, type LakeEvent } from "./source.ts";
import { styles } from "./styles.ts";

export const view = defineView({
  key: "event-explorer",
  name: "Event explorer",
  description:
    "Inspect event attributes and follow a person, group or session through the product.",
  attach: [{ workspace: true }],
  params: { person: { type: "string", default: "" } },
});

const tabs = ["Events", "Persons", "Groups", "Sessions"] as const;
type Tab = (typeof tabs)[number];
const labels = {
  Events: "Event",
  Persons: "Person",
  Groups: "Group",
  Sessions: "Session",
};
const size = 12;
const day = 86_400_000;
const number = (value: number) => value.toLocaleString("en-US");
const timestamp = (at: number) =>
  new Date(at).toISOString().replace("T", " ").slice(0, -1);
const humanTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const present = (value: string | null): value is string =>
  typeof value === "string" && value.trim().length > 0;

function label(tab: Tab, e: LakeEvent) {
  return {
    Events: e.name,
    Persons: e.person,
    Groups: e.account,
    Sessions: e.session,
  }[tab];
}

// Different people can report the same session key. Never merge those journeys.
function keyFor(tab: Tab, e: LakeEvent) {
  if (tab === "Events") return e.id;
  if (tab === "Sessions")
    return present(e.session) && present(e.person)
      ? JSON.stringify([e.person, e.session])
      : null;
  return label(tab, e);
}
type Item = { tab: Tab; key: string };
type Row = { key: string; latest: LakeEvent; count: number; people: number };
function collect(tab: Tab, events: LakeEvent[]): Row[] {
  if (tab === "Events")
    return events
      .map((latest) => ({ key: latest.id, latest, count: 1, people: 1 }))
      .reverse();
  const groups = new Map<
    string,
    { latest: LakeEvent; count: number; people: Set<string> }
  >();
  for (const e of events) {
    const key = keyFor(tab, e);
    if (!present(key)) continue;
    const group = groups.get(key) ?? {
      latest: e,
      count: 0,
      people: new Set<string>(),
    };
    group.latest = e;
    group.count++;
    if (present(e.person)) group.people.add(e.person);
    groups.set(key, group);
  }
  return Array.from(groups, ([key, g]) => ({
    key,
    latest: g.latest,
    count: g.count,
    people: g.people.size,
  })).sort((a, b) => b.latest.at - a.latest.at);
}

type Open = (tab: Tab, event: LakeEvent) => void;
function Link({
  tab,
  event,
  open,
}: {
  tab: Tab;
  event: LakeEvent;
  open: Open;
}) {
  const value = label(tab, event);
  if (!present(value) || !present(keyFor(tab, event)))
    return <span className="muted">—</span>;
  return (
    <button
      className="act-link"
      title={value}
      onClick={(ev) => {
        ev.stopPropagation();
        open(tab, event);
      }}
    >
      {value}
    </button>
  );
}

function Detail({
  item,
  events,
  open,
  close,
  back,
}: {
  item: Item;
  events: LakeEvent[];
  open: Open;
  close: () => void;
  back?: () => void;
}) {
  const [limit, setLimit] = useState(size);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const { tab, key } = item;
  const history = events.filter((event) => keyFor(tab, event) === key);
  const first = history[0];
  const last = history.at(-1);
  return (
    <aside
      className="panel act-detail"
      aria-label="Activity details"
      onKeyDown={(ev) => {
        if (ev.key === "Escape") close();
      }}
    >
      <div className="act-flex">
        {back ? (
          <button onClick={back}>Back</button>
        ) : (
          <span className="muted">{labels[tab]} details</span>
        )}
        <button aria-label="Close details" onClick={close}>
          Close
        </button>
      </div>
      <h2 tabIndex={-1} ref={heading}>
        {last ? label(tab, last) : "No longer in this range"}
      </h2>
      {last &&
        (tab === "Events" ? (
          <>
            <p className="muted">{timestamp(last.at)} UTC</p>
            <dl>
              <dt>Person</dt>
              <dd>
                <Link tab="Persons" event={last} open={open} />
              </dd>
              <dt>Group</dt>
              <dd>
                <Link tab="Groups" event={last} open={open} />
              </dd>
              <dt>Session</dt>
              <dd>
                <Link tab="Sessions" event={last} open={open} />
              </dd>
            </dl>
            <h3>Event attributes</h3>
            <p className="muted">IDs are shortened pseudonyms.</p>
            <dl>
              {[
                ["Event ID", last.id],
                ["Distinct ID", last.actor],
                ["Channel", last.channel],
                ["Plan", last.plan],
              ].map(([field, value]) => (
                <div key={field}>
                  <dt>{field}</dt>
                  <dd>{present(value) ? value : "—"}</dd>
                </div>
              ))}
            </dl>
          </>
        ) : (
          <>
            <dl>
              {tab === "Sessions" && (
                <>
                  <dt>Person</dt>
                  <dd>
                    <Link tab="Persons" event={last} open={open} />
                  </dd>
                </>
              )}
              <dt>First event</dt>
              <dd>{humanTime.format(first.at)}</dd>
              <dt>Latest event</dt>
              <dd>{humanTime.format(last.at)}</dd>
            </dl>
            <h3>Timeline · {number(history.length)}</h3>
            <p className="muted">
              All events in the selected period, oldest first · UTC
            </p>
            <ol>
              {history.slice(0, limit).map((e) => (
                <li key={e.id}>
                  <Link tab="Events" event={e} open={open} />
                  <div className="muted">{humanTime.format(e.at)}</div>
                  {tab === "Groups" && (
                    <Link tab="Persons" event={e} open={open} />
                  )}
                </li>
              ))}
            </ol>
            {history.length > limit && (
              <button onClick={() => setLimit(limit + size)}>
                Show more events
              </button>
            )}
          </>
        ))}
    </aside>
  );
}

export default function Activity() {
  const { events, loading, error, limited, refetch } = useExplorer();
  const [tab, setTab] = useState<Tab>("Events");
  const [term, setTerm] = useState("");
  const [name, setName] = useState("");
  const [days, setDays] = useState(0);
  const [page, setPage] = useState(0);
  const [path, setPath] = useState<Item[]>([]);
  const [params] = useParams();
  const person = typeof params.person === "string" ? params.person : "";
  useEffect(() => {
    if (!/^[a-f0-9]{16}$/.test(person)) return;
    setTab("Persons");
    setTerm(person);
    setName("");
    setPage(0);
    setDays(0);
    setPath([{ tab: "Persons", key: person }]);
  }, [person]);
  const selected = path.at(-1);
  const reset = () => {
    setPath([]);
    setPage(0);
  };
  const clear = () => {
    reset();
    setTerm("");
    setName("");
    setDays(0);
  };
  const select: Open = (tab, e) => {
    const key = keyFor(tab, e);
    if (present(key)) setPath([{ tab, key }]);
  };
  const open: Open = (tab, e) => {
    const key = keyFor(tab, e);
    if (present(key))
      setPath((history) => [...history.slice(-7), { tab, key }]);
  };
  const today = Math.floor(Date.now() / day);
  const valid = useMemo(
    () =>
      events.filter(
        (e) =>
          present(e.id) &&
          present(e.name) &&
          Number.isFinite(e.at) &&
          Math.abs(e.at) <= 8.64e15,
      ),
    [events],
  );
  const names = useMemo(
    () => [...new Set(valid.map((e) => e.name))].sort(),
    [valid],
  );
  const period = useMemo(
    () =>
      days
        ? valid.filter(
            (e) => e.at >= (today + 1 - days) * day && e.at < (today + 1) * day,
          )
        : valid,
    [valid, days, today],
  );
  const rows = useMemo(() => {
    const q = term.trim().toLowerCase();
    return collect(
      tab,
      period.filter(
        (e) =>
          (!name || e.name === name) &&
          (!q ||
            [
              e.id,
              e.name,
              e.actor,
              e.person,
              e.session,
              e.account,
              e.channel,
              e.plan,
            ].some((v) => present(v) && v.toLowerCase().includes(q))),
      ),
    );
  }, [period, tab, name, term]);
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(rows.length / size) - 1),
  );
  const start = current * size;
  const filtered = !!(term || name || days);
  const isEvent = tab === "Events";
  const isGroup = tab === "Groups";
  const isPerson = tab === "Persons";

  return (
    <main className="lake">
      <style>{styles + css}</style>
      <div className="titlebar">
        <h1>Event explorer</h1>
        <button onClick={() => refetch()} disabled={loading}>
          Refresh
        </button>
      </div>
      <div className="tabs">
        {tabs.map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              setTab(t);
              reset();
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="toolbar act-filters">
        <input
          type="search"
          aria-label="Search activity"
          placeholder="Search names, IDs or attributes"
          value={term}
          onChange={(e) => {
            setTerm(e.target.value);
            reset();
          }}
        />
        <select
          aria-label="Event name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            reset();
          }}
        >
          <option value="">All events</option>
          {(name && !names.includes(name) ? [name, ...names] : names).map(
            (n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ),
          )}
        </select>
        <select
          aria-label="Date range"
          value={days}
          onChange={(e) => {
            setDays(Number(e.target.value));
            reset();
          }}
        >
          <option value={0}>All available</option>
          <option value={1}>Today</option>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
        </select>
        {filtered && <button onClick={clear}>Clear filters</button>}
      </div>
      {limited && (
        <p className="warn">
          Partial history. Counts, identity links and timelines use only the
          loaded events.
        </p>
      )}
      {error ? (
        <div className="panel" role="alert">
          {error}
        </div>
      ) : loading && !valid.length ? (
        <div className="panel" role="status">
          Loading activity…
        </div>
      ) : !rows.length ? (
        <div className="panel" role="status">
          {!valid.length
            ? "No activity yet. Send an event to the collector and refresh."
            : filtered
              ? "No matches. Try clearing the filters."
              : isGroup
                ? "No groups yet. Send account_id with your events."
                : tab === "Sessions"
                  ? "No sessions yet. Send $session_id with your events."
                  : "No matching activity."}
        </div>
      ) : (
        <div className="act-frame">
          <div className={"act-grid" + (selected ? " act-open" : "")}>
            <section
              className="panel act-list"
              aria-label={tab}
              aria-busy={loading}
            >
              <table>
                <thead>
                  <tr>
                    <th>{labels[tab]}</th>
                    <th className="act-mid">
                      {isGroup
                        ? "People"
                        : isPerson
                          ? "Latest event"
                          : "Person"}
                    </th>
                    <th className="act-wide">
                      {isEvent || isPerson ? "Group" : "Latest event"}
                    </th>
                    {isEvent && <th className="act-wide">Channel</th>}
                    {!isEvent && <th className="act-num">Events</th>}
                    <th className="act-when">
                      {isEvent ? "Time" : "Last seen"} · UTC
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows
                    .slice(start, start + size)
                    .map(({ key, latest: e, count, people }) => (
                      <tr
                        key={key}
                        data-selected={
                          selected?.tab === tab && selected.key === key
                        }
                        onClick={() => setPath([{ tab, key }])}
                      >
                        <td className="act-main">
                          <Link tab={tab} event={e} open={select} />
                        </td>
                        <td className="act-mid">
                          {isGroup ? (
                            number(people)
                          ) : (
                            <Link
                              tab={isPerson ? "Events" : "Persons"}
                              event={e}
                              open={select}
                            />
                          )}
                        </td>
                        <td className="act-wide">
                          <Link
                            tab={isEvent || isPerson ? "Groups" : "Events"}
                            event={e}
                            open={select}
                          />
                        </td>
                        {isEvent && (
                          <td className="act-wide">
                            {present(e.channel) ? e.channel : "—"}
                          </td>
                        )}
                        {!isEvent && (
                          <td className="act-num">{number(count)}</td>
                        )}
                        <td
                          className="act-when"
                          title={timestamp(e.at) + " UTC"}
                        >
                          {humanTime.format(e.at)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
              <div className="act-flex act-paging">
                <span className="muted" aria-live="polite">
                  {number(start + 1)}–
                  {number(Math.min(rows.length, start + size))} of{" "}
                  {number(rows.length)}
                </span>
                <div>
                  <button
                    disabled={!current}
                    onClick={() => {
                      setPage(current - 1);
                      setPath([]);
                    }}
                  >
                    Previous
                  </button>
                  <button
                    disabled={start + size >= rows.length}
                    onClick={() => {
                      setPage(current + 1);
                      setPath([]);
                    }}
                  >
                    Next
                  </button>
                </div>
              </div>
            </section>
            {selected && (
              <Detail
                key={JSON.stringify(selected)}
                item={selected}
                events={period}
                open={open}
                close={() => setPath([])}
                back={
                  path.length > 1 ? () => setPath(path.slice(0, -1)) : undefined
                }
              />
            )}
          </div>
        </div>
      )}
    </main>
  );
}

const css = `
.lake .act-filters{margin:16px 0}
.lake .act-filters input{flex:1 1 210px;min-width:0;max-width:100%}
.lake .act-filters select{flex:0 1 auto;min-width:0;max-width:min(220px,100%)}
.lake .act-frame,.lake .act-list{container-type:inline-size;min-width:0}
.lake .act-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:start}
.lake .act-open{grid-template-columns:minmax(0,1fr) minmax(280px,32%)}
.lake .act-list{padding:0;overflow:hidden}
.lake .act-list table{border-collapse:collapse;width:100%;table-layout:fixed;color:#242428;font-size:13px;font-variant-numeric:tabular-nums}
.lake .act-list th,.lake .act-list td{text-align:left;padding:0 12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-bottom:1px solid #e9e9e6}
.lake .act-list th{font-weight:500;font-size:12px;background:#fafaf9;height:35px;color:#616164}
.lake .act-list td{height:41px}
.lake .act-list tbody tr{cursor:pointer}
.lake .act-list tbody tr:hover{background:#f6f8fe}
.lake .act-list tr[data-selected=true]{box-shadow:inset 3px 0 #2855dc;background:#eef3ff}
.lake .act-list .act-when{width:152px;text-align:right;font-size:12px;color:#60606a}
.lake .act-list .act-num{width:70px;text-align:right}
.lake button.act-link{display:block;text-align:left;height:auto;max-width:100%;line-height:1.5;border:none;background:none;box-shadow:none;padding:0;color:#2855dc;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lake button.act-link:hover{text-decoration:underline}
.lake .act-main button.act-link{font-weight:550;color:#242428}
.lake .act-main button.act-link:before{display:inline-block;content:"";width:6px;height:6px;border-radius:2px;background:#91a7ef;vertical-align:2px;margin-right:7px}
.lake .act-flex{display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:8px}
.lake .act-paging{padding:10px 12px;font-size:12px}
.lake .act-paging div{display:flex;gap:6px}
.lake .act-detail{min-width:0;overflow-wrap:anywhere;max-height:650px;overflow-y:auto}
.lake .act-detail h2{font-size:18px;margin:13px 0 4px;outline:none}
.lake .act-detail h3{font-size:14px;margin:18px 0 6px}
.lake .act-detail p{margin:4px 0 10px;font-size:12px}
.lake .act-detail dl{display:grid;grid-template-columns:78px minmax(0,1fr);gap:9px 10px;border-top:1px solid #e9e9e6;padding-top:14px;margin:12px 0}
.lake .act-detail dl div{display:contents}
.lake .act-detail dd{margin:0;font-variant-numeric:tabular-nums}
.lake .act-detail dt{color:#6b6b70}
.lake .act-detail ol{padding:0 0 0 6px;list-style:none}
.lake .act-detail li{position:relative;padding:0 0 14px 16px;border-left:1px solid #dce3f8}
.lake .act-detail li:before{content:"";position:absolute;left:-4px;top:6px;border-radius:50%;width:7px;height:7px;background:#2855dc}
.lake .act-detail li:last-child{border:0}
.lake .act-detail li .muted{font-size:12px;font-variant-numeric:tabular-nums}
@container (max-width:760px){.lake .act-open{grid-template-columns:minmax(0,1fr)}.lake .act-open .act-list{display:none}.lake .act-detail{max-height:none}}
@container (max-width:710px){.lake .act-wide{display:none}}
@container (max-width:545px){.lake .act-mid{display:none}.lake .act-list .act-when{width:104px;white-space:normal;line-height:1.25}.lake .act-list .act-num{width:58px}.lake .act-list th,.lake .act-list td{padding:0 8px}}
`;
