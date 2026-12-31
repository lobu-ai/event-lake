import assert from "node:assert/strict";
import test from "node:test";
import IcebergReports from "./connectors/iceberg.connector.ts";
const connector = new IcebergReports();
const query = (sql, options = {}) =>
  connector.query({
    query: sql,
    config: {
      ICEBERG_QUERY_TOKEN: "local-fixture",
      ICEBERG_QUERY_PORT: "8791",
    },
    ...options,
  });

test("only named reports reach the loopback reader", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, "http://127.0.0.1:8791/v1/reports");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Authorization, "Bearer local-fixture");
    calls.push(JSON.parse(opts.body));
    return Response.json({ rows: [{ value: 42 }], total: 3 });
  });
  const page = await query("SELECT * FROM lake_daily;", {
    limit: 1,
    offset: 2,
  });
  assert.equal(page.rows[0].value, 42);
  await query("select * from lake_insight('7b7d')", { limit: 1 });
  assert.deepEqual(calls, [
    { report: "lake_daily", offset: 2, limit: 1 },
    { report: "lake_insight", offset: 0, limit: 1, input: "7b7d" },
  ]);
});

test("automation query ceiling is compatible with bounded reader pages", async (t) => {
  const windows = ["today", "week", "month", "yesterday"].map((key) => ({
    slug: "lake-" + key,
  }));
  const fetch = t.mock.method(globalThis, "fetch", async (_, options) => {
    assert.deepEqual(JSON.parse(options.body), {
      report: "lake_windows",
      offset: 0,
      limit: 500,
    });
    return Response.json({ rows: windows, total: 4 });
  });
  assert.deepEqual(await query("SELECT * FROM lake_windows", { limit: 5000 }), {
    rows: windows,
    total: 4,
  });
  fetch.mock.mockImplementation(async () =>
    Response.json({
      rows: Array.from({ length: 500 }, (_, i) => ({ i })),
      total: 703,
    }),
  );
  const page = await query("SELECT * FROM lake_daily", { limit: 5000 });
  assert.equal(page.rows.length, 500);
  assert.equal(page.total, 703);
});

test("invalid bounds, unsupported filters and arbitrary SQL fail before fetch", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("Unexpected fetch"),
  );
  for (const sql of [
    "DELETE FROM events",
    "SELECT * FROM a; SELECT * FROM b",
    "SELECT * FROM a('0g')",
    "SELECT * FROM a('aaa')",
    "SELECT count(*) FROM a",
  ]) {
    await assert.rejects(query(sql));
  }
  for (const opts of [
    { limit: 5001 },
    { limit: 500.5 },
    { limit: 0 },
    { offset: -1 },
    { sort: { column: "label", order: "asc" } },
    { selection: { search: "test" } },
    { config: { ICEBERG_QUERY_PORT: "not-a-port" } },
  ]) {
    await assert.rejects(query("SELECT * FROM a", opts));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("never accept incomplete pages or forward provider error bodies", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ rows: [], total: 1 }),
  );
  await assert.rejects(query("SELECT * FROM a"), /Invalid Iceberg/);
  fetch.mock.mockImplementation(
    async () => new Response("sensitive", { status: 503 }),
  );
  await assert.rejects(
    query("SELECT * FROM a"),
    (e) => e.message.includes("503") && !e.message.includes("sensitive"),
  );
});
