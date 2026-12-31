import {
  ConnectorRuntime,
  type QueryContext,
  type QueryResult,
} from "@lobu/connector-sdk";

/**
 * An Iceberg report is a read-only relation registered by the operator.
 * Send its name and page bounds to the DuckDB process. Never forward SQL,
 * catalog addresses or cloud credentials from an agent or a browser.
 */
export default class IcebergReports extends ConnectorRuntime {
  readonly definition = {
    key: "iceberg-reports",
    name: "Iceberg reports",
    description:
      "Read named Iceberg reports through a local DuckDB reader. Use SELECT * FROM report_name.",
    version: "1.0.0",
    authSchema: {
      methods: [
        {
          type: "env_keys" as const,
          scope: "connection" as const,
          required: true,
          fields: [
            {
              key: "ICEBERG_QUERY_TOKEN",
              label: "Reader token",
              required: true,
              secret: true,
            },
            {
              key: "ICEBERG_QUERY_PORT",
              label: "Loopback reader port",
              required: true,
              secret: false,
            },
          ],
        },
      ],
    },
    feeds: {},
  };

  async query(ctx: QueryContext): Promise<QueryResult> {
    const match =
      /^\s*select\s+\*\s+from\s+([a-z][a-z0-9_]{0,62})(?:\('([a-f0-9]{2,8192})'\))?\s*;?\s*$/i.exec(
        ctx.query,
      );
    if (
      !match ||
      (match[2] && match[2].length % 2 !== 0) ||
      ctx.sort ||
      ctx.exactMatch ||
      ctx.selection?.search ||
      ctx.selection?.filters?.length
    ) {
      throw new Error(
        "Use SELECT * FROM report_name, with pagination via limit and offset.",
      );
    }
    const { ICEBERG_QUERY_TOKEN: token, ICEBERG_QUERY_PORT: port } = ctx.config;
    if (
      typeof token !== "string" ||
      !token ||
      !/^\d{4,5}$/.test(String(port)) ||
      Number(port) < 1024 ||
      Number(port) > 65535
    )
      throw new Error("Configure the reader token and port.");
    const requested = ctx.limit ?? 100;
    const offset = ctx.offset ?? 0;
    if (
      !Number.isSafeInteger(requested) ||
      requested < 1 ||
      requested > 5000 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw new Error("Invalid report page");
    // Lobu 29.4 passes a 5,000-row ceiling to reaction client.query().
    // The reader accepts 500 rows per page. Keep its exact total so the SDK
    // can reject any incomplete result instead of treating it as complete.
    const limit = Math.min(requested, 500);
    const response = await fetch("http://127.0.0.1:" + port + "/v1/reports", {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      body: JSON.stringify({
        report: match[1].toLowerCase(),
        input: match[2],
        offset,
        limit,
      }),
    });
    if (!response.ok)
      throw new Error(
        "Iceberg reader unavailable or report refused (" +
          response.status +
          ")",
      );
    const result = (await response.json()) as QueryResult;
    if (
      !Array.isArray(result?.rows) ||
      result.rows.length > limit ||
      result.rows.some(
        (row) => row === null || Array.isArray(row) || typeof row !== "object",
      ) ||
      typeof result.total !== "number" ||
      !Number.isSafeInteger(result.total) ||
      result.total < 0 ||
      result.rows.length !== Math.min(limit, Math.max(0, result.total - offset))
    )
      throw new Error("Invalid Iceberg report response");
    return { rows: result.rows, total: result.total };
  }
}
