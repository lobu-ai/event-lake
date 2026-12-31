import { tool, useQuery } from "@lobu/views";
import type { Cohort } from "./charts.tsx";
import type { lifecycle, paths, stickiness } from "./metrics.ts";

export type Insight = {
  matched: number;
  seriesCount?: number;
  trends?: {
    label: string;
    values: number[];
    total: number;
    people: string[];
    users: number;
  }[];
  funnel?: {
    counts: number[];
    groups: { label: string; counts: number[] }[];
    drops: string[][];
  };
  cohorts?: Cohort[];
  paths?: ReturnType<typeof paths>;
  stickiness?: ReturnType<typeof stickiness>;
  lifecycle?: ReturnType<typeof lifecycle>;
};

type Page = {
  rows: { data: Insight }[];
  has_more?: boolean;
  truncated_columns?: string[];
};
const keys: Record<string, keyof Insight> = {
  Trends: "trends",
  Funnels: "funnel",
  Retention: "cohorts",
  "User paths": "paths",
  Stickiness: "stickiness",
  Lifecycle: "lifecycle",
};

export function useInsight(
  source: string,
  cfg: {
    kind: string;
    steps: string[];
    sequence: string;
    chart: string;
    [key: string]: string | string[];
  },
) {
  // Keep user-defined event names out of SQL syntax. The connector accepts a
  // single, bounded hex payload, validated again by the report process.
  const { sequence, chart, ...input } = cfg;
  const enabled = source === "iceberg";
  const encoded = enabled
    ? Array.from(new TextEncoder().encode(JSON.stringify(input)), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("")
    : "";
  const request = "SELECT * FROM lake_insight('" + encoded + "')";
  const q = useQuery<Page & { sql?: string }>(
    enabled
      ? tool("query_sql", {
          connection: "lake-iceberg",
          sql: request,
          limit: 1,
        })
      : null,
  );
  const row = q.data?.rows?.[0];
  const wrong = q.data?.sql && q.data.sql !== request;
  const bad =
    q.error ||
    q.data?.has_more ||
    q.data?.truncated_columns?.length ||
    q.truncated ||
    (q.data && !wrong && (!row?.data || !(keys[cfg.kind] in row.data)));
  const data = (enabled && !bad && !wrong && !q.loading && row?.data) || null;
  return {
    data,
    error:
      enabled && bad
        ? "Cannot load this Iceberg insight. Check the reader and filters."
        : null,
    loading: enabled && !bad && !data,
    refetch: q.refetch,
  };
}
