"""Capture v1 subset. See https://posthog.com/docs/api/capture-v1.

The HTTP layer authenticates the token, checks content type and decodes JSON.
Preserve event time without clock correction. Options are metadata only.
"""

import json
import re
from datetime import datetime
from uuid import UUID

MAX_EVENT_BYTES = 256 * 1024
MAX_BATCH = 1000
REQUIRED_HEADERS = (
    "user-agent",
    "posthog-sdk-info",
    "posthog-request-id",
    "posthog-attempt",
    "posthog-request-timestamp",
)
TIME = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
    r"(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-5][0-9])"
)


def _valid_time(value):
    if not isinstance(value, str) or not TIME.fullmatch(value):
        return False
    try:
        datetime.fromisoformat(value).timestamp()
        return True
    except (ValueError, OverflowError, OSError):
        return False


def _error(tag, message, status=400):
    # Do not include client data or the token in any error.
    return status, {"error": tag, "error_description": message}


def _metadata(props, event, sdk):
    library, _, version = sdk.rpartition("/")
    if library and version and len(sdk) <= 200:
        if not isinstance(props.get("$lib"), str) or not props["$lib"]:
            props.update({"$lib": library, "$lib_version": version})
        elif props["$lib"] == library and (
            not isinstance(props.get("$lib_version"), str) or not props["$lib_version"]
        ):
            props["$lib_version"] = version
    for field in ("session_id", "window_id"):
        if field in event:
            props["$" + field] = event[field]

    options = event.get("options")
    if options is None:
        return True
    if not isinstance(options, dict):
        return False
    for key in ("process_person_profile", "cookieless_mode", "disable_skew_correction"):
        value = options.get(key)
        if value is None:
            continue
        boolean = str(value).lower()
        if boolean not in ("true", "false", "1", "0"):
            return False
        props["$" + key] = boolean in ("true", "1")
    tour = options.get("product_tour_id")
    if tour is not None:
        if type(tour) not in (str, int):
            return False
        props["$product_tour_id"] = str(tour)
    return True


def _problem(row, raw, sdk, ai):
    name = row["event"]
    person = row["distinct_id"]
    if not name.strip() or "\x00" in name:
        return "missing_event_name"
    if len(name.encode()) > 200:
        return "event_name_too_long"
    if ai and not name.startswith("$ai_"):
        return "misrouted_event"
    if not person.strip():
        return "missing_distinct_id"
    if len(person.encode()) > 200:
        return "distinct_id_too_large"
    if not _valid_time(row["timestamp"]):
        return "invalid_event_timestamp"
    props = raw.get("properties", {})
    if not isinstance(props, dict):
        return "malformed_event_properties"
    row["properties"] = props.copy()
    if not _metadata(row["properties"], raw, sdk):
        return "invalid_options"
    for obj in (raw, row):
        packed = json.dumps(
            obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        )
        if len(packed.encode()) > MAX_EVENT_BYTES:
            return "ai_event_too_big" if name.startswith("$ai_") else "event_too_big"
    return None


def handle(payload, headers, ai, store):
    """Validate the entire request before one transactional call to store(rows)."""
    if any(not headers.get(key) for key in REQUIRED_HEADERS):
        return _error(
            "missing_required_headers", "Missing required capture v1 headers."
        )
    try:
        UUID(headers["posthog-request-id"])
        if (
            not re.fullmatch(r"0*[1-9][0-9]*", headers["posthog-attempt"])
            or not _valid_time(headers["posthog-request-timestamp"])
            or any(not re.fullmatch(r"[ -~]+", headers[h]) for h in REQUIRED_HEADERS)
        ):
            raise ValueError
    except ValueError:
        return _error("invalid_header_value", "Invalid capture v1 headers.")

    if (
        not isinstance(payload, dict)
        or not isinstance(payload.get("batch"), list)
        or not isinstance(payload.get("created_at"), str)
    ):
        return _error(
            "request_parsing_error", "Expected a batch array and created_at string."
        )
    if not _valid_time(payload["created_at"]):
        return _error("invalid_batch", "Invalid created_at timestamp.")
    if not payload["batch"]:
        return _error("empty_batch", "Expected a non-empty batch.")
    if len(payload["batch"]) > MAX_BATCH:
        return _error("batch_too_large", "Send at most 1000 events at a time.", 413)

    results, rows = {}, []
    for i, item in enumerate(payload["batch"]):
        if not isinstance(item, dict):
            return _error("request_parsing_error", f"batch[{i}] must be an object.")
        for key in (
            "event",
            "distinct_id",
            "uuid",
            "timestamp",
            "session_id",
            "window_id",
        ):
            if key in ("session_id", "window_id") and key not in item:
                continue
            if not isinstance(item.get(key), str):
                return _error(
                    "request_parsing_error", f"batch[{i}].{key} must be a string."
                )
        if not item["uuid"]:
            return _error("missing_event_uuid", f"batch[{i}].uuid is empty.")
        try:
            uid = str(UUID(item["uuid"]))
        except ValueError:
            return _error("invalid_event_uuid", f"batch[{i}].uuid is invalid.")
        if uid in results:
            result = results[uid]
            result["duplicates_dropped"] = result.get("duplicates_dropped", 0) + 1
            continue
        row = {
            "uuid": uid,
            "event": item["event"],
            "distinct_id": item["distinct_id"],
            "timestamp": item["timestamp"],
        }
        try:
            detail = _problem(row, item, headers["posthog-sdk-info"], ai)
        except (ValueError, RecursionError):
            return _error("request_parsing_error", f"Invalid JSON value in batch[{i}].")
        if detail:
            results[uid] = {"result": "drop", "details": detail}
        else:
            rows.append(row)
            results[uid] = {"result": "ok"}
    if rows:
        store(rows)
    return 200, {"results": results}
