"""Exercise the Lobu projection against the collector's actual SQLite schema."""

import json
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path

from analytics import windows
from capture import normalize
from store import MILLIS, Store

DAY = MILLIS
TODAY = 1_735_689_600_000  # 2025-01-01 00:00:00 UTC
NOW = TODAY + DAY // 2


def event(name, who, when, **properties):
    return normalize(
        {
            "event": name,
            "distinct_id": who,
            "timestamp": when,
            "properties": properties,
        },
        NOW,
    )


class Analytics(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "test.db"
        self.store = Store(self.path)

    def test_retries_late_identity_and_strict_funnel(self):
        props = {"$session_id": "session-secret", "account_id": "org-secret"}
        rows = [
            event("connect", "user-secret", TODAY, **props),
            event("run", "user-secret", TODAY + 4),
            event("signup", "device-secret", TODAY + 1, email="secret", **props),
            event("connect", "user-secret", TODAY + 1),
            event("run", "user-secret", TODAY + 2),
            event("connect", "user-secret", TODAY + 3),
        ]
        self.assertEqual(self.store.add(rows + rows), 6)
        self.assertEqual(windows(self.store, NOW)["today"]["stages"], [1, 0, 0])
        self.store.add(
            [
                event(
                    "$identify",
                    "user-secret",
                    NOW,
                    **{"$anon_distinct_id": "device-secret"},
                )
            ]
        )
        reports = windows(self.store, NOW)
        self.assertNotIn("secret", json.dumps(reports))
        report = reports["today"]
        self.assertEqual(
            set(report),
            {
                "start",
                "end",
                "as_of",
                "events",
                "people",
                "ids",
                "steps",
                "stages",
                "daily",
                "top",
                "retention",
                "cohorts",
                "accounts",
                "sessions",
                "pending",
                "mirror",
            },
        )
        self.assertEqual(report["stages"], [1, 1, 1])
        self.assertEqual(
            report["daily"],
            [
                {
                    "day": "2025-01-01",
                    "events": 7,
                    "people": 1,
                    "accounts": 1,
                    "sessions": 1,
                }
            ],
        )
        self.assertEqual(report["ids"], 2)
        self.assertEqual(report["sessions"], 1)
        self.assertEqual(report["accounts"], 1)
        self.assertEqual(report["top"][0], {"name": "connect", "count": 3})
        custom = windows(self.store, NOW, ("signup", "connect", "saved"))["today"]
        self.assertEqual(custom["stages"], [1, 1, 0])
        self.assertEqual(custom["steps"][-1], "saved")

    def test_day_seven_is_a_complete_utc_day_after_first_signup(self):
        first = TODAY - 8 * DAY
        self.store.add(
            [
                event("signup", "a", first + DAY - 1),
                event("run", "a", TODAY - DAY),
                event("run", "a", TODAY - 1),
                event("signup", "b", first),
                event("run", "b", TODAY - 1),
                event("signup", "c", first),
                event("run", "c", TODAY - DAY - 1),
                event("run", "c", TODAY),
                event("signup", "old", TODAY - 50 * DAY),
                event("signup", "old", first),
                event("run", "old", TODAY - 1),
                event("signup", "new", TODAY - 7 * DAY),
                event("run", "new", TODAY),
            ]
        )
        reports = windows(self.store, NOW)
        self.assertEqual(reports["week"]["retention"], [])
        self.assertEqual(
            reports["month"]["retention"],
            [{"day": "2024-12-24", "eligible": 3, "returned": 2}],
        )
        self.assertEqual(
            reports["month"]["cohorts"][0],
            {"day": "2024-12-24", "size": 3, "d1": 0, "d3": 0, "d7": 2, "d14": None},
        )
        self.assertIsNone(reports["month"]["cohorts"][1]["d7"])
        final = windows(self.store, TODAY + DAY - 1)["month"]
        self.assertEqual(
            final["retention"][-1],
            {"day": "2024-12-25", "eligible": 1, "returned": 1},
        )

    def test_utc_boundaries_zero_fill_and_queue(self):
        store = Store(self.path, "mock-target", "mock-region")
        offsets = [
            -30 * DAY,
            -29 * DAY,
            -6 * DAY,
            -DAY,
            -1,
            0,
            NOW - TODAY,
            NOW - TODAY + 1,
        ]
        store.add([event("visit", "a", TODAY + n) for n in offsets])
        reports = windows(store, NOW)
        self.assertEqual(set(reports), {"today", "week", "month", "yesterday"})
        for key, count, days in [
            ("today", 2, 1),
            ("week", 5, 7),
            ("month", 6, 30),
            ("yesterday", 2, 1),
        ]:
            report = reports[key]
            self.assertTrue(report["mirror"])
            self.assertEqual(report["pending"], len(offsets))
            self.assertEqual(report["events"], count)
            self.assertEqual(len(report["daily"]), days)
            self.assertEqual(sum(r["events"] for r in report["daily"]), count)
        self.assertEqual(reports["today"]["as_of"], "2025-01-01T12:00:00.000Z")
        self.assertEqual(reports["yesterday"]["as_of"], "2024-12-31T23:59:59.999Z")
        self.assertEqual(reports["month"]["start"], "2024-12-03")
        self.assertEqual(reports["month"]["daily"][1]["people"], 0)

    def test_session_pairs_string_properties_and_bounded_names(self):
        rows = [
            event("visit", p, NOW, account_id="org", **{"$session_id": "same"})
            for p in ["a", "a", "b"]
        ]
        rows += [
            event("visit", "a", NOW, account_id=v, **{"$session_id": v})
            for v in (None, False, 42, [], {}, "  ", "\t")
        ]
        rows += [event(f"event-{i:02}", "a", NOW) for i in range(15)]
        self.store.add(rows)
        report = windows(self.store, NOW)["today"]
        self.assertEqual(report["accounts"], 1)
        self.assertEqual(report["sessions"], 2)
        self.assertEqual(len(report["top"]), 12)
        self.assertEqual(report["top"][-1], {"name": "event-10", "count": 1})
        for name in [" ", "é" * 101, None]:
            with self.assertRaises(ValueError):
                windows(self.store, NOW, ("signup", name, "run"))

    def test_concurrent_arrivals_wait_for_next_snapshot(self):
        writer = Store(self.path)
        original_db = self.store.db
        inserted = []

        def concurrent_write(sql):
            if "FROM resolved" in sql and not inserted:
                inserted.append(writer.add([event("visit", "a", NOW)]))

        @contextmanager
        def reading():
            with original_db() as db:
                db.set_trace_callback(concurrent_write)
                yield db

        self.store.db = reading
        reports = windows(self.store, NOW)
        self.assertEqual(inserted, [1])
        self.assertTrue(all(r["events"] == 0 for r in reports.values()))
        self.assertEqual(windows(self.store, NOW)["today"]["events"], 1)
