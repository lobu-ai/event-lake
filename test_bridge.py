"""Exercise retries and the exact data that crosses the workspace boundary."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

from bridge import Gateway, Projector, project
from capture import normalize
from store import Store, now


class BridgeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name) / "collector.db")
        self.api = Mock()
        self.client = Projector(
            self.store, self.api, b"workspace-a", ("signup", "connect", "run")
        )

    @staticmethod
    def event(name="signup", person="private-actor", **props):
        return normalize(
            {"event": name, "distinct_id": person, "properties": props}, now()
        )

    def test_allowlist_and_identity(self):
        device = self.event(person="private-device")
        link = self.event(
            "$identify",
            **{
                "$anon_distinct_id": "private-device",
                "email": "private-email",
                "account_id": "private-actor",
                "$session_id": "private-session",
                "secret": {"ignored": True},
            },
        )
        item = project(link, b"one")
        self.assertEqual(
            set(item), {"name", "actor", "anon", "at_ms", "id", "session", "account"}
        )
        self.assertNotIn("private", json.dumps(item))
        self.assertNotIn(link["event_id"], json.dumps(item))
        self.assertEqual(item["anon"], project(device, b"one")["actor"])
        self.assertNotEqual(item["account"], item["actor"])
        self.assertNotEqual(item["actor"], project(link, b"two")["actor"])
        opted = self.event(
            "$identify",
            **{"$anon_distinct_id": "private-device", "$process_person_profile": False},
        )
        self.assertIsNone(project(opted, b"one")["anon"])

    def test_only_known_dimensions_can_leave_the_collector(self):
        ok = project(self.event(channel="email", plan="pro"), b"one")
        self.assertEqual((ok["channel"], ok["plan"]), ("email", "pro"))
        bad = project(
            self.event(channel="alice@example.test", plan={"name": "paid"}), b"one"
        )
        self.assertNotIn("channel", bad)
        self.assertNotIn("plan", bad)

    def test_partial_failure_and_restart(self):
        self.store.add([self.event() for _ in range(102)])
        self.api.send.side_effect = [None, TimeoutError()]
        with self.assertRaises(TimeoutError):
            self.client.sync()
        self.api.publish.assert_not_called()
        failed = self.api.send.call_args.args[0]
        self.assertEqual(len(failed), 2)
        self.api.send.side_effect = None
        self.client.sync()
        self.assertEqual(self.api.send.call_args.args[0], failed)
        self.assertEqual(self.api.send.call_count, 3)
        self.assertEqual(self.api.publish.call_args.args[0]["month"]["events"], 102)
        restarted = Projector(self.store, self.api, b"workspace-a", self.client.steps)
        restarted.sync()
        self.assertEqual(self.api.send.call_count, 3)
        self.assertEqual(self.api.publish.call_count, 2)

    def test_report_retry_does_not_duplicate_webhooks(self):
        row = self.event()
        self.store.add([row, row])
        self.api.publish.side_effect = [OSError(), None]
        with self.assertRaises(OSError):
            self.client.sync()
        self.client.sync()
        self.api.send.assert_called_once()
        self.assertEqual(self.api.publish.call_count, 2)

    def test_receipt_and_dedupe(self):
        api = Gateway(8787, "synthetic")
        api.post = Mock(
            side_effect=[{"ok": True}, {"ok": True, "id": 23, "duplicate": True}]
        )
        with self.assertRaises(RuntimeError):
            api.send([{"id": "first"}])
        api.send([{"id": "first"}])
        self.assertEqual(*api.post.call_args_list)
