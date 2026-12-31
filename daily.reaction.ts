import type { ReactionClient, ReactionContext } from "@lobu/connector-sdk";

// Executed in Lobu at 08:00 UTC. A retry updates that day's single review.
export default async function daily(
  ctx: ReactionContext,
  client: ReactionClient,
) {
  const day = new Date(Date.parse(ctx.window.window_end) - 86400000)
    .toISOString()
    .slice(0, 10);
  type Summary = {
    metadata: {
      start: string;
      end: string;
      events: number;
      steps: string[];
      stages: number[];
      demo: boolean;
    };
  };
  const [local] = (await client.query(
    "SELECT metadata FROM entities WHERE entity_type='lake-window' AND slug='lake-yesterday' LIMIT 1",
  )) as (Summary & { metadata: { iceberg?: boolean } })[];
  const iceberg = local?.metadata.iceberg === true;
  const row = iceberg
    ? (
        (await client.query("SELECT * FROM lake_windows", {
          connection: "lake-iceberg",
        })) as (Summary & { slug: string })[]
      ).find((r) => r.slug === "lake-yesterday")
    : local;
  if (!row || row.metadata.start !== day || row.metadata.end !== day)
    throw new Error(
      "Missing closed UTC window for " + day + ". Check collector sync.",
    );
  const { events, steps, stages, demo } = row.metadata;
  const i = stages[0] - stages[1] >= stages[1] - stages[2] ? 0 : 1;
  const loss = stages[i] - stages[i + 1];
  const finding = !stages[0]
    ? "Nobody entered the funnel."
    : !loss
      ? "Everyone who entered completed all three steps."
      : loss +
        " of " +
        stages[i] +
        " people did not progress from " +
        steps[i] +
        " to " +
        steps[i + 1] +
        " within the day.";
  const slug = "activation-" + day;
  const metadata = {
    day,
    events,
    steps,
    stages,
    finding,
    demo: local?.metadata.demo ?? demo,
    iceberg,
  };
  const automation_source = {
    automation_id: ctx.window.automation_id,
    run_id: ctx.window.run_id,
  };
  const [existing] = (await client.query(
    "SELECT id FROM entities WHERE entity_type='lake-review' AND slug='" +
      slug +
      "' LIMIT 1",
  )) as { id: number }[];
  if (existing)
    await client.entities.update({
      entity_id: existing.id,
      metadata,
      automation_source,
    });
  else
    await client.entities.create({
      entity_type: "lake-review",
      slug,
      name: "Activation " + day,
      metadata,
      automation_source,
    });
}
