"""The local connector is a bounded report service, never a raw SQL proxy."""

import hmac
import json
import unittest
from contextlib import contextmanager
from importlib.util import find_spec
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

from reader_server import Reader, parse_insight, serve_reader

TOKEN = "synthetic-reader-token"
STEPS = ("signup", "connect", "run")
PAGE = {"report": "lake_funnel", "offset": 0, "limit": 1}
CFG = {
    "kind": "Funnels",
    "days": "7",
    "steps": list(STEPS),
    "channel": "",
    "plan": "",
    "first": "signup",
    "last": "run",
    "startEvent": "landing",
    "measure": "people",
    "group": "channel",
    "split": "",
    "deadline": "0",
    "event": "",
}


def encode(value):
    return json.dumps(value).encode().hex()


class ReaderTests(unittest.TestCase):
    def test_malformed_insight_fails_before_a_scan(self):
        self.assertEqual(parse_insight(encode(CFG)), CFG)
        for bad in [
            "0",
            "{}",
            "1" * 8193,
            encode({}),
            encode({**CFG, "days": "100"}),
            encode({**CFG, "group": "query"}),
            encode({**CFG, "steps": ["a"]}),
            encode({**CFG, "event": "x" * 201}),
            encode({**CFG, "sql": "SELECT 1"}),
        ]:
            with self.subTest(bad=bad[:64]), self.assertRaises(ValueError):
                parse_insight(bad)

    def test_authenticated_bounded_loopback_only(self):
        source = Mock(side_effect=AssertionError("Unexpected scan"))
        reader = Reader(STEPS, b"salt", source)
        client = build_opener(ProxyHandler({}))
        with serve_reader(reader, TOKEN, 0) as port:

            def post(data, secret=TOKEN):
                req = Request(
                    f"http://127.0.0.1:{port}/v1/reports",
                    data=json.dumps(data).encode(),
                    headers={
                        "Authorization": "Bearer " + secret,
                        "Content-Type": "application/json",
                    },
                )
                with client.open(req, timeout=2) as resp:
                    return json.load(resp)

            for body, secret, status in [
                (PAGE, "wrong", 401),
                ({**PAGE, "report": "other"}, TOKEN, 400),
                ({**PAGE, "limit": 501}, TOKEN, 400),
                ({**PAGE, "offset": -1}, TOKEN, 400),
                ({**PAGE, "offset": True}, TOKEN, 400),
                ({**PAGE, "sql": "query"}, TOKEN, 400),
                ({**PAGE, "report": "lake_insight", "input": "bad"}, TOKEN, 400),
                ({**PAGE, "report": "lake_person", "input": "not-valid"}, TOKEN, 400),
                ({"x": "X" * 9000}, TOKEN, 413),
            ]:
                with self.assertRaises(HTTPError) as raised:
                    post(body, secret)
                self.assertEqual(raised.exception.code, status)
            source.assert_not_called()

    def test_cache_reuses_snapshot_and_fails_closed(self):
        visits = []

        @contextmanager
        def source():
            visits.append("open")
            try:
                yield object()
            finally:
                visits.append("close")

        reader = Reader(STEPS, b"salt", source)
        self.addCleanup(reader.close)
        with patch(
            "reader_server.reports", return_value={"lake_funnel": [1, 2, 3]}
        ) as query:
            self.assertEqual(reader.page(PAGE), {"rows": [1], "total": 3})
            self.assertEqual(
                reader.page({**PAGE, "offset": 1}), {"rows": [2], "total": 3}
            )
            self.assertEqual(visits, ["open"])
            reader.expires = 0
            query.side_effect = RuntimeError("unavailable")
            with self.assertRaises(RuntimeError):
                reader.page(PAGE)
            self.assertEqual(visits, ["open", "close", "open", "close"])
            self.assertFalse(reader.cache)

    @unittest.skipUnless(find_spec("duckdb"), "Requires requirements-iceberg.txt")
    def test_full_archive_independent_of_recent_sample(self):
        import duckdb

        @contextmanager
        def source():
            with duckdb.connect(config={"threads": 2}) as db:
                db.execute("""
                    CREATE TABLE lake_source AS
                    SELECT 'id-' || i AS event_id, 'signup' AS event_name, 'hidden-' || i AS distinct_id,
                      1700000000000+i AS occurred_ms, 1700000000000+i AS received_ms,
                      '{"plan":"pro","password":"not-for-ui"}' AS properties
                    FROM range(12000) t(i)
                """)
                db.execute("SET enable_external_access = false")
                yield db

        reader = Reader(STEPS, b"salt", source)
        self.addCleanup(reader.close)
        with patch("reader_server.now", return_value=1700000500000):
            window = reader.page({**PAGE, "report": "lake_windows"})
            self.assertEqual(window["rows"][0]["metadata"]["people"], 12000)
            recent = reader.page({**PAGE, "report": "lake_recent", "limit": 500})
            self.assertTrue(recent["rows"][0]["limited"])
            self.assertLess(sum(len(r["items"]) for r in recent["rows"]), 12000)
            custom = reader.page(
                {**PAGE, "report": "lake_insight", "input": encode(CFG)}
            )
            self.assertEqual(
                custom["rows"][0]["data"]["funnel"]["counts"], [12000, 0, 0]
            )
            opts = reader.page({**PAGE, "report": "lake_options"})
            self.assertEqual(opts["rows"][0]["name"], "signup")
            self.assertEqual(opts["rows"][0]["plan"], ["pro"])
            prefix = hmac.digest(b"salt", b"user:hidden-0", "sha256").hex()[:16]
            self.assertNotIn(prefix, json.dumps(recent))
            person = reader.page({**PAGE, "report": "lake_person", "input": prefix})
            self.assertEqual(person["rows"][0]["items"][0][3], prefix)
            self.assertEqual(person["rows"][0]["items"][0][2], 1700000000000)
            self.assertFalse(person["rows"][0]["limited"])
            self.assertEqual(
                reader.page({**PAGE, "report": "lake_person", "input": "0" * 16})[
                    "total"
                ],
                0,
            )
            for value in (window, recent, custom, person, opts):
                text = json.dumps(value)
                self.assertNotIn("hidden-", text)
                self.assertNotIn("not-for-ui", text)
