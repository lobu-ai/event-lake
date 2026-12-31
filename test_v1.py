"""Run with python -m unittest test_v1 in the starter directory."""

import sqlite3
import unittest
from uuid import uuid4

from v1 import handle

NOW = "2026-12-31T10:00:00.123Z"


def event(**updates):
    row = {
        "event": "signed_up",
        "distinct_id": "client-7",
        "uuid": str(uuid4()),
        "timestamp": NOW,
    }
    return {**row, **updates}


class CaptureV1(unittest.TestCase):
    def setUp(self):
        self.saved = []
        self.headers = {
            "user-agent": "test",
            "posthog-sdk-info": "example/1.2",
            "posthog-request-id": str(uuid4()),
            "posthog-request-timestamp": NOW,
            "posthog-attempt": "1",
        }

    def send(self, *events, ai=False, created_at=NOW):
        return handle(
            {"created_at": created_at, "batch": list(events)},
            self.headers,
            ai,
            self.saved.extend,
        )

    def test_mixed_batch_duplicate_ids_and_metadata(self):
        valid = event(session_id="s", window_id="w", properties={"plan": "trial"})
        duplicate = dict(valid, uuid=valid["uuid"].replace("-", "").upper())
        invalid = event(properties=None)
        code, body = self.send(valid, invalid, duplicate, duplicate)
        self.assertEqual(code, 200)
        self.assertEqual(
            body["results"],
            {
                valid["uuid"]: {"result": "ok", "duplicates_dropped": 2},
                invalid["uuid"]: {
                    "result": "drop",
                    "details": "malformed_event_properties",
                },
            },
        )
        self.assertEqual(len(self.saved), 1)
        self.assertEqual(
            self.saved[0]["properties"],
            {
                "plan": "trial",
                "$session_id": "s",
                "$window_id": "w",
                "$lib": "example",
                "$lib_version": "1.2",
            },
        )
        self.assertEqual(valid["properties"], {"plan": "trial"})

    def test_request_errors_are_atomic(self):
        for invalid, expected in [
            (event(uuid=""), "missing_event_uuid"),
            (event(uuid="wrong"), "invalid_event_uuid"),
            (event(distinct_id=5), "request_parsing_error"),
            (event(timestamp=None), "request_parsing_error"),
            (event(event=None), "request_parsing_error"),
            ("bad record", "request_parsing_error"),
        ]:
            code, body = self.send(event(), invalid)
            self.assertEqual((code, body["error"]), (400, expected))
        self.assertEqual(self.send()[1]["error"], "empty_batch")
        self.assertEqual(
            self.send(event(), created_at="no")[1]["error"], "invalid_batch"
        )
        self.assertEqual(self.send(*([event()] * 1001))[0], 413)
        self.assertEqual(self.saved, [])

    def test_headers_and_error_privacy(self):
        self.headers["posthog-attempt"] = "0"
        code, body = self.send(event())
        self.assertEqual((code, body["error"]), (400, "invalid_header_value"))
        del self.headers["posthog-request-id"]
        self.assertEqual(self.send(event())[1]["error"], "missing_required_headers")
        self.assertEqual(self.saved, [])

    def test_individual_drops(self):
        cases = [
            (event(event=""), "missing_event_name"),
            (event(event="é" * 101), "event_name_too_long"),
            (event(distinct_id=" "), "missing_distinct_id"),
            (event(distinct_id="é" * 101), "distinct_id_too_large"),
            (event(timestamp="2026-02-30T13:00:01.123Z"), "invalid_event_timestamp"),
            (event(options={"cookieless_mode": "maybe"}), "invalid_options"),
            (event(properties={"data": "x" * 262144}), "event_too_big"),
        ]
        code, body = self.send(*(row for row, _ in cases))
        self.assertEqual(code, 200)
        for row, detail in cases:
            self.assertEqual(
                body["results"][row["uuid"]], {"result": "drop", "details": detail}
            )
        self.assertEqual(self.saved, [])

    def test_ai_route_and_options(self):
        trace = event(
            event="$ai_generation",
            properties={"$lib": "custom"},
            options={"process_person_profile": False},
        )
        other = event()
        code, body = self.send(trace, other, ai=True)
        self.assertEqual(code, 200)
        self.assertEqual(body["results"][other["uuid"]]["details"], "misrouted_event")
        self.assertEqual(body["results"][trace["uuid"]]["result"], "ok")
        self.assertEqual(
            self.saved[0]["properties"],
            {
                "$lib": "custom",
                "$process_person_profile": False,
            },
        )

    def test_store_errors_propagate(self):
        def busy(rows):
            raise sqlite3.OperationalError("busy")

        with self.assertRaises(sqlite3.OperationalError):
            handle({"created_at": NOW, "batch": [event()]}, self.headers, False, busy)


if __name__ == "__main__":
    unittest.main()
