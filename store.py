"""Single-project event storage, conservative identity linking and mirroring."""

import json
import sqlite3
import time
from contextlib import contextmanager

from s3sink import put_events

MILLIS = 86_400_000
DDL = """
CREATE TABLE IF NOT EXISTS events(
    event_id TEXT PRIMARY KEY NOT NULL, event_name TEXT NOT NULL, distinct_id TEXT NOT NULL,
    occurred_ms INTEGER NOT NULL, received_ms INTEGER NOT NULL, properties TEXT NOT NULL,
    delivery INTEGER NOT NULL CHECK(delivery IN (0,1,2))
);
CREATE INDEX IF NOT EXISTS by_time ON events(occurred_ms);
CREATE INDEX IF NOT EXISTS outbound ON events(delivery) WHERE delivery=1;
CREATE TABLE IF NOT EXISTS links(
    anon TEXT NOT NULL, account TEXT NOT NULL, PRIMARY KEY(anon,account)
);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE VIEW IF NOT EXISTS resolved AS
WITH owners AS (
  SELECT anon, min(account) AS account FROM links GROUP BY anon HAVING count(*)=1
), safe_links AS (
  SELECT anon, account FROM owners
  WHERE anon NOT IN (SELECT account FROM links)
    AND account NOT IN (SELECT anon FROM links)
)
SELECT e.*, coalesce(s.account,e.distinct_id) AS person FROM events e
LEFT JOIN safe_links s ON s.anon=e.distinct_id;
"""

# Each subsequent step needs a strictly later event. An early out-of-order event
# doesn't exclude a person who later does the action in order.
FUNNEL = """
WITH base AS MATERIALIZED (
  SELECT event_name,person,occurred_ms FROM resolved
  WHERE occurred_ms BETWEEN :start AND :end AND event_name IN (:a,:b,:c)
), first_step AS (
  SELECT person,min(occurred_ms) t FROM base WHERE event_name=:a GROUP BY person
), second_step AS (
  SELECT e.person,min(e.occurred_ms) t FROM base e JOIN first_step s USING(person)
  WHERE event_name=:b AND e.occurred_ms>s.t GROUP BY e.person
), third_step AS (
  SELECT e.person FROM base e JOIN second_step s USING(person)
  WHERE event_name=:c AND e.occurred_ms>s.t GROUP BY e.person
)
SELECT (SELECT count(*) FROM first_step),(SELECT count(*) FROM second_step),
       (SELECT count(*) FROM third_step)
"""


def now():
    return time.time_ns() // 1_000_000


def identity_source(row, props):
    """The same one-hop link eligibility applies to SQLite and Lobu."""
    anon = props.get("$anon_distinct_id")
    if (
        row["event_name"] == "$identify"
        and isinstance(anon, str)
        and anon.strip()
        and len(anon.encode()) <= 200
        and anon != row["distinct_id"]
        and props.get("$process_person_profile") not in (False, "false", "0")
    ):
        return anon
    return None


class Store:
    def __init__(self, path, arn="", region=""):
        self.path, self.arn, self.region = str(path), arn, region
        self.problem = None
        if arn and not region:
            raise ValueError("Specify AWS_REGION when using S3 Tables")
        with self.db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(DDL)
            if arn:
                target = json.dumps([arn, region])
                saved = db.execute(
                    "SELECT value FROM settings WHERE key='target'"
                ).fetchone()
                if saved and saved[0] != target:
                    raise ValueError(
                        "This database already has an S3 destination. Use a new file."
                    )
                db.execute(
                    "INSERT OR IGNORE INTO settings VALUES('target',?)", (target,)
                )

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=8)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def add(self, rows):
        inserted = 0
        with self.db() as db:
            for row in rows:
                changed = db.execute(
                    """
                    INSERT INTO events VALUES(:event_id,:event_name,:distinct_id,
                         :occurred_ms,:received_ms,:properties,:delivery)
                    ON CONFLICT(event_id) DO NOTHING
                """,
                    {**row, "delivery": int(bool(self.arn))},
                ).rowcount
                inserted += changed
                if changed and row["event_name"] == "$identify":
                    props = json.loads(row["properties"])
                    anon = identity_source(row, props)
                    if anon:
                        db.execute(
                            "INSERT OR IGNORE INTO links VALUES(?,?)",
                            (anon, row["distinct_id"]),
                        )
        return inserted

    def flush(self, writer=put_events):
        """One worker. A timeout after remote acceptance may lead to redelivery."""
        if not self.arn:
            return 0
        with self.db() as db:
            rows = db.execute("""SELECT event_id,event_name,distinct_id,occurred_ms,
                        received_ms,properties FROM events
                        WHERE delivery=1 ORDER BY rowid LIMIT 100""").fetchall()
        if not rows:
            return 0
        count = writer(rows, self.arn, self.region)
        if count != len(rows):
            raise RuntimeError("Incomplete acknowledgment")
        with self.db() as db:
            db.executemany(
                "UPDATE events SET delivery=2 WHERE event_id=?",
                [(r["event_id"],) for r in rows],
            )
        return count

    def report(self, days, steps=None, until=None):
        end = until or now()
        first = end // MILLIS - days + 1
        args = {"start": first * MILLIS, "end": end}
        with self.db() as db:
            db.execute("BEGIN")
            types = db.execute(
                """SELECT event_name AS name,count(*) AS n FROM events
                           WHERE occurred_ms BETWEEN :start AND :end
                           GROUP BY event_name ORDER BY n DESC,name LIMIT 150""",
                args,
            ).fetchall()
            names = [r["name"] for r in types]
            if not steps:
                preferred = ["signup", "connect", "run"]
                choices = (
                    [s for s in names if not s.startswith("$")] + names + preferred
                )
                steps = (
                    preferred
                    if all(x in names for x in preferred)
                    else list(dict.fromkeys(choices))[:3]
                )
            args.update(zip(("a", "b", "c"), steps))
            stages = list(db.execute(FUNNEL, args).fetchone())
            totals = db.execute(
                """SELECT count(*),count(DISTINCT person),
                    count(DISTINCT distinct_id),count(DISTINCT event_name)
                    FROM resolved WHERE occurred_ms BETWEEN :start AND :end""",
                args,
            ).fetchone()
            daily = dict(
                db.execute(
                    """SELECT cast(occurred_ms/86400000 AS INTEGER),count(*)
                     FROM events WHERE occurred_ms BETWEEN :start AND :end GROUP BY 1""",
                    args,
                )
            )
            recent = db.execute(
                """SELECT event_id,event_name,distinct_id,person,occurred_ms,
                     received_ms,delivery,substr(properties,1,4000) AS preview,
                     length(properties)>4000 AS clipped FROM resolved
                     WHERE occurred_ms BETWEEN :start AND :end
                     ORDER BY received_ms DESC,occurred_ms DESC LIMIT 25""",
                args,
            )
            return {
                "events": totals[0],
                "people": totals[1],
                "ids": totals[2],
                "types": totals[3],
                "choices": names,
                "steps": steps,
                "stages": stages,
                "daily": [
                    [d * MILLIS, daily.get(d, 0)] for d in range(first, first + days)
                ],
                "recent": [dict(r) for r in recent],
                "pending": db.execute(
                    "SELECT count(*) FROM events WHERE delivery=1"
                ).fetchone()[0],
                "mirror": bool(self.arn),
                "problem": self.problem,
            }

    def worker(self, stop):
        backoff = 1
        while not stop.is_set():
            try:
                n = self.flush()
                backoff = 1
                self.problem = None
                if n < 100:
                    stop.wait(2)
            except Exception as exc:  # noqa: BLE001 - keep unconfirmed writes for retry
                self.problem = type(exc).__name__
                print(
                    f"S3 delivery paused ({self.problem}). Retrying in {backoff}s.",
                    flush=True,
                )
                stop.wait(backoff)
                backoff = min(60, backoff * 2)
