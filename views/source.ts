import { sql, useQuery } from "@lobu/views";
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

export function useExplorer() {
  const q = useQuery<Chunk[]>(recent);
  const truncated = q.truncated || !!q.truncatedColumns?.length;
  const result = useMemo(() => {
    if (q.error) return failed("Could not load events. Refresh to try again.");
    if (truncated)
      return failed("Lobu cut off the result. Refresh to try again.");
    if (q.loading && q.data == null)
      return { events: [], limited: false, error: null };
    return decodeExplorer(q.data);
  }, [q.data, q.error, q.loading, truncated]);
  return { ...result, loading: q.loading, refetch: q.refetch };
}
