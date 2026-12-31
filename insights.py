"""Bounded insight results over the full DuckDB `resolved` table.

Only application SQL goes to the engine. All event names, filters and choices
are bound values. Windows use inclusive milliseconds and UTC calendar days.
"""

import hmac

from analytics import _day
from bridge import DIMENSIONS
from store import MILLIS

BASE = """
WITH cleaned AS (
    SELECT * REPLACE (
        CASE WHEN list_contains($channels, channel) THEN channel END AS channel,
        CASE WHEN list_contains($plans, plan) THEN plan END AS plan
    ) FROM resolved WHERE occurred_ms <= $end
), history AS (
    SELECT * FROM cleaned WHERE ($channel='' OR channel=$channel)
      AND ($plan='' OR plan=$plan)
), windowed AS (
    SELECT * FROM history WHERE occurred_ms >= $start
)
"""

TRENDS = """
, hits AS (
    SELECT person, utc_day, occurred_ms,
        CASE $split
            WHEN 'event' THEN event_name
            WHEN 'channel' THEN coalesce(channel, 'Unknown')
            WHEN 'plan' THEN coalesce(plan, 'Unknown')
            ELSE coalesce(nullif($event, ''), 'All events')
        END AS label
    FROM windowed WHERE $event='' OR event_name=$event
), users AS (
    SELECT label, person, min(occurred_ms) AS first_seen, count(*) AS n
    FROM hits GROUP BY label, person
), ranked AS (
    SELECT label, count(*) AS people,
        CASE WHEN $measure='events' THEN sum(n) ELSE count(*) END AS total,
        arg_min(person, (first_seen, person), 20) AS sample,
        count(*) OVER () AS series_count
    FROM users GROUP BY label ORDER BY total DESC, label LIMIT 7
), daily AS (
    SELECT label, utc_day,
        CASE WHEN $measure='events' THEN count(*) ELSE count(DISTINCT person) END AS n
    FROM hits SEMI JOIN ranked USING (label) GROUP BY label, utc_day
)
SELECT label, total, people, sample, series_count, utc_day, n
FROM ranked JOIN daily USING (label) ORDER BY total DESC, label, utc_day
"""


def _prefixes(salt, people):
    return [
        hmac.digest(salt, ("user:" + p).encode(), "sha256").hex()[:16] for p in people
    ]


def _trends(run, cfg, days, salt):
    rows = run(TRENDS, split=cfg["split"], measure=cfg["measure"], event=cfg["event"])
    count = 0
    series = {}
    for label, total, users, sample, count, day, n in rows:
        if label not in series:
            series[label] = {
                "label": label,
                "total": total,
                "users": users,
                "people": _prefixes(salt, sample),
                "values": [0] * len(days),
            }
        series[label]["values"][day - days.start] = n
    return {"trends": list(series.values()), "seriesCount": count}


def _funnel(run, cfg, salt):
    # Keep the latest start for each matching prefix. A retry can extend the
    # deadline but cannot erase an earlier successful prefix. RANGE excludes
    # all simultaneous events, even when an event name repeats in the funnel.
    n = len(cfg["steps"])
    if not 2 <= n <= 5:
        raise ValueError("Expected two to five steps")
    sql = """
    , stage1 AS (
        SELECT person, event_name, event_id, received_ms, occurred_ms,
            coalesce(CASE $dimension WHEN 'channel' THEN channel WHEN 'plan' THEN plan END, 'Unknown') AS label,
            CASE WHEN event_name=list_extract($steps,1) THEN occurred_ms END AS s1
        FROM windowed WHERE list_contains($steps,event_name)
    )"""
    for i in range(2, n + 1):
        sql += f"""
        , stage{i} AS (
            SELECT *, CASE WHEN event_name=list_extract($steps,{i}) THEN
                max(s{i - 1}) OVER (
                    PARTITION BY person ORDER BY occurred_ms
                    RANGE BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                ) END AS s{i}
            FROM stage{i - 1}
        )"""
    # Expired starts cannot become valid again at a later timestamp.
    reached = ", ".join(
        f"CASE WHEN occurred_ms - s{i} <= $span THEN {i} ELSE 0 END"
        for i in range(1, n + 1)
    )
    rows = run(
        sql
        + f"""
    , progress AS (
        SELECT person, min(s1) AS entered,
            arg_min(label,(occurred_ms, received_ms, event_id)) FILTER (WHERE s1 IS NOT NULL) AS label,
            max(greatest({reached})) AS depth
        FROM stage{n} GROUP BY person HAVING min(s1) IS NOT NULL
    )
    SELECT depth, label, count(*), arg_min(person,(entered,person),20)
    FROM progress GROUP BY GROUPING SETS ((depth), (depth,label))
    """,
        steps=cfg["steps"],
        dimension=cfg["group"],
        span=int(cfg["deadline"]) * MILLIS or 2**63 - 1,
    )
    groups = {}
    counts = [0] * n
    drops = [[] for _ in counts]
    for depth, label, size, people in rows:
        if label is None:
            bucket = counts
            if depth < n:
                drops[depth] = _prefixes(salt, people)
        elif cfg["group"]:
            bucket = groups.setdefault(label, [0] * n)
        else:
            continue
        for j in range(depth):
            bucket[j] += size
    breakdown = [
        {"label": label, "counts": values}
        for label, values in sorted(
            groups.items(), key=lambda item: (-item[1][0], item[0])
        )
    ]
    return {"funnel": {"counts": counts, "groups": breakdown, "drops": drops}}


LAGS = (1, 2, 3, 4, 5, 6, 7, 14)
COHORTS = (
    """
, joined AS (
    SELECT person, min(utc_day) AS first_day FROM history
    WHERE event_name=$entry GROUP BY person HAVING min(occurred_ms) >= $start
), visits AS (
    SELECT DISTINCT person, utc_day FROM windowed WHERE event_name=$return_event
)
SELECT first_day, count(DISTINCT person),
"""
    + ", ".join(f"count(*) FILTER (WHERE utc_day=first_day+{i})" for i in LAGS)
    + """
FROM joined LEFT JOIN visits USING(person)
GROUP BY first_day ORDER BY first_day
"""
)

PATHS = """
, numbered AS (
    SELECT person, session_id, event_name,
        row_number() OVER (PARTITION BY person, session_id
            ORDER BY occurred_ms, received_ms, event_id DESC) AS pos
    FROM windowed WHERE session_id IS NOT NULL AND event_name <> '$identify'
), starts AS (
    SELECT *, min(pos) FILTER (WHERE event_name=$entry)
        OVER (PARTITION BY person, session_id) AS origin
    FROM numbered
), journeys AS (
    SELECT list(event_name ORDER BY pos) AS steps
    FROM starts WHERE pos BETWEEN origin AND origin + 3 GROUP BY person, session_id
)
SELECT steps, count(*) AS n FROM journeys GROUP BY steps ORDER BY n DESC, steps LIMIT 12
"""

STICKINESS = """
, activity AS (
    SELECT person, count(DISTINCT utc_day) AS days FROM windowed
    WHERE $event='' OR event_name=$event GROUP BY person
)
SELECT days, count(*) FROM activity GROUP BY days ORDER BY days
"""

LIFECYCLE = """
, active AS (
    SELECT DISTINCT person, utc_day FROM history WHERE $event='' OR event_name=$event
), previous AS (
    SELECT utc_day, lag(utc_day) OVER (PARTITION BY person ORDER BY utc_day) AS prior
    FROM active
)
SELECT utc_day, count(*) FILTER (WHERE prior IS NULL),
       count(*) FILTER (WHERE prior=utc_day-1),
       count(*) FILTER (WHERE prior<utc_day-1)
FROM previous WHERE utc_day >= $first_day - 1 GROUP BY utc_day
"""


def insight(db, cfg, start, end, salt):
    """Execute one validated insight and return only aggregates and limited ID samples."""
    params = {
        "channels": list(DIMENSIONS["channel"]),
        "plans": list(DIMENSIONS["plan"]),
        "start": start,
        "end": end,
        "channel": cfg["channel"],
        "plan": cfg["plan"],
    }

    def run(sql, **args):
        return db.execute(BASE + sql, params | args).fetchall()

    matched = run("SELECT count(*) FROM windowed")[0][0]
    days = range(start // MILLIS, end // MILLIS + 1)
    kind = cfg["kind"]
    if kind == "Trends":
        result = _trends(run, cfg, days, salt)
    elif kind == "Funnels":
        result = _funnel(run, cfg, salt)
    elif kind == "Retention":
        rows = run(COHORTS, entry=cfg["first"], return_event=cfg["last"])
        complete = (end + 1) // MILLIS
        result = {
            "cohorts": [
                {
                    "day": _day(day),
                    "size": size,
                    "values": [
                        n if day + lag < complete else None
                        for lag, n in zip(LAGS, values, strict=True)
                    ],
                }
                for day, size, *values in rows
            ]
        }
    elif kind == "User paths":
        result = {
            "paths": [
                {"steps": s, "count": n} for s, n in run(PATHS, entry=cfg["startEvent"])
            ]
        }
    elif kind == "Stickiness":
        result = {
            "stickiness": [
                {"days": d, "people": n} for d, n in run(STICKINESS, event=cfg["event"])
            ]
        }
    elif kind == "Lifecycle":
        rows = run(LIFECYCLE, first_day=days.start, event=cfg["event"])
        daily = {d: counts for d, *counts in rows}
        previous = sum(daily.get(days.start - 1, []))
        lifecycle = []
        for day in days:
            fresh, returning, resurrected = daily.get(day, [0, 0, 0])
            lifecycle.append(
                {
                    "day": _day(day),
                    "fresh": fresh,
                    "returning": returning,
                    "resurrected": resurrected,
                    "dormant": previous - returning,
                }
            )
            previous = fresh + returning + resurrected
        result = {"lifecycle": lifecycle}
    else:
        raise ValueError("Unknown insight")
    return {"matched": matched, **result}
