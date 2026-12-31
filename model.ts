import { defineEntityType } from "@lobu/cli/config";

// One webhook may deliver many events. A retry can split or combine batches,
// so keep the first appearance of each event even across distinct deliveries.
const resolved = `
WITH captured AS (
  SELECT DISTINCT ON (i.item->>'id')
    i.item->>'id' AS id,
    i.item->>'name' AS name,
    (i.item->>'at_ms')::bigint AS at_ms,
    i.item->>'actor' AS actor,
    i.item->>'account' AS account,
    i.item->>'session' AS session,
    i.item->>'channel' AS channel, i.item->>'plan' AS plan,
    i.item->>'anon' AS anon
  FROM events e
  CROSS JOIN LATERAL jsonb_array_elements(e.payload_data->'items')
    WITH ORDINALITY AS i(item, position)
  WHERE e.connector_key = 'webhook:lake-input'
    AND e.semantic_type = 'product_event_batch'
  ORDER BY i.item->>'id', e.id, i.position
), links AS (
  SELECT DISTINCT c.anon, c.actor
  FROM captured c
  WHERE c.name = '$identify' AND c.anon IS NOT NULL AND c.anon <> c.actor
), owners AS (
  SELECT l.anon, min(l.actor) AS actor
  FROM links l GROUP BY l.anon HAVING count(*) = 1
), safe_links AS (
  SELECT o.anon, o.actor FROM owners o
  WHERE o.anon NOT IN (SELECT l.actor FROM links l)
    AND o.actor NOT IN (SELECT l.anon FROM links l)
), resolved AS (
  SELECT c.id, c.name, c.at_ms, c.actor, coalesce(l.actor, c.actor) AS person,
         c.account, c.session, c.channel, c.plan
  FROM captured c LEFT JOIN safe_links l ON c.actor = l.anon
)`;

// Match store.py. Ambiguous links, chains and cycles never merge people.
// Apply a reporting window outside this query so later links can resolve earlier events.
export const productEventsSql = `${resolved}
SELECT r.id, r.name, r.at_ms, r.actor, r.person, r.account, r.session, r.channel, r.plan FROM resolved r`;

const totals =
  "count(*) AS events, min(r.at_ms) AS first_ms, max(r.at_ms) AS last_ms";

export const productModel = [
  defineEntityType({
    key: "product-event",
    name: "Product event",
    description:
      "One row per event ID, with the original actor and resolved person.",
    backing: { sql: productEventsSql },
  }),
  defineEntityType({
    key: "product-user",
    name: "Product user",
    description: "One row per resolved person, including anonymous visitors.",
    backing: {
      sql: `${resolved}
SELECT r.person, count(DISTINCT r.account) AS accounts,
       count(DISTINCT r.session) AS sessions, ${totals}
FROM resolved r GROUP BY r.person`,
    },
  }),
  defineEntityType({
    key: "product-account",
    name: "Product account",
    description: "Events carrying an account ID, grouped by account.",
    backing: {
      sql: `${resolved}
SELECT r.account, count(DISTINCT r.person) AS people,
       count(DISTINCT (r.person, r.session)) FILTER (WHERE r.session IS NOT NULL) AS sessions,
       ${totals}
FROM resolved r WHERE r.account IS NOT NULL GROUP BY r.account`,
    },
  }),
  defineEntityType({
    key: "product-session",
    name: "Product session",
    description: "One row per resolved person and explicit session ID.",
    backing: {
      sql: `${resolved}
SELECT r.person, r.session, ${totals}
FROM resolved r WHERE r.session IS NOT NULL GROUP BY r.person, r.session`,
    },
  }),
];
