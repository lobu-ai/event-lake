import {
  connectorFromFile,
  context,
  defineAuthProfile,
  defineAgent,
  defineAutomation,
  defineConfig,
  defineConnection,
  defineEntityType,
  every,
  field,
  reactionFromFile,
  secret,
  Type,
  viewFromFile,
} from "@lobu/cli/config";
import { productModel } from "./model.ts";
import type dailyFn from "./daily.reaction.ts";

const input = defineConnection({
  slug: "lake-input",
  name: "Product events",
  connector: "webhook",
  credentialMode: "byo",
  config: {
    token: secret("LAKE_WEBHOOK_TOKEN"),
    dedupeHeader: "X-Event-ID",
    semanticType: "product_event_batch",
    searchable: false,
  },
});

// The launcher opts in only when a reader is configured. Local demos keep
// working without DuckDB, its Iceberg extension, or any AWS access.
declare const process: { env: Record<string, string | undefined> };
const withReader = Boolean(process.env.ICEBERG_QUERY_TOKEN);
const readerAuth = defineAuthProfile({
  slug: "iceberg-reader",
  connector: "iceberg-reports",
  authKind: "env",
  credentials: {
    ICEBERG_QUERY_TOKEN: secret("ICEBERG_QUERY_TOKEN"),
    ICEBERG_QUERY_PORT: secret("ICEBERG_QUERY_PORT"),
  },
});
const archive = defineConnection({
  slug: "lake-iceberg",
  name: "Iceberg via DuckDB",
  connector: "iceberg-reports",
  authProfile: readerAuth,
});

const count = Type.Integer({ minimum: 0 });
const triple = { minItems: 3, maxItems: 3 };
const funnel = {
  steps: field(Type.Array(Type.String(), triple), "Event sequence"),
  stages: field(Type.Array(count, triple), "People reaching each step"),
};
const period = defineEntityType({
  key: "lake-window",
  name: "Product activity",
  description:
    "One row per UTC window. Today, week and month include the current partial day. Yesterday is closed. Never add overlapping windows.",
  properties: {
    start: field("First UTC day"),
    end: field("Last UTC day"),
    as_of: field("Event cutoff"),
    demo: field(Type.Boolean(), "Synthetic demo"),
    iceberg: Type.Optional(Type.Boolean()),
    events: field(count, "Events"),
    people: field(count, "People"),
    ids: field(count, "Distinct IDs"),
    sessions: field(count, "Sessions with IDs"),
    accounts: field(count, "Accounts with IDs"),
    ...funnel,
    daily: Type.Array(
      Type.Object({
        day: Type.String(),
        events: count,
        people: count,
        accounts: count,
        sessions: count,
      }),
    ),
    top: Type.Array(Type.Object({ name: Type.String(), count })),
    cohorts: Type.Array(
      Type.Object({
        day: Type.String(),
        size: count,
        d1: Type.Union([count, Type.Null()]),
        d3: Type.Union([count, Type.Null()]),
        d7: Type.Union([count, Type.Null()]),
        d14: Type.Union([count, Type.Null()]),
      }),
    ),
    retention: Type.Array(
      Type.Object({ day: Type.String(), eligible: count, returned: count }),
    ),
    pending: field(count, "Queued for S3 Tables"),
    mirror: field(Type.Boolean(), "Mirror enabled"),
  },
});
const board = defineEntityType({
  key: "lake-board",
  name: "Dashboard insights",
  description: "Saved insight configurations shared across this workspace.",
  properties: {
    saved: Type.Array(
      Type.Object({
        title: Type.String({ maxLength: 70 }),
        config: Type.String({ maxLength: 1600 }),
      }),
      { maxItems: 10 },
    ),
  },
});
const review = defineEntityType({
  key: "lake-review",
  name: "Daily activation review",
  description:
    "An ordered funnel and the largest absolute drop on a single completed UTC day.",
  properties: {
    day: field("UTC day"),
    events: field(count, "Events"),
    ...funnel,
    finding: field("Observation"),
    iceberg: Type.Optional(Type.Boolean()),
    demo: field(Type.Boolean(), "Synthetic demo"),
  },
});
const analyst = defineAgent({
  id: "analyst",
  name: "Product analyst",
  description:
    "Investigate activation and day-seven returns using the Event Lake workspace.",
  starters: [
    {
      title: "Find the biggest drop",
      message:
        "Which step lost the most people this week? Show the numbers and a check I can run.",
    },
    {
      title: "Check retention",
      message:
        "How many people came back to complete the last step seven days after their first signup? Exclude incomplete cohorts.",
    },
    {
      title: "Inspect a journey",
      message:
        "Show a recent sequence of events from one pseudonymous user. What evidence is missing?",
    },
  ],
});
const daily = defineAutomation({
  agent: analyst,
  slug: "daily-activation",
  name: "Review yesterday’s activation",
  triggers: [every("0 8 * * *", { timezone: "UTC", skip_if_unchanged: false })],
  sources: { clock: context("SELECT CURRENT_TIMESTAMP AS observed_at") },
  reaction: reactionFromFile<typeof dailyFn>("./daily.reaction.ts"),
});

export default defineConfig({
  org: "event-lake",
  orgName: "Event Lake",
  connectors: [connectorFromFile("./connectors/iceberg.connector.ts")],
  authProfiles: withReader ? [readerAuth] : [],
  connections: withReader ? [input, archive] : [input],
  entities: [period, review, board, ...productModel],
  agents: [analyst],
  automations: [daily],
  views: [
    viewFromFile("./views/activation.tsx"),
    viewFromFile("./views/insights.tsx"),
    viewFromFile("./views/activity.tsx"),
  ],
  navigation: {
    schemaVersion: 1,
    sections: [
      {
        id: "analytics",
        label: "Product analytics",
        items: [
          {
            id: "activation",
            label: "Dashboard",
            icon: "layout-dashboard",
            target: { kind: "view", key: "activation" },
          },
          {
            id: "insights",
            label: "Insights",
            icon: "chart-line",
            target: { kind: "view", key: "insights" },
          },
          {
            id: "activity",
            label: "Event explorer",
            icon: "list-filter",
            target: { kind: "view", key: "event-explorer" },
          },
        ],
      },
    ],
  },
});
