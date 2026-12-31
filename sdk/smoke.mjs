// Send four synthetic events to a local Event Lake / PostHog capture endpoint.
// No vendor account or API key is used. Don't point this at production.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { PostHog } from "posthog-node";
const localWorkspace = process.env.EVENTLAKE_SDK_TEST === "workspace";
const { chromium } = localWorkspace
  ? await import("playwright-vanilla")
  : await import("playwright-core");

const key = "phc_demo_eventlake";
const url = new URL(process.env.EVENTLAKE_URL || "http://127.0.0.1:8787");
assert(
  url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    !url.username &&
    !url.password &&
    url.href === url.origin + "/",
  "Use a loopback HTTP origin, e.g. http://127.0.0.1:8787",
);
const host = url.origin;

async function checkNode() {
  const errors = [];
  const delivered = [];
  const client = new PostHog(key, {
    host,
    flushAt: 10,
    fetchRetryCount: 0,
    fetch: async (destination, options) => {
      assert.equal(destination, host + "/i/v1/analytics/events");
      const headers = new Headers(options.headers);
      assert.equal(headers.get("authorization"), "Bearer " + key);
      assert.equal(headers.get("content-encoding"), "gzip");
      const { batch } = JSON.parse(gunzipSync(options.body));
      const response = await fetch(destination, {
        ...options,
        redirect: "error",
      });
      assert.equal(response.status, 200);
      const ack = await response.clone().json();
      for (const event of batch)
        assert.equal(ack.results[event.uuid]?.result, "ok");
      delivered.push(...batch.map((e) => e.event));
      return response;
    },
  });
  client.on("error", (err) => errors.push(err));
  try {
    client.identify({
      distinctId: "node-visitor",
      properties: { plan: "trial" },
    });
    client.capture({
      distinctId: "node-visitor",
      event: "node_signup",
      properties: { source: "smoke", details: { plan: "trial" } },
    });
    await client.flush();
  } finally {
    await client.shutdown();
  }
  if (errors.length) throw errors[0];
  assert.deepEqual(delivered.sort(), ["$identify", "node_signup"]);
  console.log(
    "PASS posthog-node /i/v1/analytics/events (gzip): $identify, node_signup",
  );
}

function payload(req) {
  const body = req.postDataBuffer();
  return JSON.parse(
    body[0] === 31 && body[1] === 139 ? gunzipSync(body) : body,
  );
}

async function checkBrowser() {
  const browser = await chromium.launch({
    executablePath: localWorkspace ? undefined : process.env.CHROME_PATH,
    chromiumSandbox: true,
  });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const unexpected = [];
    const html = "<!doctype html><html><body>Local SDK check</body></html>";
    const localPage = host + "/__local_sdk_smoke__";
    await page.route("**/*", (route) => {
      const req = route.request();
      if (req.url() === localPage)
        return route.fulfill({ contentType: "text/html", body: html });
      const parsed = new URL(req.url());
      if (
        parsed.origin === host &&
        parsed.pathname === "/e/" &&
        req.method() === "POST"
      ) {
        return route.continue();
      }
      unexpected.push(parsed.origin + parsed.pathname);
      return route.abort();
    });
    page.on("pageerror", (err) => unexpected.push(err.message));
    await page.goto(localPage);
    const bundle = new URL(
      "./node_modules/posthog-js/dist/array.no-external.js",
      import.meta.url,
    );
    await page.addScriptTag({ path: fileURLToPath(bundle) });

    // The browser SDK can flush identify separately. Wait for both receipts.
    const responses = ["$identify", "browser_signup"].map((name) =>
      page.waitForResponse(
        (res) => {
          const req = res.request();
          if (req.method() !== "POST" || new URL(req.url()).pathname !== "/e/")
            return false;
          const batch = payload(req).batch;
          return batch.some((event) => event.event === name);
        },
        { timeout: 10000 },
      ),
    );
    await page.evaluate(
      ({ key, host }) => {
        const ph = window.posthog;
        ph.init(key, {
          api_host: host,
          advanced_disable_flags: true,
          disable_external_dependency_loading: true,
          disable_session_recording: true,
          disable_surveys: true,
          autocapture: false,
          capture_pageview: false,
          capture_pageleave: false,
          opt_out_useragent_filter: true, // Headless test browser only.
          request_queue_config: { flush_interval_ms: 250 },
        });
        ph.identify("browser-visitor", { plan: "trial" });
        ph.capture("browser_signup", {
          source: "smoke",
          details: { plan: "trial" },
        });
      },
      { key, host },
    );
    const receipts = await Promise.all(responses);
    for (const receipt of receipts) {
      assert.equal(receipt.status(), 200);
      const { api_key, batch } = payload(receipt.request());
      assert.equal(api_key, key);
      assert(
        batch.every((e) => e.properties.distinct_id === "browser-visitor"),
      );
      await receipt.finished();
    }
    await page.evaluate(() => window.posthog.shutdown());
    assert.deepEqual(unexpected, []);
    console.log("PASS posthog-js /e/ (browser): $identify, browser_signup");
  } finally {
    await browser.close();
  }
}

await checkNode();
if (!process.argv.includes("--node-only")) await checkBrowser();

// Verify persistence too. Run against a quiet local instance so these events
// are among the latest 25. This endpoint is private to the loopback dashboard.
const report = await fetch(host + "/api/report?days=7", { redirect: "error" });
assert.equal(report.status, 200);
const { recent } = await report.json();
const clients = process.argv.includes("--node-only")
  ? ["node"]
  : ["node", "browser"];
for (const client of clients) {
  const person = client + "-visitor";
  assert(
    recent.some(
      (row) => row.event_name === "$identify" && row.distinct_id === person,
    ),
  );
  const row = recent.find(
    (row) =>
      row.event_name === client + "_signup" && row.distinct_id === person,
  );
  assert(row && !row.clipped);
  const props = JSON.parse(row.preview);
  assert.equal(props.details.plan, "trial");
  assert.equal(props.token, undefined);
}
console.log(
  "PASS local report contains the expected identities, events and nested properties",
);
