# Lobu Event Lake

Keep your PostHog SDK capture calls. Send events to a local collector, inspect them in a browser and optionally mirror them to an Apache Iceberg table on Amazon S3 Tables.

This is an independent, single-project starter by [Lobu](https://lobu.ai). It implements a **subset of the PostHog capture API**. It includes a live local dashboard with event properties, anonymous-to-known identity links and an editable three-step funnel. It does not implement PostHog's query API, feature flags, replay, experiments or profile service.

## Try it locally

Use Python 3.12. No AWS account, model provider or PostHog account required.

```sh
git clone https://github.com/lobu-ai/event-lake.git
cd event-lake
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python demo.py
```

Open [127.0.0.1:8787](http://127.0.0.1:8787). Change the last funnel step from **run** to **saved**. Inspect a recent signup and compare its device ID with the linked person. The demo uses synthetic accounts and a temporary database. It never mirrors to AWS. Stop it with Ctrl+C.

![Local dashboard using synthetic events](dashboard.png)

## Send your own events

In the same environment, run `python server.py`. This creates a persistent SQLite database called `events.sqlite3`. Open the same dashboard, then run this in another terminal.

```sh
curl -fsS http://127.0.0.1:8787/i/v0/e/ \
  -H 'Content-Type: application/json' \
  -d '{"api_key":"phc_demo_eventlake","event":"signup","distinct_id":"demo-1","properties":{"plan":"trial"}}'
```

Use a dedicated project token. The default token is public test data. Never supply a real PostHog key or secret. Point a development client at this instance before changing any production traffic. Redirecting your SDK stops sending those events to its original destination.

### Browser

Tested with `posthog-js@1.468.1`. This example disables remote configuration, replay and automatic tracking. Your existing explicit calls can stay in place.

```js
import posthog from 'posthog-js/no-external'

posthog.init('phc_demo_eventlake', {
  api_host: 'http://127.0.0.1:8787',
  advanced_disable_flags: true,
  disable_external_dependency_loading: true,
  disable_session_recording: true,
  disable_surveys: true,
  autocapture: false,
  capture_pageview: false,
  capture_pageleave: false
})
posthog.capture('landing')
posthog.identify('trial-42', { plan: 'trial' })
posthog.capture('signup', { source: 'docs' })
```

### Node.js

Tested with `posthog-node@6.15.0`. Use Node 24. The SDK sends compressed Capture v1 requests.

```js
import { PostHog } from 'posthog-node'

const client = new PostHog('phc_demo_eventlake', { host: 'http://127.0.0.1:8787' })
client.capture({ distinctId: 'trial-42', event: 'connect', properties: { source: 'api' } })
await client.shutdown()
```

## What happens after capture?

1. The collector validates a batch, strips the SDK token from top-level properties and commits normalized rows to SQLite. A successful capture acknowledgment confirms that local transaction.
2. With [S3 Tables enabled](S3.md), a background worker sends pending rows in batches of up to 100. Failed writes remain queued across restarts. An AWS acknowledgment means the service accepted the rows. Readers may see them later, after a snapshot commit.
3. The dashboard reads SQLite. Use the [Athena SQL example](S3.md#3-verify-delivery) to query and deduplicate the Iceberg copy separately.

Provide a stable UUID for retries. The local database keeps the first event for each ID. Legacy capture falls back to `properties.$insert_id` or generates a UUID, so retries with no stable identifier can double count. An ambiguous AWS timeout can also cause redelivery. Keep event IDs in your downstream queries.

### How people and conversions are counted

An `$identify` event with `properties.$anon_distinct_id` links a device label to an account. The report applies unambiguous one-hop links across stored history. When two accounts claim a device, the device stays separate. This is a simple attribution rule. There is no alias graph, destructive merge, identity verification or person-profile database. The funnel counts people who perform the selected actions at strictly increasing timestamps within the selected UTC days. Events sharing a millisecond cannot establish order.

### Capture surface

| Path | Supported input |
|---|---|
| `/i/v0/e/`, `/e/`, `/capture/`, `/batch/` | JSON event, array or batch. Token in `api_key` or `properties.token`. Accepts gzip including browser gzip without an encoding header, deflate and base64 form data. |
| `/i/v1/analytics/events` | JSON batch with bearer project token and SDK headers. Returns per-UUID acknowledgments. |
| `/i/v1/ai/events` | Same envelope for small `$ai_` events. Records supplied data only. No inference, costing or automatic prompt redaction. |

Trailing slashes are optional. Keep requests under 8 MiB on the wire and after decompression, 1,000 events per batch and 256 KiB of properties per event. V1 applies the 256 KiB limit to the whole event. Legacy invalid batches fail atomically. V1 can accept a valid event and drop an invalid sibling. Inspect its results. Brotli, Zstandard, LZ64, server clock correction, quota enforcement, full event option semantics and endpoints outside this table are unsupported. See the upstream [legacy](https://posthog.com/docs/api/capture) and [v1](https://posthog.com/docs/api/capture-v1) contracts.

## Configuration and boundaries

| Variable | Default or effect |
|---|---|
| PORT | 8787, bound to 127.0.0.1 |
| EVENTLAKE_DB | events.sqlite3 |
| EVENTLAKE_TOKEN | phc_demo_eventlake. Use a dedicated phc_ prefix for your test project. |
| EVENTLAKE_ORIGINS | Additional comma-separated browser origins. Loopback browser origins are allowed by default. |
| EVENTLAKE_TABLE_ARN, AWS_REGION | Optional S3 Tables mirror. Requires boto3 and an existing matching table. |

This is a development server. Run one process per database. Use one database per project. The token is visible to browsers and cannot authenticate a person. The dashboard and `/api/report` expose raw properties on loopback without a login. Never forward those routes through a public proxy. For a hosted collector, isolate the write paths, add TLS, abuse protection, operator authentication, input redaction, access controls, disk and queue monitoring, retention and a recovery plan. Keep sensitive data out of event payloads. Local rows persist after export.

## Verify

```sh
python -m pip install -r requirements-test.txt
python -m unittest -v
```

For live local SDK tests, run `python server.py` in a quiet test directory using a fresh database, the default token and no AWS mirror. In another terminal from the repository root, run the following with Node 24.

```sh
cd sdk
npm ci --ignore-scripts
npx playwright-core install chromium
npm test
```

Alternatively set CHROME_PATH to a local Chromium executable, or run `npm test -- --node-only`. The tests send synthetic events and check both the SDK responses and persisted records.

## Related measurements

[Our separate benchmark](https://github.com/lobu-ai/s3-tables-benchmark) used 100 million synthetic events generated in Athena and smaller API write pilots. It used a different schema. Those are not performance or cost measurements of this starter. See [when to give a JSON field its own column](https://lobu.ai/blog/s3-tables-json-column/) for a measured optimization.

## License

Lobu Event Lake is available under the [Apache License 2.0](LICENSE), the same license as [Lobu](https://github.com/lobu-ai/lobu).
