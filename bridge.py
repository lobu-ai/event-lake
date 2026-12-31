"""Project the collector's durable log into one local Lobu workspace."""

import hashlib
import hmac
import json
import urllib.error
import urllib.request

from analytics import windows
from store import MILLIS, identity_source, now


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("Redirect from local Lobu gateway refused")


class Gateway:
    def __init__(self, port, webhook):
        self.base = f"http://127.0.0.1:{int(port)}"
        self.http = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), NoRedirect()
        )
        self.webhook = webhook
        self.session = None

    def post(self, path, data, headers):
        req = urllib.request.Request(
            self.base + path,
            data=json.dumps(data, ensure_ascii=False).encode(),
            headers={"Content-Type": "application/json", **headers},
        )
        with self.http.open(req, timeout=20) as response:
            return json.load(response)

    def login(self):
        auth = self.post("/api/local-init", {}, {"X-Lobu-Client": "lobu-run"})
        self.org = auth["organization"]["slug"]
        self.session = auth["session_token"]

    def call(self, tool, **data):
        if not self.session:
            self.login()
        try:
            result = self.post(
                f"/api/{self.org}/{tool}",
                data,
                {"Authorization": "Bearer " + self.session},
            )
        except urllib.error.HTTPError as error:
            if error.code == 401:
                self.session = None
            raise
        if result.get("error"):
            raise RuntimeError(f"Lobu rejected {tool}")
        return result

    def send(self, items):
        # Identical delivery attempts share a webhook origin ID. The backing
        # SQL also handles overlapping batches after a lost acknowledgement.
        key = hashlib.sha256(
            json.dumps([item["id"] for item in items]).encode()
        ).hexdigest()
        result = self.post(
            "/lobu/api/v1/webhooks/lake-input",
            {"items": items},
            {"Authorization": "Bearer " + self.webhook, "X-Event-ID": key},
        )
        if not result.get("ok") or not result.get("id"):
            raise RuntimeError("No Lobu delivery receipt")

    def publish(self, reports, demo):
        rows = self.call(
            "query_sql",
            title="Find Event Lake windows",
            sql="""
            SELECT id, slug FROM entities WHERE entity_type='lake-window'
              AND slug IN ('lake-today','lake-week','lake-month','lake-yesterday')
        """,
        )["rows"]
        ids = {r["slug"]: r["id"] for r in rows}
        labels = {
            "today": "Today",
            "yesterday": "Yesterday",
            "week": "Last 7 days",
            "month": "Last 30 days",
        }
        for key, report in reports.items():
            slug = "lake-" + key
            metadata = {**report, "demo": demo}
            if slug in ids:
                self.call(
                    "manage_entity",
                    action="update",
                    entity_id=ids[slug],
                    metadata=metadata,
                )
            else:
                self.call(
                    "manage_entity",
                    action="create",
                    entity_type="lake-window",
                    name=labels[key],
                    slug=slug,
                    metadata=metadata,
                )


# Only deliberately coarse, known category labels are eligible. Never pass
# arbitrary property values, URLs or search strings into the workspace.
DIMENSIONS = {
    "channel": ("search", "direct", "partner", "social", "email", "paid", "referral"),
    "plan": ("free", "trial", "pro", "team", "business", "enterprise"),
}


def project(row, salt):
    def tag(kind, value):
        if isinstance(value, str) and value.strip(" \t\n\v\r\f"):
            return hmac.digest(salt, (kind + ":" + value).encode(), "sha256").hex()
        return None

    props = json.loads(row["properties"])
    return {
        **{
            key: props[key]
            for key, values in DIMENSIONS.items()
            if props.get(key) in values
        },
        "id": tag("event", row["event_id"]),
        "name": row["event_name"],
        "at_ms": row["occurred_ms"],
        "actor": tag("user", row["distinct_id"]),
        "anon": tag("user", identity_source(row, props)),
        "session": tag("session", props.get("$session_id")),
        "account": tag("account", props.get("account_id")),
    }


class Projector:
    def __init__(self, store, gateway, salt, steps, demo=False, iceberg=False):
        self.iceberg = iceberg
        self.store, self.gateway, self.salt = store, gateway, salt
        self.steps, self.demo = steps, demo
        self.previous = None
        # Never reuse a cursor across a new workspace or identity salt.
        self.key = "lobu-" + hashlib.sha256(salt).hexdigest()

    def sync(self):
        with self.store.db() as db:
            mark = db.execute(
                "SELECT value FROM settings WHERE key=?", (self.key,)
            ).fetchone()
            cursor = int(mark[0]) if mark else 0
            high = db.execute("SELECT coalesce(max(rowid),0) FROM events").fetchone()[0]
        while cursor < high:
            with self.store.db() as db:
                rows = db.execute(
                    "SELECT rowid,* FROM events WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 100",
                    (cursor, high),
                ).fetchall()
            self.gateway.send([project(row, self.salt) for row in rows])
            cursor = rows[-1]["rowid"]
            with self.store.db() as db:
                db.execute(
                    "INSERT OR REPLACE INTO settings VALUES(?,?)",
                    (self.key, str(cursor)),
                )

        until = now()
        with self.store.db() as db:
            pending = db.execute(
                "SELECT count(*) FROM events WHERE delivery=1"
            ).fetchone()[0]
        # Roll UTC boundaries even without writes and pick up future-dated events.
        revision = (cursor, pending, until // MILLIS, until // 60000)
        if revision != self.previous:
            reports = windows(self.store, until, self.steps)
            for report in reports.values():
                report["iceberg"] = self.iceberg
            self.gateway.publish(reports, self.demo)
            self.previous = revision
        return cursor
