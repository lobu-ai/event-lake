"""Create isolated synthetic Iceberg snapshots without AWS access."""

import os
from pathlib import Path

from s3sink import SCHEMA


def write_fixture(folder, rows):
    """Return the path of a new local Iceberg v2 snapshot with the archive schema."""
    import pyarrow as pa
    from pyiceberg.catalog.memory import InMemoryCatalog

    root = Path(folder).resolve()
    schema = pa.schema(
        [
            (name, pa.int64() if kind == "long" else pa.string())
            for name, kind in SCHEMA.items()
        ]
    )
    catalog = InMemoryCatalog("local", warehouse=str(root))
    try:
        catalog.create_namespace("analytics")
        table = catalog.create_table(
            "analytics.events", schema, properties={"format-version": "2"}
        )
        if rows:
            table.append(pa.Table.from_pylist([dict(r) for r in rows], schema=schema))
        return Path(table.metadata_location)
    finally:
        catalog.close()


def snapshot(store, folder):
    with store.db() as db:
        rows = [dict(row) for row in db.execute("SELECT * FROM events ORDER BY rowid")]
    # Exercise redelivery, including identity links, on every demo scan.
    path = write_fixture(folder, rows + rows[:20])
    os.environ.pop("EVENTLAKE_BUCKET_ARN", None)
    os.environ.pop("EVENTLAKE_TABLE_ARN", None)
    os.environ["EVENTLAKE_ICEBERG_METADATA"] = str(path)
