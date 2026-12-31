"""Optional Amazon S3 Tables writer for Lobu Event Lake's durable spool."""

import json
from functools import lru_cache

# Keep this aligned with the SQL examples and the capture server's normalized row.
SCHEMA = {
    "event_id": "string",
    "event_name": "string",
    "distinct_id": "string",
    "occurred_ms": "long",
    "received_ms": "long",
    "properties": "string",
}
MAX_ROWS = 100
MAX_BYTES = 48 * 1024 * 1024


@lru_cache(maxsize=4)
def _client(region):
    # Local capture and the offline demo don't require boto3 or AWS credentials.
    import boto3
    from botocore.config import Config

    # Leave retries to the durable spool. Even a timed-out write can have landed.
    config = Config(
        connect_timeout=5, read_timeout=20, retries={"total_max_attempts": 1}
    )
    return boto3.session.Session().client("s3tables", region_name=region, config=config)


def _line(raw):
    row = dict(raw)
    if row.keys() != SCHEMA.keys():
        raise ValueError("Unexpected S3 Tables event schema")
    for key, kind in SCHEMA.items():
        value = row[key]
        if kind == "long":
            if type(value) is not int or not -(2**63) <= value < 2**63:
                raise ValueError(f"Expected a signed 64-bit integer in {key}")
        elif not isinstance(value, str) or not value:
            raise ValueError(f"Expected a non-empty string in {key}")
    # Keep application properties inside one string, including nested JSON.
    return (
        json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        + b"\n"
    )


def put_events(rows, arn, region, client=None):
    """Submit one batch. Only mark it delivered after this returns the full count."""
    if not rows:
        return 0
    if not arn or not region:
        raise ValueError("Set EVENTLAKE_TABLE_ARN and AWS_REGION")
    if len(rows) > MAX_ROWS:
        raise ValueError(f"Use at most {MAX_ROWS} rows per spool batch")
    body = bytearray()
    for row in rows:
        line = _line(row)
        if len(body) + len(line) > MAX_BYTES:
            raise ValueError("Encoded event batch exceeds 48 MiB")
        body.extend(line)
    if client is None:
        client = _client(region)
    result = client.put_rows(tableARN=arn, payloadFormat="JSON", payload=bytes(body))
    count = result.get("acceptedRows")
    if type(count) is not int or count != len(rows):
        raise RuntimeError("PutRows did not confirm the complete batch")
    return count
