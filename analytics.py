"""Aggregate-only snapshots for Lobu. Keep identities and properties in SQLite."""

from datetime import UTC, date, datetime, timedelta

from store import FUNNEL, MILLIS, Store

# json_type keeps objects, numeric IDs and boolean values out of string counts.
# A JSON pair distinguishes sessions even when IDs contain delimiters.
MEASURES = """
count(*) AS events, count(DISTINCT person) AS people,
       count(DISTINCT CASE WHEN json_type(properties, '$.account_id')='text'
             AND trim(json_extract(properties, '$.account_id'), :spaces)<>''
             THEN json_extract(properties, '$.account_id')
             END) AS accounts,
       count(DISTINCT CASE WHEN json_type(properties, '$.$session_id')='text'
             AND trim(json_extract(properties, '$.$session_id'), :spaces)<>''
             THEN json_array(person, json_extract(properties, '$.$session_id'))
             END) AS sessions
"""
SOURCE = " FROM resolved WHERE occurred_ms BETWEEN :start AND :end"
TOTALS = "SELECT count(DISTINCT distinct_id) AS ids," + MEASURES + SOURCE
DAILY = (
    "SELECT date(occurred_ms/1000.0, 'unixepoch') AS day,"
    + MEASURES
    + SOURCE
    + " GROUP BY day"
)


# The first signup is over all history. Filtering it before min() would
# let a second signup bring an existing person into a newer cohort.
# First entry over all history. Join each distinct return day only once,
# then keep the exact day offsets needed by the dashboard.
COHORTS = """
WITH cohorts AS (
    SELECT person, date(min(occurred_ms)/1000.0, 'unixepoch') AS day
    FROM resolved WHERE event_name=:a AND occurred_ms <= :end
    GROUP BY person HAVING min(occurred_ms) >= :start
), returns AS (
    SELECT DISTINCT person, date(occurred_ms/1000.0, 'unixepoch') AS day
    FROM resolved WHERE event_name=:c AND occurred_ms BETWEEN :start AND :end
)
SELECT c.day, count(DISTINCT c.person) AS size,
       count(CASE WHEN r.day=date(c.day,'+1 days') THEN 1 END) AS d1,
       count(CASE WHEN r.day=date(c.day,'+3 days') THEN 1 END) AS d3,
       count(CASE WHEN r.day=date(c.day,'+7 days') THEN 1 END) AS d7,
       count(CASE WHEN r.day=date(c.day,'+14 days') THEN 1 END) AS d14
FROM cohorts c LEFT JOIN returns r ON c.person=r.person
AND r.day BETWEEN date(c.day,'+1 days') AND date(c.day,'+14 days')
GROUP BY c.day ORDER BY c.day
"""

SPACES = " \t\r\n\v\f"


def _day(number):
    return (date(1970, 1, 1) + timedelta(days=number)).isoformat()


def _summary(db, start, end, steps, daily, pending, mirror):
    a, b, c = steps
    args = {
        "start": start * MILLIS,
        "end": end,
        "a": a,
        "b": b,
        "c": c,
        "spaces": SPACES,
    }
    top = db.execute(
        """SELECT event_name AS name, count(*) AS count FROM events
           WHERE occurred_ms BETWEEN :start AND :end
           GROUP BY event_name ORDER BY count DESC, name LIMIT 12""",
        args,
    ).fetchall()
    cohorts = []
    retention = []
    complete = (end + 1) // MILLIS
    for row in db.execute(COHORTS, args):
        cohort = dict(row)
        age = complete - (date.fromisoformat(row["day"]) - date(1970, 1, 1)).days
        for lag in (1, 3, 7, 14):
            if lag >= age:
                cohort[f"d{lag}"] = None
        cohorts.append(cohort)
        if cohort["d7"] is not None:
            retention.append(
                {"day": row["day"], "eligible": row["size"], "returned": row["d7"]}
            )
    cutoff = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(milliseconds=end)
    return {
        "start": _day(start),
        "end": _day(end // MILLIS),
        "as_of": cutoff.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        **dict(db.execute(TOTALS, args).fetchone()),
        "steps": list(steps),
        "stages": list(db.execute(FUNNEL, args).fetchone()),
        "daily": [
            daily.get(
                day,
                {"day": day, "events": 0, "people": 0, "accounts": 0, "sessions": 0},
            )
            for day in map(_day, range(start, end // MILLIS + 1))
        ],
        "top": [dict(r) for r in top],
        "retention": retention,
        "cohorts": cohorts,
        "pending": pending,
        "mirror": mirror,
    }


def windows(
    store: Store, until: int, steps: tuple[str, str, str] = ("signup", "connect", "run")
) -> dict[str, dict]:
    """Read four UTC windows at one SQLite snapshot, up to an inclusive Unix ms."""
    if (
        not isinstance(steps, (tuple, list))
        or len(steps) != 3
        or not all(
            isinstance(s, str) and s.strip() and len(s.encode()) <= 200 for s in steps
        )
    ):
        raise ValueError("Expected three nonblank event names of at most 200 bytes")
    today = until // MILLIS
    ranges = {
        "today": (today, until),
        "week": (today - 6, until),
        "month": (today - 29, until),
        "yesterday": (today - 1, today * MILLIS - 1),
    }
    with store.db() as db:
        db.execute("BEGIN")
        (pending,) = db.execute(
            "SELECT count(*) FROM events WHERE delivery=1"
        ).fetchone()
        daily = {
            r["day"]: dict(r)
            for r in db.execute(
                DAILY,
                {"start": (today - 29) * MILLIS, "end": until, "spaces": SPACES},
            )
        }
        return {
            name: _summary(db, start, end, steps, daily, pending, bool(store.arn))
            for name, (start, end) in ranges.items()
        }
