"""Start a dedicated, loopback-only Event Lake workspace and its collector."""

import argparse
import base64
import json
import os
import re
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote

import uvicorn

from bridge import Gateway, Projector
from demo import seed
from server import DEMO_TOKEN, make_app
from store import Store


@contextmanager
def child(command, env):
    proc = subprocess.Popen(command, stdout=subprocess.PIPE, text=True, env=env)
    try:
        yield proc
    finally:
        if proc.poll() is None:
            proc.terminate()
        try:
            proc.wait(timeout=40)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        proc.stdout.close()


def keys(state):
    path = state / "keys.json"
    if not path.exists():
        with path.open("x") as f:
            json.dump(
                {
                    "ENCRYPTION_KEY": base64.b64encode(
                        secrets.token_bytes(32)
                    ).decode(),
                    "LAKE_WEBHOOK_TOKEN": secrets.token_hex(32),
                    "salt": secrets.token_hex(32),
                },
                f,
            )
    return json.loads(path.read_text())


def gateway_env(state):
    # Never inherit a configured cloud context, external database URL, model
    # credentials or AWS keys. The Lobu CLI writes only into this local home.
    keep = (
        "PATH",
        "LANG",
        "TMPDIR",
        "PLAYWRIGHT_BROWSERS_PATH",
        "XDG_CACHE_HOME",
        "LOBU_RUNTIME_CACHE_DIR",
        "npm_config_cache",
        "NODE_EXTRA_CA_CERTS",
    )
    env = {k: os.environ[k] for k in keep if k in os.environ}
    env.setdefault("LOBU_RUNTIME_CACHE_DIR", str(Path.home() / ".cache/lobu/runtime"))
    env.setdefault("npm_config_cache", str(Path.home() / ".npm"))
    home = state / "home"
    home.mkdir(exist_ok=True)
    env.update(
        HOME=str(home),
        DATABASE_URL=str(state),
        HOST="127.0.0.1",
        NO_PROXY="localhost,127.0.0.1",
        LOBU_TELEMETRY="0",
        DO_NOT_TRACK="1",
        NO_COLOR="1",
        CI="1",
    )
    return env


def start_workspace(stack, state, port, reader_env=None):
    creds = keys(state)
    env = gateway_env(state)
    if reader_env:
        env.update(reader_env)
    validator = stack.enter_context(
        child(["node", "validator/start.mjs"], os.environ.copy())
    )
    url = validator.stdout.readline().strip()
    if not re.fullmatch(r"http://127\.0\.0\.1:\d+", url):
        raise RuntimeError(
            "Local view validator failed to start. Run npm ci and npm run setup."
        )
    env.update(
        ENCRYPTION_KEY=creds["ENCRYPTION_KEY"],
        LAKE_WEBHOOK_TOKEN=creds["LAKE_WEBHOOK_TOKEN"],
        VIEW_VALIDATOR_URL=url,
        GATEWAY_PORT=str(port),
    )
    print(
        "Starting embedded Lobu. The first run downloads the local runtime.", flush=True
    )
    proc = stack.enter_context(
        child(["node_modules/.bin/lobu", "run", "--port", str(port)], env)
    )
    ready = threading.Event()
    failed = threading.Event()

    def monitor():
        # The CLI's Web UI URL carries a local sign-in credential. Do not
        # record the terminal output or expose this link in test results.
        for line in proc.stdout:
            if "auto-apply skipped" in line or "Apply halted" in line:
                failed.set()
                print(
                    "Lobu could not apply the project. Check the validator and config.",
                    file=sys.stderr,
                )
            if "Apply complete." in line or re.search(
                r"watching [0-9]+ view file", line
            ):
                ready.set()
            if line.lstrip().startswith(("error:", "Error:", "✖")):
                print(line.strip(), file=sys.stderr)
        failed.set()

    threading.Thread(target=monitor, daemon=True).start()
    deadline = time.monotonic() + 600
    while not ready.wait(0.25):
        if time.monotonic() > deadline:
            raise RuntimeError("Timeout waiting for the local Lobu project to apply")
        if failed.is_set() or validator.poll() is not None:
            raise RuntimeError("Lobu startup failed")
    if failed.is_set():
        raise RuntimeError("Lobu apply failed")
    api = Gateway(port, creds["LAKE_WEBHOOK_TOKEN"])
    api.login()
    # Keep human-authored insights separate from automated snapshot updates.
    if not api.call(
        "query_sql",
        title="Check workspace dashboard",
        sql="""
        SELECT id FROM entities WHERE entity_type='lake-board' AND slug='product-insights' LIMIT 1
    """,
    )["rows"]:
        api.call(
            "manage_entity",
            action="create",
            entity_type="lake-board",
            name="Product insights",
            slug="product-insights",
            metadata={"saved": []},
        )
    return api, bytes.fromhex(creds["salt"]), proc, validator


def check_model(api, expected):
    """Cross-check webhook projections against the independently computed report."""
    reports = api.call(
        "query_sql",
        title="Read materialized activity",
        sql="""
        SELECT metadata FROM entities WHERE entity_type='lake-window' AND slug='lake-month'
    """,
    )["rows"]
    summary = reports[0]["metadata"]
    for kind, key in (
        ("event", "events"),
        ("user", "people"),
        ("account", "accounts"),
        ("session", "sessions"),
    ):
        model = api.call(
            "manage_entity_schema",
            action="get",
            schema_type="entity_type",
            slug="product-" + kind,
        )
        sql = model["entity_type"]["backing_sql"]
        rows = api.call(
            "query_sql",
            title="Verify " + kind,
            sql="SELECT count(*) AS n FROM (" + sql + ") p",
        )["rows"]
        value = int(rows[0]["n"])
        if value != summary[key] or (kind == "event" and value != expected):
            raise RuntimeError(f"Mismatch for {key} between webhook and collector")
        print(f"PASS {value} {key} in both Lobu and collector")


def verify_archive(api, db, steps):
    from datetime import datetime

    from analytics import windows

    response = api.call(
        "query_sql",
        title="Compare committed Iceberg snapshot",
        connection="lake-iceberg",
        sql="SELECT * FROM lake_windows",
    )
    rows = response["rows"]
    if len(rows) != 4 or response.get("has_more"):
        raise RuntimeError("Incomplete Iceberg summary")
    until = round(
        datetime.fromisoformat(rows[0]["metadata"]["as_of"]).timestamp() * 1000
    )
    expected = windows(db, until, steps)
    for row in rows:
        key = row["slug"].removeprefix("lake-")
        summary = expected.pop(key)
        if any(row["metadata"].get(k) != v for k, v in summary.items()):
            raise RuntimeError(f"Dashboard mismatch in {key}")
    if expected:
        raise RuntimeError("Missing Iceberg period")
    print(
        "PASS connector query via Lobu, four DuckDB windows match SQLite after deduplication"
    )


def check_review(api, iceberg=False):
    automations = api.call("manage_automations", action="list")["automations"]
    job = next(a for a in automations if a["slug"] == "daily-activation")
    # A brand-new workspace needs a settled arrival window. Only retry the
    # server's explicit "nothing new" refusal, never an ambiguous trigger.
    deadline = time.monotonic() + 100
    waiting = False
    while True:
        try:
            api.call(
                "manage_automations",
                action="trigger",
                automation_id=str(job["automation_id"]),
            )
            break
        except HTTPError as exc:
            if (
                exc.code != 409
                or b"nothing new to run yet" not in exc.read(1500)
                or time.monotonic() >= deadline
            ):
                raise
            if not waiting:
                print("Waiting for Lobu’s first 60-second arrival window…", flush=True)
                waiting = True
            time.sleep(5)
    for _ in range(30):
        rows = api.call(
            "query_sql",
            title="Verify daily activation",
            sql="""
            SELECT metadata FROM entities WHERE entity_type='lake-review' LIMIT 1
        """,
        )["rows"]
        if rows and rows[0]["metadata"].get("finding"):
            if bool(rows[0]["metadata"].get("iceberg")) != iceberg:
                raise RuntimeError("Daily review used the wrong source")
            print(
                "PASS native daily review",
                "via Iceberg" if iceberg else "on local data",
            )
            return
        time.sleep(1)
    raise RuntimeError("Daily review did not arrive")


def serve(args, state):
    port = int(os.getenv("LAKE_PORT", "8787"))
    capture = int(os.getenv("PORT", "8790"))
    if port == capture:
        raise ValueError("Choose different ports for LAKE_PORT and PORT")
    for number in (port, capture):
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(("127.0.0.1", number))
    if args.demo:
        db = Store(state / "demo.sqlite3")
        seed(db)
        token, origins = DEMO_TOKEN, []
    else:
        db = Store(
            state / "events.sqlite3",
            os.getenv("EVENTLAKE_TABLE_ARN", ""),
            os.getenv("AWS_REGION", ""),
        )
        token = os.getenv("EVENTLAKE_TOKEN", DEMO_TOKEN)
        origins = [
            o.strip()
            for o in os.getenv("EVENTLAKE_ORIGINS", "").split(",")
            if o.strip()
        ]
    steps = tuple(
        s.strip() for s in os.getenv("LAKE_STEPS", "signup,connect,run").split(",")
    )
    if len(steps) != 3 or not all(s and len(s.encode()) <= 200 for s in steps):
        raise ValueError("LAKE_STEPS needs three comma-separated event names")
    server = uvicorn.Server(
        uvicorn.Config(
            make_app(db, token, origins, args.demo),
            host="127.0.0.1",
            port=capture,
            access_log=False,
            proxy_headers=False,
            limit_concurrency=64,
        )
    )
    with ExitStack() as stack:
        reader_env = None
        if args.iceberg:
            from demo_iceberg import snapshot

            snapshot(db, state / "seed")
        if args.iceberg or (
            not args.demo
            and (
                os.getenv("EVENTLAKE_BUCKET_ARN")
                or os.getenv("EVENTLAKE_ICEBERG_METADATA")
            )
        ):
            from reader_server import start_reader

            reader_port = int(os.getenv("LAKE_READER_PORT", "8791"))
            if not 1024 <= reader_port <= 65535 or reader_port in (port, capture):
                raise ValueError("Choose a separate reader port from 1024 to 65535")
            reader_env = start_reader(
                stack, state, steps, bytes.fromhex(keys(state)["salt"]), reader_port
            )
        api, salt, proc, validator = start_workspace(stack, state, port, reader_env)
        projection = Projector(db, api, salt, steps, args.demo, bool(reader_env))
        cursor = projection.sync()
        print(f"Event Lake synced through local row {cursor}.", flush=True)
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        try:
            while not server.started:
                if not thread.is_alive():
                    raise RuntimeError("Collector startup failed")
                time.sleep(0.05)
            url = f"http://localhost:{port}/{api.org}/activation"
            collector = f"http://127.0.0.1:{capture}"
            print("Lobu workspace   " + url, flush=True)
            print("SDK capture      " + collector, flush=True)
            if args.check:
                env = {
                    **os.environ,
                    "EVENTLAKE_URL": collector,
                    "EVENTLAKE_SDK_TEST": "workspace",
                }
                subprocess.run(["node", "sdk/smoke.mjs"], env=env, check=True)
                after = projection.sync()
                if after != cursor + 4:
                    raise RuntimeError("Expected exactly four fresh SDK events")
                check_model(api, after)
                if args.iceberg:
                    snapshot(db, state / "after-sdk")
                    verify_archive(api, db, steps)
                # Check the UI first, then trigger the scheduled code locally.
                subprocess.run(
                    [
                        "node",
                        "verify.mjs",
                        url,
                        str(after),
                        "iceberg" if args.iceberg else "demo",
                    ],
                    check=True,
                )
                check_review(api, args.iceberg)
                return
            if sys.stdout.isatty():
                print(
                    "Open this private sign-in link in your browser. Do not share it.",
                    flush=True,
                )
                print(url + "?lobu_token=" + quote(api.session, safe=""), flush=True)
            else:
                print(
                    "Private sign-in link hidden. Run in an interactive terminal to display it.",
                    flush=True,
                )
            delay = 2
            while thread.is_alive():
                time.sleep(delay)
                if proc.poll() is not None or validator.poll() is not None:
                    raise RuntimeError("Lobu or its validator exited")
                try:
                    projection.sync()
                    delay = 2
                except Exception as error:  # noqa: BLE001 - keep the durable spool available during outages
                    delay = min(30, delay * 2)
                    print(
                        f"Lobu sync paused ({type(error).__name__}). Retrying in {delay}s.",
                        file=sys.stderr,
                    )
        finally:
            server.should_exit = True
            thread.join(10)


def main():
    os.umask(0o077)
    os.chdir(Path(__file__).resolve().parent)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--demo", action="store_true")
    parser.add_argument(
        "--iceberg",
        action="store_true",
        help="Demo only. Use a local synthetic Iceberg snapshot.",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Run synthetic SDK and browser checks and stop",
    )
    args = parser.parse_args()
    if args.iceberg and not args.demo:
        parser.error("--iceberg requires --demo")
    if args.check and not args.demo:
        parser.error("--check requires --demo")

    def interrupted(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupted)
    try:
        if args.demo:
            with tempfile.TemporaryDirectory(prefix="event-lake-") as temp:
                serve(args, Path(temp))
        else:
            state = Path(".lake").resolve()
            state.mkdir(exist_ok=True)
            serve(args, state)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
