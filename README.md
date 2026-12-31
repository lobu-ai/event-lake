# Lobu Event Lake

Find where signups drop off, click through to the people who stopped there and see what each did next. Event Lake is a [Lobu](https://github.com/lobu-ai/lobu) project that accepts explicit events from the PostHog browser and Node SDKs. You can change the analytics views, SQL model and daily review in this repo.

![The Lobu dashboard with a signup funnel and day-seven retention, using synthetic data](dashboard.png)

[Compare funnels](docs/funnels.png) · [See session paths](docs/paths.png) · [Inspect a person's timeline](docs/person.png) · [Run locally](#try-the-lobu-project) · [Deploy storage with CloudFormation](infra/README.md)

Start with synthetic data or connect an Amazon S3 Tables bucket. In Iceberg mode a [Lobu connector](connectors/iceberg.connector.ts) routes the dashboard and six insight types to DuckDB. Keep the application on your machine and the table in your AWS account. This is a single-project development starter. Capture compatibility is [limited](#capture-surface). Feature flags, experiments, surveys, screen replay, mutable person profiles and PostHog's query API are outside its scope.

## Try the Lobu project

Use Node 26, npm, Python 3.12 and a machine that can run sandboxed Chromium. These commands are for macOS or Linux.

```sh
git clone https://github.com/lobu-ai/event-lake.git
cd event-lake
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
npm ci --ignore-scripts
npm run setup
npm run demo
```

Open the private sign-in link printed in your terminal. It contains a local session credential. Under **Product analytics**, try this investigation with the synthetic data.

1. In **Dashboard**, click the arrow next to **Activation funnel**. The selected date range carries over to **Insights**.
2. In **Funnels**, click the drop count for `connect` under **Detailed results**. Click any listed user to open their timeline. Check what happened between their landing and signup.
3. In **Insights → Funnels**, change the last step to `saved` and choose **Save insight**. Reopen it from **Saved**. Change the channel or plan to compare a segment.
4. In **User paths**, start at `landing`. Hover a path to highlight the corresponding event sequence and session count.

To see your own event, run this from a second terminal and refresh **Event explorer**. Look for `signup` with a pseudonymous actor.

```sh
curl -fsS http://127.0.0.1:8790/i/v0/e/ \
  -H 'Content-Type: application/json' \
  -d '{"api_key":"phc_demo_eventlake","event":"signup","distinct_id":"demo-1","properties":{"account_id":"team-a","$session_id":"s1","channel":"search","plan":"trial"}}'
```

The demo seeds 30 days of synthetic events. Ctrl+C stops both services and discards the demo workspace. It ignores the S3 destination. Setup downloads Chromium for [Lobu's view validator](validator/NOTICE.md). The first launch also downloads Lobu's runtime and embedded PostgreSQL. No AWS, PostHog or inference account is needed for the dashboard or scheduled review.

### Try the same UI on Iceberg

After installing the prerequisites above, stop the regular demo. These commands build a disposable Iceberg v2 table with synthetic data and duplicate deliveries. They do not use AWS.

```sh
python -m pip install -r requirements-iceberg-demo.txt
npm run demo:iceberg
```

Look for **Iceberg · DuckDB** in the header. In **Insights → Funnels**, select **First channel**. Each person counts once by their channel at the first entry. The dashboard and insights are computed from the committed snapshot. In this demo that snapshot is fixed at startup. To see new SDK calls as you send them, use the regular demo or configure S3 Tables.

![An ordered funnel broken down by the channel at first entry](docs/funnels.png)

### Connect your AWS account

Use the [CloudFormation guide](infra/README.md) to create a dedicated table bucket, namespace, six-column Iceberg table and separate IAM policies. Or [use an existing table](S3.md). The stack provisions storage and permissions only. The collector, Lobu and reader run locally. No public capture endpoint is created. AWS usage can incur charges and stack deletion retains the data.

| Configuration with `npm start` | What gets written | What the charts read |
|---|---|---|
| No AWS variables | Local SQLite spool and pseudonymous Lobu events | Local summaries and recent events |
| `EVENTLAKE_TABLE_ARN` with `AWS_REGION` | Also queues new captures for PutRows | Local data |
| `EVENTLAKE_BUCKET_ARN` alone | Local only | The configured existing Iceberg table |
| Both ARNs, region and a separate `EVENTLAKE_READER_PROFILE` | Local capture plus PutRows | The committed Iceberg snapshot |

An SDK acknowledgment confirms local persistence. A PutRows acknowledgment precedes snapshot visibility. DuckDB can reuse the previous report snapshot for up to 60 seconds. New rows can therefore appear in the collector before the dashboard.

## Use your own development events

Run `npm start` instead of the demo, in the activated Python environment. This starts with an empty collector on port 8790 and a separate local Lobu workspace on 8787. Both persist under `.lake/`. Keep that directory private and back it up as a unit. It includes the local database, workspace credentials and ID hashing key. Avoid mixing projects or deleting individual databases.

Use a dedicated project token. The default token is public test data. Never supply a real PostHog key or secret. Point a development client at this instance before changing any production traffic. Redirecting your SDK stops sending those events to its original destination.

### Browser

Tested with `posthog-js@1.468.1`. This example disables remote configuration, replay and automatic tracking. Your existing explicit calls can stay in place.

```js
import posthog from 'posthog-js/no-external'

posthog.init('phc_demo_eventlake', {
  api_host: 'http://127.0.0.1:8790',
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
posthog.capture('signup', { channel: 'search', plan: 'trial' })
```

### Node.js

Tested with `posthog-node@6.15.0`. The SDK sends compressed Capture v1 requests.

```js
import { PostHog } from 'posthog-node'

const client = new PostHog('phc_demo_eventlake', { host: 'http://127.0.0.1:8790' })
client.capture({ distinctId: 'trial-42', event: 'connect', properties: { channel: 'search', plan: 'trial' } })
await client.shutdown()
```

## What runs in Lobu

[The project config](lobu.config.ts) declares the inbound webhook, an optional Iceberg connection, seven entity types, workspace navigation, three React views, a product analyst and a scheduled automation.

| Question | Where to look |
|---|---|
| Where do signups drop off? | [Dashboard](views/activation.tsx) compares people reaching each step in order within the selected period. Set `LAKE_STEPS='signup,connect,saved'` before launch to change the funnel. |
| Did they come back? | [Cohorts](analytics.py) count people who perform the final step exactly seven UTC days after their first recorded entry. Only fully elapsed seventh days qualify. The overall rate uses total returns divided by total eligible people. |
| Which events belong to this person? | [SQL-backed entities](model.ts) derive product-event, product-user, product-session and product-account from webhook batches. Session keys combine person with an explicit session ID. Accounts use the supplied account ID. |
| What changed yesterday? | [Daily activation review](daily.reaction.ts) writes one lake-review per completed day at 08:00 UTC, including the largest absolute drop. Keep the workspace and collector running. Repeating a run updates the same review. |
| Can my agent investigate? | The [analyst](agents/analyst/SOUL.md) has starter questions and the metric definitions. Configure a provider and model in Lobu for interactive chat. That can incur inference charges. |

### Explore the data

In **Iceberg mode**, [DuckDB](insights.py) computes all six insights over the full selected period, including history before the period where needed for identity and retention. The [dashboard](warehouse.py) uses that same snapshot. The event menu lists the 250 most frequent event names across the snapshot. The explorer shows up to 1,000 recent events within a 128,000-byte budget. Opening a person from an insight searches the entire snapshot for that pseudonym, then applies the same display limits to that person alone. A reader failure displays an error. There is no fallback to local counts.

In **local mode**, the dashboard uses complete local records for each period. [Insights](views/insights.tsx) and [Event explorer](views/activity.tsx) use up to 10,000 recent events from the newest 250 webhook deliveries, with a 950,000-byte query budget. A partial-history warning tells you when identities, first visits and totals can differ. Both modes show 16-character pseudonyms.

| Insight | What you can do |
|---|---|
| Trends | Plot events or unique users by day. Break down by channel, plan or event and inspect users in a series. |
| Funnels | Choose two to five ordered steps. Set a one-, seven- or fourteen-day limit or use the selected period. Inspect up to 20 people from any drop-off. |
| Retention | Choose an entry and return event. Compare exact days 1–7 and 14. Dashes mean the observation day is incomplete. |
| User paths | Follow up to four events per explicit session from your chosen start. The chart covers the twelve most common paths and skips identity updates. |
| Stickiness | Count how many distinct UTC days each person performed an event. |
| Lifecycle | Compare new, returning, resurrected and dormant users each day. Today's totals can change. |

Save up to ten insight definitions in the workspace. A saved definition reruns against the loaded history when you open it. In persistent mode the definitions survive restarts. The disposable demo clears them on exit.

**Event explorer** searches events, people, groups and sessions. Click a row to see its details. A person's timeline shows their available activity for the selected period. It contains recorded events only.

To inspect the four local reporting windows from Lobu, use this SQL. The periods overlap. Choose one when reporting counts.

```sql
SELECT slug, metadata->>'as_of' AS cutoff,
       metadata->'steps' AS steps, metadata->'stages' AS people
FROM entities
WHERE entity_type='lake-window'
ORDER BY slug
```

### How the Iceberg connector works

The project registers [iceberg-reports](connectors/iceberg.connector.ts) through Lobu’s `connectorFromFile`. Its connection slug is `lake-iceberg`. No change to the Lobu server is required. For example, an agent can call `query_sql` with these arguments.

```json
{"title":"Read the activation funnel","connection":"lake-iceberg","sql":"SELECT * FROM lake_funnel"}
```

The [reader](reader_server.py) exposes named reports only. Use `lake_windows` for four UTC periods, `lake_funnel`, `lake_cohorts` or `lake_daily` for 30-day reports, and `lake_recent` for recent pseudonymous activity. The insight editor loads event names and dimensions from `lake_options` and submits typed options to `lake_insight`. A drilldown requests `lake_person('0123456789abcdef')` with the selected 16-character pseudonym. The reader validates these options and binds event names as parameters. The browser never receives AWS keys or a DuckDB SQL prompt.

A report request opens one [read-only Iceberg catalog](iceberg_reader.py) through DuckDB. On first use or cache expiry, the reader scans the full table, deduplicates by event ID, resolves one-hop identities and prepares a temporary relation on the local machine. Later queries reuse it until expiry. The reader serializes requests. Each person drilldown computes a pseudonym for every distinct user in the prepared snapshot. Large tables may exceed available memory, storage or the connector deadline. Budget for transfer if you run outside the AWS region. This is a development implementation with no scale or cost guarantee.

### Where the data lives

1. The Python adapter validates the SDK request, removes the project token from top-level properties and commits to SQLite. A successful SDK response confirms that local transaction.
2. [The bridge](bridge.py) sends up to 100 events per delivery to Lobu's authenticated webhook. It forwards event names and timestamps, plus keyed hashes of event, actor, account, session and eligible anonymous IDs. It also forwards the allowed event labels listed below. Arbitrary properties stay out of Lobu. Event names remain readable, so keep personal data out of them.
3. Lobu records each batch in its event log. The SQL model resolves identities and deduplicates overlaps by event ID. Separately, the bridge computes four bounded summaries from the same SQLite source and updates lake-window records. This keeps the dashboard from scanning the entire event log on refresh. The local sync loop checks for writes every two seconds and recalculates at UTC minute boundaries.
4. With [S3 Tables enabled](S3.md), a separate worker sends **original normalized rows including properties and identifiers** to Iceberg. Failed writes stay queued across restarts. AWS acceptance precedes snapshot visibility. Use the [Athena example](S3.md#3-verify-delivery) for independent verification.

Set `properties.channel` to `search`, `direct`, `partner`, `social`, `email`, `paid` or `referral`. Set `properties.plan` to `free`, `trial`, `pro`, `team`, `business` or `enterprise`. Filters apply to **each event**, so send labels on every step you want to include. A value on `identify` does not populate later events. Older deliveries retain their original projection.

Supply a stable event UUID when retrying. Legacy capture falls back to properties.$insert_id or a generated UUID. Without a stable ID, duplicate actions can count twice. An ambiguous AWS timeout can cause redelivery. Deduplicate on event_id when reading that archive.

### Identity and funnel rules

An `$identify` event with `properties.$anon_distinct_id` links a device label to an account identity. Both SQL models apply unambiguous one-hop links across stored history. If two accounts claim a device, it stays separate. Chains and cycles stay separate too. A later link may change prior counts. This is attribution, with no identity verification or destructive merge. Funnels require strictly increasing event times. Actions sharing a millisecond cannot establish order.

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
| LAKE_PORT | 8787 for the local Lobu gateway |
| PORT | 8790 for SDK capture when launched with npm |
| LAKE_STEPS | signup,connect,run in this order |
| EVENTLAKE_TOKEN | phc_demo_eventlake. The demo always uses this value. |
| EVENTLAKE_ORIGINS | Additional comma-separated browser origins in persistent mode. Loopback origins are allowed by default. |
| EVENTLAKE_TABLE_ARN, AWS_REGION | Optional PutRows writer. Requires boto3 and a matching table. |
| EVENTLAKE_BUCKET_ARN | Enable the reader using the S3 Tables bucket ARN. Use a dedicated workspace and one trusted table. |
| EVENTLAKE_NAMESPACE, EVENTLAKE_TABLE_NAME | Defaults to `analytics` and `events`. |
| EVENTLAKE_READER_PROFILE | Name of the read-only AWS profile. Required separately when writing. |
| EVENTLAKE_ICEBERG_METADATA | Alternative to the bucket ARN. An absolute path to a trusted local Iceberg metadata file. |
| LAKE_READER_PORT | 8791 for authenticated reads on loopback. |

For collector-only diagnostics, `python server.py` still serves the original event inspector and capture endpoints on port 8787. It uses `EVENTLAKE_DB` or `events.sqlite3` and runs independently of Lobu. Use `python demo.py` for an isolated collector-only sample.

Run one process per database. A browser-visible token cannot authenticate a person. The collector's root page and `/api/report` expose raw properties on loopback without a login. Never forward them through a public proxy. The demo runs a local validator for trusted project code. Shared deployments need an isolated validator, authenticated operator access, TLS, abuse protection, input redaction, queue and disk monitoring, retention and recovery plans. Local data persists after export. As volume grows, move historical scans to the warehouse and keep the workspace summaries bounded.

## Verify

```sh
python -m pip install -r requirements-test.txt
npm test
npm run check
```

The first command installs test dependencies. The unit suite checks capture, batching, identity conflicts, retries, metric definitions, partial history and an offline AWS stub. The end-to-end check launches a temporary Lobu project, runs both real SDKs and compares all four derived entity counts with the collector. Chromium checks all three views at desktop and mobile widths, reloads a saved funnel and follows a drop-off to a person. The last check triggers the daily review. A new Lobu workspace has a 60-second settlement period before the first automation can run. Stop any previous demo on the same ports first.

For a local Iceberg check, install `requirements-iceberg-demo.txt` in the same environment, run `npm test` again and then `npm run check:iceberg`. This writes a fresh synthetic snapshot after both SDKs have sent their events. It compares four periods with SQLite and exercises the connector through the Lobu UI. See the [infrastructure checks](infra/README.md#1-check-the-template-offline) for the separate CloudFormation tests.

## Related measurements

[Our separate benchmark](https://github.com/lobu-ai/s3-tables-benchmark) used 100 million synthetic events generated in Athena and smaller API write pilots. It used a different schema. Those are not performance or cost measurements of this starter. See [when to give a JSON field its own column](https://lobu.ai/blog/s3-tables-json-column/) for a measured optimization.

## License

Lobu Event Lake is available under the [Apache License 2.0](LICENSE), the same license as [Lobu](https://github.com/lobu-ai/lobu).
