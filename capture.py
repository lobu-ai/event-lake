"""Decode SDK payloads. No analytics, identity or network I/O here."""

import base64
import binascii
import hmac
import json
import uuid
import zlib
from datetime import datetime
from urllib.parse import parse_qs

import v1
from store import now

MAX_BODY = 8 * 1024 * 1024
V1 = {"/i/v1/analytics/events", "/i/v1/ai/events"}
PATHS = V1 | {"/i/v0/e", "/capture", "/e", "/batch"}


class Reject(Exception):
    def __init__(self, code, tag):
        self.code, self.tag = code, tag


def inflate(raw, encoding):
    codec = zlib.decompressobj(31 if encoding == "gzip" else 15)
    try:
        body = codec.decompress(raw, MAX_BODY + 1)
    except zlib.error as exc:
        raise Reject(400, "request_decoding_error") from exc
    if len(body) > MAX_BODY:
        raise Reject(413, "body_too_large")
    if not codec.eof or codec.unused_data:
        raise Reject(400, "request_decoding_error")
    return body


def invalid_number(_):
    raise ValueError("Invalid number")


def unpack(raw, headers, compression, modern):
    enc = headers.get("content-encoding", "").lower().strip()
    if (
        not modern
        and not enc
        and (raw.startswith(b"\x1f\x8b") or compression == "gzip-js")
    ):
        enc = "gzip"
    if enc in ("gzip", "deflate"):
        raw = inflate(raw, enc)
    elif enc:
        raise Reject(415, "unsupported_encoding")
    form = (
        headers.get("content-type", "").split(";")[0]
        == "application/x-www-form-urlencoded"
    )
    if not modern and (form or raw.startswith(b"data=")):
        fields = parse_qs(raw.decode(), max_num_fields=20, errors="strict")
        raw = fields["data"][0].encode()
        compression = fields.get("compression", [compression])[0]
        if not compression and not raw.lstrip().startswith((b"{", b"[")):
            compression = "base64"
    if not modern and compression == "base64":
        raw = base64.b64decode(raw, validate=True)
    elif not modern and compression not in ("", "gzip-js", "gzip"):
        raise Reject(415, "unsupported_encoding")
    return json.loads(raw.decode("utf-8"), parse_constant=invalid_number)


def timestamp(value):
    if isinstance(value, str):
        instant = datetime.fromisoformat(value)
        if instant.tzinfo is None:
            raise ValueError("Use a timezone")
        return int(instant.timestamp() * 1000)
    if type(value) in (int, float):
        millis = int(value if abs(value) >= 1e11 else value * 1000)
        datetime.fromtimestamp(millis / 1000)
        return millis
    raise ValueError("Invalid timestamp")


def normalize(item, received):
    props = item.get("properties", {})
    if not isinstance(props, dict):
        raise Reject(400, "invalid_properties")
    props = dict(props)
    for key in ("token", "api_key", "$token"):
        props.pop(key, None)
    for key in ("$set", "$set_once", "$anon_distinct_id"):
        if key in item:
            props[key] = item[key]
    person = item.get("distinct_id", props.get("distinct_id"))
    if type(person) is int:
        person = str(person)
    name = item.get("event")
    if isinstance(name, str) and "\x00" in name:
        raise Reject(400, "invalid_event_or_distinct_id")
    if not all(
        isinstance(v, str) and v.strip() and len(v.encode()) <= 200
        for v in (name, person)
    ):
        raise Reject(400, "invalid_event_or_distinct_id")
    identity = item.get("uuid") or props.get("$insert_id") or str(uuid.uuid4())
    if (
        not isinstance(identity, str)
        or not identity.strip()
        or len(identity.encode()) > 240
    ):
        raise Reject(400, "invalid_event_id")
    when = timestamp(item["timestamp"]) if "timestamp" in item else received
    if "offset" in item and "timestamp" not in item:
        when -= abs(int(item["offset"]))
    if not -62135596800000 <= when <= 253402300799999:
        raise Reject(400, "invalid_time")
    encoded = json.dumps(
        props, ensure_ascii=False, allow_nan=False, separators=(",", ":")
    )
    if len(encoded.encode()) > v1.MAX_EVENT_BYTES:
        raise Reject(413, "event_too_big")
    return {
        "event_id": identity,
        "event_name": name,
        "distinct_id": person,
        "occurred_ms": when,
        "received_ms": received,
        "properties": encoded,
    }


def check(token, expected):
    if not isinstance(token, str) or not hmac.compare_digest(
        token.encode(), expected.encode()
    ):
        raise Reject(401, "invalid_api_token")


def ingest(path, raw, headers, compression, key, store):
    modern = path in V1
    received = now()
    if modern:
        check(headers.get("authorization"), "Bearer " + key)
        if (
            headers.get("content-type", "").split(";")[0].strip().lower()
            != "application/json"
        ):
            raise Reject(415, "unsupported_content_type")
    try:
        body = unpack(raw, headers, compression, modern)
        if modern:
            return v1.handle(
                body,
                headers,
                path == "/i/v1/ai/events",
                lambda items: store.add([normalize(r, received) for r in items]),
            )
        request_key = body.get("api_key") if isinstance(body, dict) else None
        if request_key is not None:
            check(request_key, key)
        items = body.get("batch", [body]) if isinstance(body, dict) else body
        if not isinstance(items, list) or not items:
            raise Reject(400, "empty_batch")
        if len(items) > v1.MAX_BATCH:
            raise Reject(413, "batch_too_large")
        rows = []
        for event in items:
            if not isinstance(event, dict) or not isinstance(
                event.get("properties", {}), dict
            ):
                raise Reject(400, "invalid_event")
            props = event.get("properties", {})
            check(event.get("api_key", props.get("token", request_key)), key)
            if "token" in props:
                check(props["token"], key)
            rows.append(normalize(event, received))
        added = store.add(rows)
        return 200, {"status": 1, "inserted": added, "duplicates": len(rows) - added}
    except (
        KeyError,
        IndexError,
        ValueError,
        TypeError,
        OverflowError,
        RecursionError,
        OSError,
        binascii.Error,
    ) as exc:
        raise Reject(400, "request_parsing_error") from exc
