import { sql, tool, useQuery } from "@lobu/views";
import { useMemo } from "react";

export type LakeEvent = {
  id: string;
  name: string;
  at: number;
  actor: string;
  person: string;
  session: string | null;
  account: string | null;
  channel: string | null;
  plan: string | null;
};

// Probe one past each limit. Only expand the latest 250 deliveries. Short
// pseudonyms are for this bounded view. The workspace model keeps full IDs.
// Reserve room for the query envelope under Lobu's 1 MiB response ceiling.
// Each group ends after 25 events or at a 14 KB boundary, whichever comes
// first. Even the last escaped event fits inside a 16 KiB cell. Fewer than
// 470 groups are possible, below the 500-row host limit.
const recent = sql`
  WITH deliveries AS (
    SELECT id, payload_data FROM events
    WHERE connector_key = 'webhook:lake-input'
      AND semantic_type = 'product_event_batch'
    ORDER BY id DESC LIMIT 251
  ), batches AS (
    SELECT d.id, d.payload_data, count(*) OVER () AS deliveries
    FROM deliveries d ORDER BY d.id DESC LIMIT 250
  ), recent AS (
    SELECT row_number() OVER (ORDER BY b.id DESC, x.pos DESC) AS n, b.deliveries,
      jsonb_build_array(
        left(x.item->>'id', 16), x.item->>'name', x.item->'at_ms',
        left(x.item->>'actor', 16), left(x.item->>'anon', 16),
        left(x.item->>'session', 16), left(x.item->>'account', 16),
        x.item->>'channel', x.item->>'plan'
      ) AS entry
    FROM batches b LEFT JOIN LATERAL jsonb_array_elements(b.payload_data->'items')
      WITH ORDINALITY AS x(item, pos) ON true
    ORDER BY b.id DESC, x.pos DESC LIMIT 10001
  ), sized AS (
    SELECT r.n, r.entry, r.deliveries,
      sum(octet_length(r.entry::text) + 2) OVER (ORDER BY r.n) AS bytes
    FROM recent r
  ), packed AS (
    SELECT s.n, s.entry, s.bytes, (s.n - 1) / 25 + s.bytes / 14000 AS page,
      s.deliveries > 250 OR max(s.n) OVER () > 10000 OR max(s.bytes) OVER () > 950000 AS limited
    FROM sized s
  )
  SELECT jsonb_agg(p.entry ORDER BY p.n DESC) AS items, p.limited
  FROM packed p WHERE p.n <= 10000 AND p.bytes <= 950000
  GROUP BY p.page, p.limited ORDER BY p.page DESC`;

type Chunk = { items: unknown[]; limited: boolean };

function failed(error: string) {
  return { events: [] as LakeEvent[], limited: false, error };
}

function optional(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

// SQL returns oldest delivery first, including within each packed group.
// A replay must not rewrite a previously delivered event or identity claim.
export function decodeExplorer(rows: Chunk[] | null) {
  const invalid = "Incomplete event data. Refresh to try again.";
  if (!Array.isArray(rows)) return failed(invalid);
  const seen = new Set<string>();
  const owners = new Map<string, string | null>();
  const identified = new Set<string>();
  const events: LakeEvent[] = [];
  let limited = false;

  for (const row of rows) {
    if (!Array.isArray(row?.items) || typeof row.limited !== "boolean")
      return failed(invalid);
    limited ||= row.limited;
    for (const item of row.items) {
      if (!Array.isArray(item) || item.length !== 9) return failed(invalid);
      const [id, name, at, actor, anon, session, account, channel, plan] = item;
      if (
        typeof id !== "string" ||
        !id ||
        typeof name !== "string" ||
        !name ||
        typeof actor !== "string" ||
        !actor ||
        !Number.isSafeInteger(at) ||
        Math.abs(at) > 8.64e15 ||
        !optional(anon) ||
        !optional(session) ||
        !optional(account) ||
        !optional(channel) ||
        !optional(plan)
      )
        return failed(invalid);
      if (seen.has(id)) continue;
      seen.add(id);
      events.push({
        id,
        name,
        at,
        actor,
        person: actor,
        session,
        account,
        channel,
        plan,
      });
      if (name === "$identify" && anon && anon !== actor) {
        identified.add(actor);
        if (!owners.has(anon)) owners.set(anon, actor);
        else if (owners.get(anon) !== actor) owners.set(anon, null);
      }
    }
  }

  // As in model.ts, reject shared devices, chains and cycles. Only claims
  // inside this window are available when the limited flag is set.
  for (const e of events) {
    const owner = owners.get(e.actor);
    if (owner && !identified.has(e.actor) && !owners.has(owner))
      e.person = owner;
  }
  events.sort((a, b) => a.at - b.at);
  return { events, limited, error: null };
}

type Source = "demo" | "local" | "iceberg";
type WindowRow = {
  slug: string;
  metadata: { demo: boolean; iceberg?: boolean };
};
type Page<T> = { rows: T[]; has_more?: boolean; truncated_columns?: string[] };

function useSource() {
  const local = useQuery<WindowRow[]>(sql`
    SELECT slug,metadata FROM entities WHERE entity_type='lake-window'
      AND slug IN ('lake-today','lake-week','lake-month','lake-yesterday') LIMIT 4`);
  const settings = local.data?.find((r) => r.slug === "lake-month")?.metadata;
  const source: Source = settings?.iceberg
    ? "iceberg"
    : settings?.demo
      ? "demo"
      : "local";
  const error =
    local.error || local.truncated || local.truncatedColumns?.length
      ? "Could not verify the active data source. Try refreshing."
      : null;
  return { local, source, ready: Boolean(settings) && !error, error };
}

// Use Lobu's governed connection, never direct browser access to the reader.
// The structured tool returns the full page envelope, unlike a sql template.
function useReport<T>(
  name: "lake_windows" | "lake_recent" | "lake_options",
  enabled: boolean,
  person = "",
) {
  const report =
    name === "lake_recent" && /^[a-f0-9]{16}$/.test(person)
      ? "lake_person('" + person + "')"
      : name;
  const q = useQuery<Page<T>>(
    enabled
      ? tool("query_sql", {
          sql: "SELECT * FROM " + report,
          connection: "lake-iceberg",
          limit: 500,
        })
      : null,
  );
  const incomplete =
    q.truncated ||
    q.truncatedColumns?.length ||
    q.data?.has_more ||
    q.data?.truncated_columns?.length;
  const error =
    enabled &&
    (q.error || incomplete || (q.data && !Array.isArray(q.data.rows)))
      ? "Could not load the Iceberg report. Check the reader and refresh."
      : null;
  return { data: q.data?.rows, error, loading: q.loading, refetch: q.refetch };
}

export function useDashboardSource<T>() {
  const { local, source, ready, error } = useSource();
  const lake = source === "iceberg";
  const remote = useReport<WindowRow>("lake_windows", ready && lake);
  const q = lake ? remote : local;
  const data =
    ready && !q.error
      ? (q.data as { slug: string; metadata: T }[] | undefined)
      : undefined;
  return {
    source,
    data,
    error: error || (lake ? remote.error : null),
    loading: !ready ? local.loading : q.loading,
    refetch: () => {
      local.refetch();
      if (lake) remote.refetch();
    },
    truncated: local.truncated,
    truncatedColumns: local.truncatedColumns,
  };
}

type Choice = {
  name: string;
  plan: string[];
  channel: string[];
  limited: boolean;
};

export function useExplorer(optionsOnly = false, person = "") {
  const { local, source, ready, error } = useSource();
  const lake = source === "iceberg";
  const localEvents = useQuery<Chunk[]>(ready && !lake ? recent : null);
  const choicesOnly = lake && optionsOnly;
  const remote = useReport<Chunk>(
    "lake_recent",
    ready && lake && !optionsOnly,
    person,
  );
  const choices = useReport<Choice>("lake_options", ready && choicesOnly);
  const q = lake ? remote : localEvents;
  const truncated =
    !lake && (localEvents.truncated || !!localEvents.truncatedColumns?.length);
  const result = useMemo(() => {
    if (error) return failed(error);
    if (choicesOnly)
      return {
        events: [] as LakeEvent[],
        limited: !!choices.data?.[0]?.limited,
        error: choices.error,
      };
    if (q.error) return failed("Could not load events. Refresh to try again.");
    if (truncated)
      return failed("Lobu cut off the result. Refresh to try again.");
    if (!ready || q.data == null)
      return { events: [], limited: false, error: null };
    return decodeExplorer(q.data);
  }, [
    ready,
    error,
    q.data,
    q.error,
    truncated,
    choicesOnly,
    choices.data,
    choices.error,
  ]);
  return {
    ...result,
    source,
    options: choicesOnly ? choices.data : undefined,
    loading: !ready ? local.loading : choicesOnly ? choices.loading : q.loading,
    refetch: () => {
      local.refetch();
      if (choicesOnly) choices.refetch();
      else q.refetch();
    },
  };
}
