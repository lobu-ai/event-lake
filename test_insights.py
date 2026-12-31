"""Full-snapshot DuckDB parity tests for the six insight editors."""

import json
import unittest
from importlib.util import find_spec

from bridge import project
from insights import insight
from store import MILLIS as DAY
from warehouse import prepare

ZERO = 1_709_078_400_000  # 2024-02-28 UTC
SALT = b"fixed-local-test-salt"


@unittest.skipUnless(find_spec("duckdb"), "Requires requirements-iceberg.txt")
class Insights(unittest.TestCase):
    def setUp(self):
        import duckdb

        self.db = duckdb.connect(config={"threads": 2})
        self.addCleanup(self.db.close)
        self.db.execute("""
            CREATE TEMP TABLE lake_source (
                event_id VARCHAR, event_name VARCHAR, distinct_id VARCHAR,
                occurred_ms BIGINT, received_ms BIGINT, properties VARCHAR
            )
        """)
        self.seq = 0

    def hit(self, user, event, offset, session=None, channel=None, plan=None, **extra):
        at = ZERO + offset
        self.seq += 1
        self.db.execute(
            "INSERT INTO lake_source VALUES (?, ?, ?, ?, ?, ?)",
            [
                str(self.seq),
                event,
                user,
                at,
                at + 1,
                json.dumps(
                    {"$session_id": session, "channel": channel, "plan": plan, **extra}
                ),
            ],
        )

    def read(self, kind, until=3 * DAY - 1, **params):
        cfg = {
            "kind": kind,
            "steps": ["visit", "trial", "pay"],
            "first": "visit",
            "last": "pay",
            "event": "",
            "channel": "",
            "plan": "",
            "split": "",
            "measure": "people",
            "group": "",
            "deadline": "0",
            "startEvent": "visit",
            **params,
        }
        self.db.execute("DROP TABLE IF EXISTS resolved")
        prepare(self.db)
        return insight(self.db, cfg, ZERO, ZERO + until, SALT)

    def test_trend_filter_privacy_and_dedup_across_days(self):
        event = "hello'); SELECT 2; --"
        for at in [0, 1, DAY]:
            self.hit("p1", event, at, channel="search", plan="private-value")
        self.hit("p2", "other", 0, channel="search")
        self.hit("p3", event, DAY, channel="other-private", plan="trial")
        result = self.read("Trends", channel="search", split="plan", event=event)
        self.assertEqual(result["matched"], 4)
        self.assertEqual(result["trends"][0]["values"], [1, 1, 0])
        self.assertEqual(result["trends"][0]["total"], 1)
        self.assertEqual(result["trends"][0]["label"], "Unknown")
        self.assertNotIn("private-value", json.dumps(result))
        actual = self.read("Trends", measure="events", event=event, split="channel")
        self.assertEqual(actual["trends"][0]["values"], [2, 1, 0])
        self.assertEqual(actual["trends"][0]["users"], 1)
        self.assertEqual(actual["trends"][0]["total"], 3)
        self.assertEqual(actual["trends"][1]["label"], "Unknown")
        self.assertEqual(self.read("Trends", plan="trial")["matched"], 1)

    def test_resolve_earlier_claims_before_filters_and_ignore_delivery_retries(self):
        self.hit("owner", "$identify", -DAY, **{"$anon_distinct_id": "anon"})
        self.hit("anon", "visit", 0, channel="search")
        self.hit("owner", "trial", 1, channel="search")
        self.hit("owner", "pay", 2, channel="search")
        self.db.execute("INSERT INTO lake_source SELECT * FROM lake_source")
        result = self.read("Funnels", channel="search")
        self.assertEqual(result["matched"], 3)
        self.assertEqual(result["funnel"]["counts"], [1, 1, 1])

    def test_totals_use_all_rows_and_samples_are_capped(self):
        self.db.execute(
            """
            INSERT INTO lake_source SELECT 'id-' || i, 'visit', 'person-' || i, $t+i, $t+i,
              '{"channel":"search","plan":"trial"}' FROM range(15000) t(i)
        """,
            {"t": ZERO},
        )
        for i in range(8):
            self.hit("p1", f"extra-{i}", i)
        result = self.read("Trends", split="event")
        self.assertEqual(len(result["trends"]), 7)
        self.assertEqual(result["seriesCount"], 9)
        self.assertEqual(result["trends"][0]["users"], 15000)
        self.assertEqual(len(result["trends"][0]["people"]), 20)
        funnel = self.read("Funnels")["funnel"]
        self.assertEqual(funnel["counts"], [15000, 0, 0])
        self.assertEqual(len(funnel["drops"][1]), 20)
        self.assertNotIn("person-", json.dumps([result, funnel]))

    def test_funnel_deadline_retries_and_first_entry_attribution(self):
        self.hit("early", "visit", 0, channel="direct")
        self.hit("late", "visit", 0, channel="search")
        self.hit("early", "trial", 1)
        self.hit("late", "trial", 2)
        self.hit("early", "visit", DAY, channel="search")
        self.hit("late", "pay", DAY + 1)
        self.hit("early", "trial", DAY + 2)
        self.hit("early", "pay", 2 * DAY)
        actual = self.read("Funnels", deadline="1", group="channel")["funnel"]
        self.assertEqual(actual["counts"], [2, 2, 1])
        self.assertEqual(
            actual["groups"],
            [
                {"label": "direct", "counts": [1, 1, 1]},
                {"label": "search", "counts": [1, 1, 0]},
            ],
        )
        actor = project(
            {
                "distinct_id": "late",
                "event_id": "id",
                "event_name": "visit",
                "occurred_ms": ZERO,
                "properties": "{}",
            },
            SALT,
        )["actor"]
        self.assertEqual(actual["drops"], [[], [], [actor[:16]]])
        self.assertEqual(self.read("Funnels")["funnel"]["counts"], [2, 2, 2])

    def test_funnel_ties_cannot_advance_multiple_steps(self):
        self.hit("a", "open", 0)
        self.hit("a", "open", 0)
        self.hit("a", "open", 1)
        self.hit("a", "save", 1)
        steps = ["open", "open", "save", "save", "save"]
        self.assertEqual(
            self.read("Funnels", steps=steps)["funnel"]["counts"], [1, 1, 0, 0, 0]
        )
        for t in [2, 3, 4]:
            self.hit("a", "save", t)
        self.assertEqual(self.read("Funnels", steps=steps)["funnel"]["counts"], [1] * 5)
        self.assertEqual(
            self.read("Funnels", steps=["a", "b"])["funnel"]["counts"], [0, 0]
        )

    def test_retention_complete_days_and_older_entries(self):
        self.hit("old", "visit", -1)
        self.hit("old", "visit", 0)
        self.hit("a", "visit", 0)
        self.hit("b", "visit", DAY - 1)
        self.hit("b", "pay", DAY)
        self.hit("b", "pay", DAY + 2)
        self.hit("a", "pay", 7 * DAY)
        self.hit("b", "pay", 7 * DAY + 1)
        result = self.read("Retention", 8 * DAY - 2)
        self.assertEqual(
            result["cohorts"],
            [
                {
                    "day": "2024-02-28",
                    "size": 2,
                    "values": [1, 0, 0, 0, 0, 0, None, None],
                }
            ],
        )
        self.assertEqual(
            self.read("Retention", 8 * DAY - 1)["cohorts"][0]["values"][-2], 2
        )

    def test_paths_require_explicit_sessions_and_skip_identify(self):
        self.hit("a", "visit", 0)
        self.hit("b", "visit", 1, "s")
        self.hit("a", "visit", 2, "other")
        for i, name in enumerate(
            ["before", "visit", "$identify", "pay", "visit", "done", "after"]
        ):
            self.hit("a", name, i, "s")
        self.assertEqual(
            self.read("User paths")["paths"],
            [
                {"steps": ["visit"], "count": 2},
                {"steps": ["visit", "pay", "visit", "done"], "count": 1},
            ],
        )

    def test_stickiness_and_lifecycle_include_inactive_days(self):
        self.hit("a", "hit", -2 * DAY)
        self.hit("b", "hit", -DAY)
        self.hit("c", "hit", -1)
        self.hit("d", "other", -1)
        self.hit("a", "hit", 0)
        self.hit("a", "hit", 0)
        self.hit("c", "hit", 1)
        self.hit("d", "hit", DAY - 1)
        self.hit("a", "hit", 2 * DAY)
        self.hit("e", "hit", 2 * DAY + 1)
        self.assertEqual(
            self.read("Stickiness", event="hit")["stickiness"],
            [{"days": 1, "people": 3}, {"days": 2, "people": 1}],
        )
        self.assertEqual(
            self.read("Lifecycle", event="hit")["lifecycle"],
            [
                {
                    "day": "2024-02-28",
                    "fresh": 1,
                    "returning": 1,
                    "resurrected": 1,
                    "dormant": 1,
                },
                {
                    "day": "2024-02-29",
                    "fresh": 0,
                    "returning": 0,
                    "resurrected": 0,
                    "dormant": 3,
                },
                {
                    "day": "2024-03-01",
                    "fresh": 1,
                    "returning": 0,
                    "resurrected": 1,
                    "dormant": 0,
                },
            ],
        )
