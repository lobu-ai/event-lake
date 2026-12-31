"""Exercise DuckDB against a real Iceberg snapshot. Never contacts AWS."""

import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import iceberg_reader
from demo_iceberg import write_fixture

BUCKET = "arn:aws:s3tables:us-east-2:111122223333:bucket/lake-test"
ROW = {
    "event_id": "id-1",
    "event_name": "signup",
    "distinct_id": "visitor-1",
    "occurred_ms": 1790000000000,
    "received_ms": 1790000001234,
    "properties": '{"channel":"search","nested":{"title":"İstanbul"}}',
}


class ConfigurationTests(unittest.TestCase):
    def test_reject_ambiguous_or_invalid_sources(self):
        for env in (
            {},
            {"EVENTLAKE_BUCKET_ARN": BUCKET, "EVENTLAKE_ICEBERG_METADATA": "/tmp/file"},
            {"EVENTLAKE_ICEBERG_METADATA": "relative/path"},
            {"EVENTLAKE_BUCKET_ARN": BUCKET + "/table/123"},
            {"EVENTLAKE_BUCKET_ARN": "https://example.invalid/iceberg"},
            {"EVENTLAKE_BUCKET_ARN": BUCKET, "EVENTLAKE_TABLE_NAME": 'a"; SELECT 1'},
            {"EVENTLAKE_BUCKET_ARN": BUCKET, "EVENTLAKE_NAMESPACE": "other.namespace"},
            {"EVENTLAKE_BUCKET_ARN": BUCKET, "EVENTLAKE_READER_PROFILE": "x'y"},
            {"EVENTLAKE_BUCKET_ARN": BUCKET, "EVENTLAKE_TABLE_ARN": "writer"},
            {
                "EVENTLAKE_BUCKET_ARN": BUCKET,
                "EVENTLAKE_TABLE_ARN": "writer",
                "AWS_PROFILE": "writer",
                "EVENTLAKE_READER_PROFILE": "writer",
            },
        ):
            with (
                self.subTest(env=env),
                patch.dict(os.environ, env, clear=True),
                self.assertRaises(ValueError),
                iceberg_reader.open_source(),
            ):
                self.fail("Unexpected connection")

    def test_native_aws_catalog(self):
        with patch.dict(os.environ, {}, clear=True):
            secret, attach, relation = iceberg_reader._aws_sql(BUCKET)
        self.assertIn("PROVIDER credential_chain", secret)
        self.assertIn("REGION 'us-east-2'", secret)
        self.assertIn("ENDPOINT_TYPE s3_tables", attach)
        self.assertIn("READ_ONLY", attach)
        self.assertEqual(relation, 'archive."analytics"."events"')


@unittest.skipUnless(
    find_spec("duckdb_extension_iceberg")
    and find_spec("pyiceberg")
    and find_spec("pyarrow")
    and find_spec("sqlalchemy"),
    "Install requirements-iceberg.txt and pyiceberg[pyarrow,sql-sqlite] to exercise Iceberg",
)
class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.meta = write_fixture(self.root, [ROW])

    def test_scan_real_snapshot_and_close(self):
        import duckdb

        env = {"EVENTLAKE_ICEBERG_METADATA": str(self.meta)}
        with (
            patch.dict(os.environ, env, clear=True),
            iceberg_reader.open_source() as db,
        ):
            plan = db.execute("EXPLAIN SELECT * FROM lake_source").fetchone()[1]
            self.assertIn("ICEBERG_SCAN", plan)
            db.execute("CREATE TEMP TABLE results AS SELECT * FROM lake_source")
            db.execute("CREATE TEMP VIEW report AS SELECT * FROM results")
            self.assertEqual(
                db.execute("SELECT * FROM report").fetchall(), [tuple(ROW.values())]
            )
            with self.assertRaises(duckdb.Error):
                db.execute("DELETE FROM lake_source")
            outside = self.root / "outside.txt"
            outside.write_text("outside table")
            with self.assertRaises(duckdb.PermissionException):
                db.execute("SELECT * FROM read_text(?)", [str(outside)])
        with self.assertRaises(duckdb.ConnectionException):
            db.execute("SELECT 1")

    def test_signed_catalog_reads_with_local_rest_server(self):
        """Use DuckDB's SigV4 client against a loopback catalog with fake credentials."""
        metadata = {
            "metadata-location": str(self.meta),
            "metadata": json.loads(self.meta.read_text()),
        }
        requests = []
        table_path = "/iceberg/v1/fixture/namespaces/analytics/tables/events"

        class Catalog(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                url = urlsplit(self.path)
                requests.append((url, self.headers.get("Authorization", "")))
                if url.path == "/iceberg/v1/config":
                    obj = {"defaults": {}, "overrides": {"prefix": "fixture"}}
                elif url.path == table_path:
                    obj = metadata
                else:
                    return self.send_error(404)
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(obj).encode())

        server = self.enterContext(HTTPServer(("127.0.0.1", 0), Catalog))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        profile = self.root / "credentials"
        profile.write_text(
            "[fixture]\naws_access_key_id = fake-key\naws_secret_access_key = fake-secret\n"
        )
        (self.root / "config").write_text("[profile fixture]\nregion = us-east-2\n")
        env = {
            "HOME": str(self.root),
            "AWS_EC2_METADATA_DISABLED": "true",
            "AWS_SHARED_CREDENTIALS_FILE": str(profile),
            "AWS_CONFIG_FILE": str(self.root / "config"),
            # The signed requests must use the named reader even when the
            # process also has ambient writer credentials.
            "AWS_PROFILE": "writer",
            "AWS_ACCESS_KEY_ID": "unused-writer-key",
            "AWS_SECRET_ACCESS_KEY": "unused-writer-secret",
            "EVENTLAKE_TABLE_ARN": BUCKET + "/table/test",
            "EVENTLAKE_READER_PROFILE": "fixture",
            "EVENTLAKE_BUCKET_ARN": BUCKET,
        }
        with patch.dict(os.environ, env, clear=True):
            secret, attach, relation = iceberg_reader._aws_sql(BUCKET)
            # Only this test swaps the AWS shorthand for explicit signing options.
            # Production deliberately has no setting for arbitrary REST endpoints.
            self.assertIn("ENDPOINT_TYPE s3_tables", attach)
            attach = attach.replace(
                "ENDPOINT_TYPE s3_tables",
                f"ENDPOINT 'http://127.0.0.1:{server.server_port}/iceberg', "
                "AUTHORIZATION_TYPE 'sigv4', SIGV4_REGION 'us-east-2', SIGV4_SERVICE 's3tables'",
            )
            with (
                patch.object(
                    iceberg_reader, "_aws_sql", return_value=(secret, attach, relation)
                ),
                iceberg_reader.open_source() as db,
            ):
                self.assertEqual(
                    db.execute("SELECT * FROM lake_source").fetchall(),
                    [tuple(ROW.values())],
                )
        self.assertEqual(parse_qs(requests[0][0].query)["warehouse"], [BUCKET])
        self.assertIn(table_path, [url.path for url, _ in requests])
        for _, authorization in requests:
            self.assertIn("Credential=fake-key/", authorization)
            self.assertIn("/us-east-2/s3tables/aws4_request", authorization)
