"""Exercise the public capture surface and SQLite without contacting AWS."""

import base64
import gzip
import json
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlencode
from uuid import uuid4

import httpx

import capture
from server import DEMO_TOKEN, make_app
from store import Store, now


class Collector(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "test.db"
        self.db = Store(self.path)
        self.http = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=make_app(self.db)),
            base_url="http://127.0.0.1:8787",
        )
        self.addAsyncCleanup(self.http.aclose)
        self.example = {
            "api_key": DEMO_TOKEN,
            "event": "signup",
            "distinct_id": "A",
            "uuid": str(uuid4()),
        }

    async def test_legacy_routes_and_retries(self):
        for path in ("i/v0/e/", "batch/", "capture", "e/"):
            result = await self.http.post("/" + path, json=self.example)
            self.assertEqual(result.status_code, 200)
        self.assertEqual(self.db.report(7)["events"], 1)
        payload = {
            "event": "run",
            "properties": {"distinct_id": "A", "token": DEMO_TOKEN, "plan": "free"},
        }
        data = urlencode(
            {"data": base64.b64encode(json.dumps(payload).encode()).decode()}
        )
        result = await self.http.post("/e/", content=data)
        self.assertEqual(result.status_code, 200)
        payload["uuid"] = str(uuid4())
        result = await self.http.post(
            "/e/", content=gzip.compress(json.dumps([payload]).encode())
        )
        self.assertEqual(result.status_code, 200)
        report = self.db.report(7)
        self.assertEqual(report["events"], 3)
        self.assertNotIn(DEMO_TOKEN, json.dumps(report))

    async def test_v1_ack_retry_and_mixed_batch(self):
        stamp = "2026-12-01T23:59:59.001Z"
        item = {
            "uuid": str(uuid4()),
            "event": "run",
            "distinct_id": "A",
            "timestamp": stamp,
        }
        other = dict(item, uuid=str(uuid4()), event="")
        headers = {
            "Authorization": "Bearer " + DEMO_TOKEN,
            "PostHog-Request-Id": str(uuid4()),
            "PostHog-Attempt": "1",
            "PostHog-Request-Timestamp": stamp,
            "PostHog-Sdk-Info": "smoke/1",
            "Content-Encoding": "gzip",
            "Content-Type": "application/json",
        }
        for _ in range(2):
            res = await self.http.post(
                "/i/v1/analytics/events",
                headers=headers,
                content=gzip.compress(
                    json.dumps({"batch": [item, other], "created_at": stamp}).encode()
                ),
            )
            self.assertEqual(res.status_code, 200)
            self.assertEqual(
                res.headers["posthog-request-id"], headers["PostHog-Request-Id"]
            )
            self.assertEqual(res.json()["results"][item["uuid"]]["result"], "ok")
            self.assertEqual(res.json()["results"][other["uuid"]]["result"], "drop")
        with self.db.db() as db:
            self.assertEqual(db.execute("select count(*) from events").fetchone()[0], 1)

    async def test_wrong_token_and_bad_requests_are_atomic(self):
        for change, status in [
            ({"api_key": "other"}, 401),
            ({"properties": []}, 400),
            ({"timestamp": "yesterday"}, 400),
            ({"event": ""}, 400),
        ]:
            result = await self.http.post(
                "/batch/",
                json={
                    "api_key": DEMO_TOKEN,
                    "batch": [self.example, {**self.example, **change}],
                },
            )
            self.assertEqual(result.status_code, status)
        bad = await self.http.post(
            "/e/", content=gzip.compress(b"x" * (capture.MAX_BODY + 10))
        )
        self.assertEqual(bad.status_code, 413)
        self.assertEqual(self.db.report(7)["events"], 0)

    async def test_dashboard_guard_and_cors(self):
        self.assertEqual((await self.http.get("/")).status_code, 200)
        self.assertEqual((await self.http.get("/api/report")).status_code, 200)
        for field in ("host", "origin"):
            self.assertEqual(
                (
                    await self.http.get(
                        "/api/report", headers={field: "outside.example"}
                    )
                ).status_code,
                403,
            )
        self.assertEqual(
            (await self.http.get("/api/report?step=only")).status_code, 400
        )
        self.assertEqual(
            (
                await self.http.post(
                    "/e/", headers={"Origin": "https://example.org"}, json=self.example
                )
            ).status_code,
            403,
        )
        ok = await self.http.options("/e/", headers={"Origin": "http://localhost:8080"})
        self.assertEqual(
            ok.headers["Access-Control-Allow-Origin"], "http://localhost:8080"
        )
        self.assertNotIn(
            "Access-Control-Allow-Origin", (await self.http.get("/api/report")).headers
        )

    async def test_identity_link_and_conflict(self):
        t = now() - 5000

        def row(name, who, offset, **props):
            return capture.normalize(
                {
                    "event": name,
                    "distinct_id": who,
                    "timestamp": t + offset,
                    "properties": props,
                },
                t,
            )

        self.db.add(
            [
                row("connect", "user", 0),
                row("signup", "anon", 1),
                row("$identify", "user", 2, **{"$anon_distinct_id": "anon"}),
                row("connect", "user", 3),
                row("run", "user", 4),
            ]
        )
        steps = ["signup", "connect", "run"]
        self.assertEqual(self.db.report(7, steps)["stages"], [1, 1, 1])
        self.db.add([row("$identify", "different", 5, **{"$anon_distinct_id": "anon"})])
        self.assertEqual(self.db.report(7, steps)["stages"], [1, 0, 0])

    async def test_mirror_retry_and_restart(self):
        event = capture.normalize(self.example, now())
        self.db.add([event])
        queue = Store(self.path, "target", "region")
        queue.add([dict(event, event_id=str(i)) for i in range(101)])
        with self.assertRaises(RuntimeError):
            queue.flush(lambda rows, *args: len(rows) - 1)
        restarted = Store(self.path, "target", "region")
        self.assertEqual(restarted.report(7)["pending"], 101)
        self.assertEqual(restarted.flush(lambda rows, *args: len(rows)), 100)
        self.assertEqual(restarted.flush(lambda rows, *args: len(rows)), 1)
        self.assertEqual(restarted.report(7)["pending"], 0)
        with self.assertRaises(ValueError):
            Store(self.path, "other", "region")


if __name__ == "__main__":
    unittest.main()
