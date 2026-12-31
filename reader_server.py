"""Authenticated loopback interface to named, operator-defined Iceberg reports."""

import hmac
import json
import re
import secrets
import sys
import threading
import time
from contextlib import ExitStack, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from bridge import DIMENSIONS
from iceberg_reader import open_source
from store import MILLIS, now
from warehouse import recent, reports

# Keep the reports consistent across page changes. Expiry itself never
# runs queries. Only a subsequent request can initiate a new scan.
CACHE_SECONDS = 60
NAMES = frozenset(
    (
        "lake_windows",
        "lake_daily",
        "lake_funnel",
        "lake_cohorts",
        "lake_recent",
        "lake_options",
    )
)


CHOICES = {
    "kind": ("Funnels", "Retention", "Trends", "Stickiness", "Lifecycle", "User paths"),
    "days": ("1", "7", "14", "30", "yesterday"),
    "measure": ("people", "events"),
    "channel": ("", *DIMENSIONS["channel"]),
    "plan": ("", *DIMENSIONS["plan"]),
    "split": ("", "event", "plan", "channel"),
    "group": ("", "plan", "channel"),
    "deadline": ("0", "1", "7", "14"),
}
LABELS = ("event", "first", "last", "startEvent")


def parse_insight(value):
    if not isinstance(value, str) or len(value) > 8192:
        raise ValueError("Invalid input")
    try:
        data = json.loads(bytes.fromhex(value).decode())
    except (ValueError, RecursionError) as exc:
        raise ValueError("Invalid input") from exc
    if (
        not isinstance(data, dict)
        or set(data) != {*CHOICES, *LABELS, "steps"}
        or any(data[k] not in values for k, values in CHOICES.items())
    ):
        raise ValueError("Invalid configuration")
    steps = data["steps"]
    if not isinstance(steps, list) or not 2 <= len(steps) <= 5:
        raise ValueError("Invalid step count")
    for text in [*steps, *(data[k] for k in LABELS)]:
        if not isinstance(text, str) or len(text.encode()) > 200 or "\0" in text:
            raise ValueError("Invalid event")
    if not all(s.strip() for s in steps):
        raise ValueError("Empty step")
    return data


class Reader:
    def __init__(self, steps, salt, source=open_source):
        self.source = source
        self.steps = steps
        self.salt = salt
        self.expires = 0
        self.cache = {}
        self.lock = threading.Lock()
        self.resources = ExitStack()
        self.db = None
        self.until = 0

    def close(self):
        with self.lock:
            self.resources.close()
            self.cache = {}
            self.expires = 0
            self.db = None

    def refresh(self):
        # Keep only one prepared snapshot, including its registration time.
        # Fail closed on an unavailable refresh rather than serving stale rows.
        self.resources.close()
        self.db = None
        self.cache = {}
        self.expires = 0
        with ExitStack() as pending:
            db = pending.enter_context(self.source())
            self.until = now()
            self.cache = reports(db, self.until, self.steps, self.salt)
            self.resources = pending.pop_all()
            self.db = db
        self.expires = time.monotonic() + CACHE_SECONDS

    def custom(self, cfg):
        from insights import insight

        yesterday = cfg["days"] == "yesterday"
        end = self.until // MILLIS * MILLIS - 1 if yesterday else self.until
        length = 1 if yesterday else int(cfg["days"])
        start = (end // MILLIS - length + 1) * MILLIS
        return insight(self.db, cfg, start, end, self.salt)

    def page(self, request):
        custom = isinstance(request, dict) and request.get("report") in (
            "lake_insight",
            "lake_person",
        )
        if not isinstance(request, dict) or set(request) != {
            "report",
            "offset",
            "limit",
        } | ({"input"} if custom else set()):
            raise ValueError("Expected a named report and page bounds")
        name, offset, limit = request["report"], request["offset"], request["limit"]
        if (
            not isinstance(name, str)
            or (not custom and name not in NAMES)
            or type(offset) is not int
            or not 0 <= offset < 2**53
            or type(limit) is not int
            or not 1 <= limit <= 500
        ):
            raise ValueError("Invalid report request")
        cfg = parse_insight(request["input"]) if name == "lake_insight" else None
        if name == "lake_person" and (
            not isinstance(request["input"], str)
            or not re.fullmatch(r"[0-9a-f]{16}", request["input"])
        ):
            raise ValueError("Invalid person ID")
        with self.lock:
            if time.monotonic() >= self.expires:
                self.refresh()
            if name == "lake_person":
                rows = recent(self.db, self.salt, request["input"])
            elif cfg:
                rows = [{"data": self.custom(cfg)}]
            else:
                rows = self.cache[name]
            return {"rows": rows[offset : offset + limit], "total": len(rows)}


@contextmanager
def serve_reader(reader, token, port):
    class Handler(BaseHTTPRequestHandler):
        timeout = 5

        def log_message(self, *_):
            pass

        def do_POST(self):
            if self.path != "/v1/reports":
                return self.send_error(404)
            if not hmac.compare_digest(
                self.headers.get("Authorization", "").encode(),
                b"Bearer " + token.encode(),
            ):
                return self.send_error(401)
            if (
                self.headers.get_content_type() != "application/json"
                or "Transfer-Encoding" in self.headers
            ):
                return self.send_error(415)
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length < 1 or length > 8500:
                    return self.send_error(413)
                request = json.loads(self.rfile.read(length))
            except ValueError:
                return self.send_error(400)
            try:
                page = reader.page(request)
                payload = json.dumps(
                    page, ensure_ascii=False, separators=(",", ":"), allow_nan=False
                ).encode()
            except ValueError:
                return self.send_error(400)
            except Exception as exc:  # noqa: BLE001 - keep raw SQL errors and secrets private
                print(
                    f"Iceberg read failed ({type(exc).__name__}). Check python -m iceberg_reader.",
                    file=sys.stderr,
                )
                return self.send_error(503)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            try:
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError):
                pass  # Caller navigated away.

    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as httpd:
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            yield httpd.server_port
        finally:
            httpd.shutdown()
            thread.join()
            reader.close()


def start_reader(stack, state, steps, salt, port):
    # The token survives an application restart because Lobu stores the
    # connection by slug. It never appears in browser configuration.
    path = state / "reader.key"
    if not path.exists():
        with path.open("x") as f:
            f.write(secrets.token_hex(32))
    token = path.read_text()
    if len(token) != 64 or not all(c in "0123456789abcdef" for c in token):
        raise ValueError("Invalid local reader key")
    reader = Reader(steps, salt)
    actual = stack.enter_context(serve_reader(reader, token, port))
    return {
        "ICEBERG_QUERY_PORT": str(actual),
        "ICEBERG_QUERY_TOKEN": token,
        "LOBU_HTTP_EGRESS_ALLOW_HOSTS": "127.0.0.1",
    }
