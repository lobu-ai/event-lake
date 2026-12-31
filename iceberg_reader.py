"""DuckDB reads of one Event Lake archive. Use only trusted application SQL.

Install with python -m pip install -r requirements-iceberg.txt. This includes
the matching signed extensions (avro, iceberg, httpfs and aws). Run-time
extension downloads and persistent secrets are disabled. For an offline host,
stage wheels with pip download -r requirements-iceberg.txt -d wheels on a
matching machine, then pip install --no-index --find-links wheels -r requirements-iceberg.txt.

Set EVENTLAKE_BUCKET_ARN to a commercial AWS S3 Tables *bucket* ARN.
EVENTLAKE_NAMESPACE and EVENTLAKE_TABLE_NAME default to analytics.events.
Set EVENTLAKE_READER_PROFILE to a read-only profile defined in ~/.aws/config.
For example, include a [profile lake-reader] section with region = us-east-2.
The default credential chain is supported in a standalone reader process.

Alternatively, set only EVENTLAKE_ICEBERG_METADATA to an absolute path to a
trusted snapshot under <table>/metadata/. This mode needs no AWS credentials.
Run python -m iceberg_reader to inspect a count and the newest receipt time.
"""

import json
import os
import re
from contextlib import closing, contextmanager
from importlib.resources import files
from pathlib import Path

from s3sink import SCHEMA

BUCKET = re.compile(
    r"arn:aws:s3tables:([a-z]{2}-[a-z]+(?:-[a-z]+)?-[0-9]+):[0-9]{12}:"
    r"bucket/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]"
)
IDENTIFIER = re.compile(r"[a-z0-9_]{1,255}")
PROFILE = re.compile(r"[A-Za-z0-9_.@+=,-]{1,128}")


def _aws_sql(arn):
    # ATTACH and SQL identifiers do not accept bound parameters. Only validated
    # deployment configuration can contribute to these statements.
    match = BUCKET.fullmatch(arn)
    if not match or match[1].startswith(("cn-", "us-gov-", "us-iso")):
        raise ValueError("Expected a commercial AWS S3 Tables bucket ARN")
    namespace = os.environ.get("EVENTLAKE_NAMESPACE", "analytics")
    table = os.environ.get("EVENTLAKE_TABLE_NAME", "events")
    if not IDENTIFIER.fullmatch(namespace) or not IDENTIFIER.fullmatch(table):
        raise ValueError("Expected lowercase Iceberg namespace and table identifiers")
    profile = os.environ.get("EVENTLAKE_READER_PROFILE")
    writer = (
        os.environ.get("AWS_DEFAULT_PROFILE")
        or os.environ.get("AWS_PROFILE")
        or "default"
    )
    if os.environ.get("EVENTLAKE_TABLE_ARN") and (not profile or profile == writer):
        raise ValueError(
            "Set EVENTLAKE_READER_PROFILE separately from writer credentials"
        )
    if profile is not None and not PROFILE.fullmatch(profile):
        raise ValueError("Invalid EVENTLAKE_READER_PROFILE")
    chain = f", CHAIN 'config', PROFILE '{profile}'" if profile else ""
    return (
        (
            "CREATE TEMPORARY SECRET lake_reader (TYPE s3, PROVIDER credential_chain, "
            f"REGION '{match[1]}'{chain})"
        ),
        f"ATTACH '{arn}' AS archive (TYPE iceberg, ENDPOINT_TYPE s3_tables, READ_ONLY)",
        f'archive."{namespace}"."{table}"',
    )


def _local_path(path):
    path = Path(path)
    if not path.is_absolute():
        raise ValueError("Use an absolute path to a local Iceberg metadata file")
    path = path.resolve(strict=True)
    if not (
        path.is_file()
        and path.name.endswith(".metadata.json")
        and path.parent.name == "metadata"
        and len(path.parts) >= 4
    ):
        raise ValueError("Expected <table>/metadata/*.metadata.json")
    return path


@contextmanager
def open_source():
    """Open a fresh in-memory connection with a six-column lake_source view.

    The AWS catalog is attached read-only. The returned connection is privileged.
    Never expose it as a SQL endpoint or use it to evaluate caller-provided SQL.
    """
    local = os.environ.get("EVENTLAKE_ICEBERG_METADATA")
    arn = os.environ.get("EVENTLAKE_BUCKET_ARN")
    if bool(local) == bool(arn):
        raise ValueError(
            "Set exactly one of EVENTLAKE_ICEBERG_METADATA or EVENTLAKE_BUCKET_ARN"
        )
    if local:
        path = _local_path(local)
        extensions = ("avro", "iceberg")
        relation = "iceberg_scan(getvariable('metadata_path'))"
    else:
        secret, attach, relation = _aws_sql(arn)
        extensions = ("httpfs", "aws", "avro", "iceberg")

    import duckdb

    options = {
        "autoinstall_known_extensions": False,
        "autoload_known_extensions": False,
        "allow_community_extensions": False,
        "allow_persistent_secrets": False,
        "threads": 2,
    }
    with closing(duckdb.connect(":memory:", config=options)) as db:
        for name in extensions:
            # Load signed, pinned wheels without reaching an extension server.
            extension = (
                files("duckdb_extension_" + name)
                / "extensions"
                / ("v" + duckdb.__version__)
                / (name + ".duckdb_extension")
            )
            db.load_extension(str(extension))
        if local:
            db.execute(
                "SET allowed_directories = ?", [[str(path.parent.parent) + os.sep]]
            )
            db.execute("SET enable_external_access = false")
            db.execute("SET VARIABLE metadata_path = ?", [str(path)])
        else:
            db.execute(secret)
            db.execute(attach)
        db.execute(
            f"CREATE TEMP VIEW lake_source AS SELECT {', '.join(SCHEMA)} FROM {relation}"
        )
        yield db


if __name__ == "__main__":
    with open_source() as connection:
        count, latest = connection.execute(
            "SELECT count(*), max(received_ms) FROM lake_source"
        ).fetchone()
        print(json.dumps({"rows": count, "latest_received_ms": latest}))
