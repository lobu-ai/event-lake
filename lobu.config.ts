import {
  context,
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
    events: field(count, "Events"),
    people: field(count, "People"),
    ids: field(count, "Distinct IDs"),
    sessions: field(count, "Sessions with IDs"),
    accounts: field(count, "Accounts with IDs"),
    ...funnel,
    daily: Type.Array(
      Type.Object({ day: Type.String(), events: count, people: count }),
    ),
    top: Type.Array(Type.Object({ name: Type.String(), count })),
    retention: Type.Array(
      Type.Object({ day: Type.String(), eligible: count, returned: count }),
    ),
    pending: field(count, "Queued for S3 Tables"),
    mirror: field(Type.Boolean(), "Mirror enabled"),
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
  connections: [input],
  entities: [period, review, ...productModel],
  agents: [analyst],
  automations: [daily],
  views: [viewFromFile("./views/activation.tsx")],
  navigation: {
    schemaVersion: 1,
    sections: [
      {
        id: "analytics",
        label: "Product analytics",
        items: [
          {
            id: "activation",
            label: "Activation",
            icon: "chart",
            target: { kind: "view", key: "activation" },
          },
        ],
      },
    ],
  },
});
