"""Lobu Event Lake. One loopback process, one project, one durable spool."""

import os
import re
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from threading import Event, Thread

import uvicorn
from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect
from starlette.responses import HTMLResponse, JSONResponse, Response
from starlette.routing import Route

from capture import MAX_BODY, PATHS, V1, Reject, ingest
from store import Store

DEMO_TOKEN = "phc_demo_eventlake"
DASHBOARD = Path(__file__).with_name("dashboard.html")
LOOPBACK = re.compile(r"(localhost|127\.0\.0\.1)(:[0-9]+)?", re.IGNORECASE)
CORS_HEADERS = (
    "Content-Type, Content-Encoding, Authorization, PostHog-Request-Id, "
    "PostHog-Request-Timestamp, PostHog-Attempt, PostHog-Sdk-Info"
)


def make_app(store, token=DEMO_TOKEN, origins=(), demo=False):
    if not re.fullmatch(r"phc_[a-zA-Z0-9_-]+", token):
        raise ValueError("Provide a dedicated phc_ project token")

    @asynccontextmanager
    async def lifespan(_app):
        stop = Event()
        if store.arn:
            worker = Thread(target=store.worker, args=(stop,), daemon=True)
            worker.start()
        try:
            yield
        finally:
            stop.set()
            if store.arn:
                await run_in_threadpool(worker.join, 3)

    async def capture(request):
        path = request.url.path.rstrip("/")
        headers = dict(request.headers)
        origin = headers.get("origin")
        if origin and not (
            origin in origins
            or re.fullmatch(r"https?://(localhost|127\.0\.0\.1)(:[0-9]+)?", origin)
        ):
            return JSONResponse({"error": "origin_not_allowed"}, 403)
        extra = {"Vary": "Origin", "Cache-Control": "no-store"}
        if origin:
            extra.update(
                {
                    "Access-Control-Allow-Origin": origin,
                    "Access-Control-Allow-Methods": "POST, OPTIONS",
                    "Access-Control-Allow-Headers": CORS_HEADERS,
                    "Access-Control-Expose-Headers": "PostHog-Request-Id",
                }
            )
        if request.method == "OPTIONS":
            return Response(status_code=204, headers=extra)
        rid = headers.get("posthog-request-id", "")
        if path in V1 and re.fullmatch("[0-9a-fA-F-]{36}", rid):
            extra["PostHog-Request-Id"] = rid
        try:
            data = bytearray()
            async for chunk in request.stream():
                if len(data) + len(chunk) > MAX_BODY:
                    raise Reject(413, "body_too_large")
                data.extend(chunk)
            status, content = await run_in_threadpool(
                ingest,
                path,
                bytes(data),
                headers,
                request.query_params.get("compression", ""),
                token,
                store,
            )
        except Reject as exc:
            status, content = (
                exc.code,
                {"error": exc.tag, "error_description": exc.tag.replace("_", " ")},
            )
        except ClientDisconnect:
            return Response(status_code=400)
        except sqlite3.Error:
            status, content = 503, {"error": "storage_unavailable"}
        return JSONResponse(content, status, headers=extra)

    async def local(request):
        # Never expose these paths through an ingestion proxy. No CORS on reads.
        host = request.headers.get("host", "")
        if (
            not LOOPBACK.fullmatch(host)
            or not request.client
            or request.client.host not in {"127.0.0.1", "::1"}
            or request.headers.get("sec-fetch-site")
            not in (None, "none", "same-origin")
            or request.headers.get("origin")
            not in (None, "http://" + host, "https://" + host)
        ):
            return Response(status_code=403)
        headers = {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
            "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; "
            "style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; "
            "base-uri 'none'; form-action 'none'",
        }
        if request.url.path == "/":
            return HTMLResponse(DASHBOARD.read_text(), headers=headers)
        query = request.query_params
        days, steps = query.get("days", "7"), query.getlist("step")
        if days not in {"1", "7", "30"} or (
            steps
            and (len(steps) != 3 or not all(0 < len(s.encode()) <= 200 for s in steps))
        ):
            return JSONResponse({"error": "invalid_report"}, 400, headers=headers)
        report = await run_in_threadpool(store.report, int(days), steps or None)
        report["demo"] = demo
        return JSONResponse(report, headers=headers)

    routes = [Route("/", local), Route("/api/report", local)]
    routes.extend(
        Route(p + suffix, capture, methods=["POST", "OPTIONS"])
        for p in sorted(PATHS)
        for suffix in ("", "/")
    )
    return Starlette(routes=routes, lifespan=lifespan)


if __name__ == "__main__":
    os.umask(0o077)
    store = Store(
        os.getenv("EVENTLAKE_DB", "events.sqlite3"),
        os.getenv("EVENTLAKE_TABLE_ARN", ""),
        os.getenv("AWS_REGION", ""),
    )
    origins = [
        s.strip() for s in os.getenv("EVENTLAKE_ORIGINS", "").split(",") if s.strip()
    ]
    app = make_app(store, os.getenv("EVENTLAKE_TOKEN", DEMO_TOKEN), origins)
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=int(os.getenv("PORT", "8787")),
        access_log=False,
        proxy_headers=False,
        limit_concurrency=64,
    )
