"""Fixed, operator-owned reports over a single committed Iceberg snapshot.

All large joins, distinct counts, deduplication and cohort math run in DuckDB.
The HTTP boundary only accepts registered report names and page bounds.
"""

import hmac
import json
import re
from datetime import UTC, datetime

from analytics import _day
from bridge import DIMENSIONS, project
from store import FUNNEL, MILLIS

# Project only fields needed for analysis. Resolve *all* identity claims before
# choosing a window. Ties use the same stable order as S3.md.
PREPARE = r"""
CREATE TEMP TABLE resolved AS
WITH unique_events AS (
    SELECT * FROM lake_source
    WHERE event_id IS NOT NULL
    QUALIFY row_number() OVER (
        PARTITION BY event_id
        ORDER BY received_ms, occurred_ms, distinct_id, event_name, properties
    ) = 1
), parsed AS (
    SELECT event_id, event_name, occurred_ms, received_ms, distinct_id,
        CASE WHEN json_type(properties, '$.account_id')='VARCHAR'
             THEN properties->>'$.account_id' END AS account_raw,
        CASE WHEN json_type(properties, '$.$session_id')='VARCHAR'
             THEN properties->>'$.$session_id' END AS session_raw,
        CASE WHEN json_type(properties, '$.plan')='VARCHAR' THEN properties->>'$.plan' END AS plan,
        CASE WHEN json_type(properties, '$.channel')='VARCHAR' THEN properties->>'$.channel' END AS channel,
        CASE WHEN event_name='$identify' AND json_type(properties,'$.$anon_distinct_id')='VARCHAR'
             AND coalesce((properties->>'$.$process_person_profile'),'true') NOT IN ('false','0','0.0')
             THEN properties->>'$.$anon_distinct_id' END AS anon
    FROM unique_events
), cleaned AS MATERIALIZED (
    SELECT * EXCLUDE(account_raw, session_raw),
           CASE WHEN regexp_matches(account_raw,'[^\x09-\x0d ]') THEN account_raw END AS account,
           CASE WHEN regexp_matches(session_raw,'[^\x09-\x0d ]') THEN session_raw END AS session_id
    FROM parsed
), links AS (
    SELECT DISTINCT anon, distinct_id AS owner_id
    FROM cleaned WHERE anon<>distinct_id AND length(trim(anon))>0
        AND regexp_matches(anon,'[^\x09-\x0d ]') AND octet_length(encode(anon))<=200
), owners AS (
    SELECT anon, min(owner_id) AS owner_id FROM links GROUP BY anon HAVING count(*)=1
), safe AS (
    SELECT * FROM owners WHERE anon NOT IN (SELECT owner_id FROM links)
      AND owner_id NOT IN (SELECT anon FROM links)
)
SELECT c.* EXCLUDE(anon, channel, plan),
       CASE WHEN list_contains($channels,channel) THEN channel END AS channel,
       CASE WHEN list_contains($plans,plan) THEN plan END AS plan,
       coalesce(s.owner_id, c.distinct_id) AS person,
       occurred_ms // 86400000 AS utc_day
FROM cleaned c LEFT JOIN safe s ON s.anon=c.distinct_id
"""
MEASURES = """
 count(*) AS events, count(DISTINCT person) AS people,
 count(DISTINCT account) AS accounts,
 count(DISTINCT (person,session_id)) FILTER (WHERE session_id IS NOT NULL) AS sessions
"""
# Reuse the exact ordered-funnel definition. Only parameter syntax changes.
ORDERED = re.sub(r":([a-z]+)", r"$\1", FUNNEL)
COHORTS = """
WITH entry AS (
    SELECT person, min(utc_day) AS joined FROM resolved
    WHERE event_name=$a AND occurred_ms <= $end GROUP BY person
    HAVING min(utc_day) >= $first
), visits AS (
    SELECT DISTINCT person, utc_day FROM resolved
    WHERE event_name=$c AND occurred_ms <= $end AND utc_day >= $first
)
SELECT joined, count(DISTINCT person) AS size,
       count(*) FILTER (WHERE utc_day=joined+1) AS d1,
       count(*) FILTER (WHERE utc_day=joined+3) AS d3,
       count(*) FILTER (WHERE utc_day=joined+7) AS d7,
       count(*) FILTER (WHERE utc_day=joined+14) AS d14
FROM entry LEFT JOIN visits USING (person)
WHERE TRUE GROUP BY joined ORDER BY joined
"""


def records(result):
    names = [c[0] for c in result.description]
    return [dict(zip(names, row, strict=True)) for row in result.fetchall()]


def dashboard(db, until, steps):
    today = until // MILLIS
    a, b, c = steps
    days = records(
        db.execute(
            "SELECT utc_day,"
            + MEASURES
            + " FROM resolved WHERE utc_day>=? AND occurred_ms<=? GROUP BY utc_day",
            [today - 29, until],
        )
    )
    daily = {d.pop("utc_day"): d for d in days}
    cohorts = records(
        db.execute(COHORTS, {"first": today - 29, "end": until, "a": a, "c": c})
    )
    result = []
    for label, first, end in (
        ("today", today, until),
        ("week", today - 6, until),
        ("month", today - 29, until),
        ("yesterday", today - 1, today * MILLIS - 1),
    ):
        start = first * MILLIS
        totals = records(
            db.execute(
                "SELECT count(DISTINCT distinct_id) AS ids,"
                + MEASURES
                + " FROM resolved WHERE occurred_ms BETWEEN ? AND ?",
                [start, end],
            )
        )[0]
        stages = db.execute(
            ORDERED, {"start": start, "end": end, "a": a, "b": b, "c": c}
        ).fetchone()
        top = records(
            db.execute(
                """SELECT event_name AS name, count(*) AS count FROM resolved
            WHERE occurred_ms BETWEEN ? AND ? GROUP BY event_name ORDER BY count DESC, name LIMIT 12""",
                [start, end],
            )
        )
        matrix, retention = [], []
        for row in cohorts:
            joined = row["joined"]
            if not first <= joined <= end // MILLIS:
                continue
            day = _day(joined)
            values = {
                f"d{lag}": row[f"d{lag}"]
                if joined + lag < (end + 1) // MILLIS
                else None
                for lag in (1, 3, 7, 14)
            }
            matrix.append({"day": day, "size": row["size"], **values})
            if values["d7"] is not None:
                retention.append(
                    {"day": day, "eligible": row["size"], "returned": values["d7"]}
                )
        result.append(
            {
                "slug": "lake-" + label,
                "metadata": {
                    **totals,
                    "start": _day(first),
                    "end": _day(end // MILLIS),
                    "as_of": datetime.fromtimestamp(end / 1000, tz=UTC)
                    .isoformat(timespec="milliseconds")
                    .replace("+00:00", "Z"),
                    "steps": list(steps),
                    "stages": list(stages),
                    "top": top,
                    "daily": [
                        {
                            "day": _day(d),
                            **daily.get(
                                d,
                                {
                                    "events": 0,
                                    "people": 0,
                                    "accounts": 0,
                                    "sessions": 0,
                                },
                            ),
                        }
                        for d in range(first, end // MILLIS + 1)
                    ],
                    "cohorts": matrix,
                    "retention": retention,
                    "demo": False,
                    "iceberg": True,
                    "pending": 0,
                    "mirror": False,
                },
            }
        )
    return result


def options(db):
    names = db.execute("""
        SELECT event_name FROM resolved GROUP BY event_name
        ORDER BY count(*) DESC, event_name LIMIT 251
    """).fetchall()
    channels, plans = db.execute("""
        SELECT list(DISTINCT channel ORDER BY channel) FILTER (WHERE channel IS NOT NULL),
               list(DISTINCT plan ORDER BY plan) FILTER (WHERE plan IS NOT NULL)
        FROM resolved
    """).fetchone()
    return [
        {
            "name": name,
            "limited": len(names) > 250,
            "channel": channels or [] if i == 0 else [],
            "plan": plans or [] if i == 0 else [],
        }
        for i, (name,) in enumerate(names[:250])
    ]


def recent(db, salt, prefix=None):
    # Already-resolved actor IDs keep the correct owner even when an identify
    # event predates the display limit. Only coarse labels and hashes leave.
    # Drilldowns are infrequent. Resolve the pseudonym in batches on demand,
    # without keeping a second copy of every identity in application memory.
    args = []
    predicate = ""
    if prefix:
        lookup = db.execute("SELECT DISTINCT person FROM resolved")
        while people := lookup.fetchmany(2048):
            for (person,) in people:
                key = hmac.digest(salt, ("user:" + person).encode(), "sha256").hex()[
                    :16
                ]
                if key == prefix:
                    if args:
                        raise ValueError("Ambiguous person prefix")
                    args.append(person)
        if not args:
            return []
        predicate = "WHERE person = ?"
    result = db.execute(
        f"""
        SELECT event_id, event_name, occurred_ms, person, account, session_id, channel, plan
        FROM resolved {predicate}
        ORDER BY occurred_ms DESC, received_ms DESC, event_id LIMIT 1001
    """,
        args,
    )
    count = 0
    chunks, items = [], []
    total_bytes = group_bytes = 0
    limited = False
    while (row := result.fetchone()) is not None:
        ident, name, at, person, account, session, channel, plan = row
        item = project(
            {
                "event_id": ident,
                "event_name": name,
                "occurred_ms": at,
                "distinct_id": person,
                "properties": json.dumps(
                    {
                        "account_id": account,
                        "$session_id": session,
                        "channel": channel,
                        "plan": plan,
                    }
                ),
            },
            salt,
        )
        packed = [
            item["id"][:16],
            name,
            at,
            item["actor"][:16],
            None,
            (item["session"] or "")[:16] or None,
            (item["account"] or "")[:16] or None,
            item.get("channel"),
            item.get("plan"),
        ]
        size = len(json.dumps(packed).encode()) + 2
        if total_bytes + size > 128_000 or count >= 1000 or size > 13500:
            limited = True
            break
        if len(items) >= 25 or group_bytes + size > 13500:
            chunks.append(items)
            items, group_bytes = [], 0
        count += 1
        items.append(packed)
        group_bytes += size
        total_bytes += size
    if items:
        chunks.append(items)
    if limited and not chunks:
        raise ValueError("Event is too large for the explorer")
    return [
        {"items": list(reversed(group)), "limited": limited}
        for group in reversed(chunks)
    ]


def prepare(db):
    db.execute(
        PREPARE,
        {"channels": list(DIMENSIONS["channel"]), "plans": list(DIMENSIONS["plan"])},
    )


def reports(db, until, steps, salt):
    prepare(db)
    windows = dashboard(db, until, steps)
    month = next(row["metadata"] for row in windows if row["slug"] == "lake-month")
    return {
        "lake_windows": windows,
        "lake_options": options(db),
        "lake_recent": recent(db, salt),
        "lake_daily": month["daily"],
        "lake_cohorts": month["cohorts"],
        "lake_funnel": [
            {"step": i + 1, "event": step, "people": n}
            for i, (step, n) in enumerate(zip(steps, month["stages"], strict=True))
        ],
    }
