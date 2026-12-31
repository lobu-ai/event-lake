"""Offline transport checks. Uses no AWS account or network."""

import json
import unittest
from unittest.mock import Mock, patch

import s3sink

ARN = (
    "arn:aws:s3tables:us-east-2:111122223333:bucket/example-bucket/table/example-table"
)
REGION = "us-east-2"
ROW = {
    "event_id": "id-1",
    "event_name": "report opened",
    "distinct_id": "anon-1",
    "occurred_ms": 1790000000000,
    "received_ms": 1790000001234,
    "properties": '{"name":"İpek","details":{"line":"a\\nb","rank":3}}',
}


class SinkTests(unittest.TestCase):
    def setUp(self):
        self.client = Mock()

    def send(self, rows):
        return s3sink.put_events(rows, ARN, REGION, client=self.client)

    def test_utf8_ndjson(self):
        rows = [ROW, dict(ROW, event_id="id-2", event_name="line\nbreak")]
        self.client.put_rows.return_value = {"acceptedRows": 2}
        self.assertEqual(self.send(rows), 2)
        self.client.put_rows.assert_called_once()
        args = self.client.put_rows.call_args.kwargs
        self.assertEqual(args["tableARN"], ARN)
        self.assertEqual(args["payloadFormat"], "JSON")
        body = args["payload"]
        self.assertEqual(body.count(b"\n"), 2)
        self.assertIn("İpek".encode(), body)
        self.assertEqual([json.loads(line) for line in body.splitlines()], rows)

    def test_validate_before_sending(self):
        self.assertEqual(self.send([]), 0)
        for bad in (
            dict(ROW, extra=0),
            dict(ROW, received_ms=False),
            dict(ROW, event_id=""),
            dict(ROW, properties={}),
            dict(ROW, occurred_ms=2**63),
        ):
            with self.assertRaises(ValueError):
                self.send([ROW, bad])
        with self.assertRaises(ValueError):
            self.send([ROW] * 101)
        with patch.object(s3sink, "MAX_BYTES", 15), self.assertRaises(ValueError):
            self.send([ROW])
        self.client.put_rows.assert_not_called()

    def test_unknown_or_partial_write_never_reports_success(self):
        for response in ({}, {"acceptedRows": 1}, {"acceptedRows": 3}):
            self.client.put_rows.return_value = response
            with self.assertRaises(RuntimeError):
                self.send([ROW, dict(ROW, event_id="id-2")])
        self.client.put_rows.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            self.send([ROW])
        self.assertEqual(self.client.put_rows.call_count, 4)

    def test_boto_request_shape(self):
        try:
            import boto3
            from botocore.stub import Stubber
        except ImportError:
            self.skipTest("Optional AWS dependencies are absent")
        client = boto3.session.Session().client(
            "s3tables",
            region_name=REGION,
            aws_access_key_id="unused",
            aws_secret_access_key="unused",
        )
        body = (
            json.dumps(ROW, ensure_ascii=False, separators=(",", ":")) + "\n"
        ).encode()
        params = {"tableARN": ARN, "payloadFormat": "JSON", "payload": body}
        with Stubber(client) as stub:
            stub.add_response("put_rows", {"acceptedRows": 1}, params)
            self.assertEqual(s3sink.put_events([ROW], ARN, REGION, client), 1)
            stub.assert_no_pending_responses()


if __name__ == "__main__":
    unittest.main()
