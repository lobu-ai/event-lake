import test from "node:test";
import assert from "node:assert/strict";
import { decodeExplorer } from "./views/source.ts";

function event(id, actor, at, anon = null) {
  return [
    id,
    anon ? "$identify" : "signup",
    at,
    actor,
    anon,
    null,
    null,
    null,
    null,
  ];
}

test("first delivery wins before chronological sorting and identity resolution", () => {
  const initial = [
    "a",
    "signup",
    10,
    "device",
    null,
    "s",
    "team",
    "search",
    "trial",
  ];
  const result = decodeExplorer([
    { limited: false, items: [event("b", "person", 20, "device"), initial] },
    {
      limited: false,
      items: [
        event("b", "other", 1, "device"),
        event("c", "person", 30, "device"),
      ],
    },
  ]);
  assert.equal(result.error, null);
  assert.equal(result.limited, false);
  assert.deepEqual(
    result.events.map((e) => e.id),
    ["a", "b", "c"],
  );
  assert.deepEqual(result.events[0], {
    id: "a",
    name: "signup",
    at: 10,
    actor: "device",
    person: "person",
    session: "s",
    account: "team",
    channel: "search",
    plan: "trial",
  });
});

test("conflicts, chains, cycles and non-identify events cannot link people", () => {
  const items = [
    event("1", "shared", 1),
    event("2", "first", 2, "shared"),
    event("3", "second", 3, "shared"),
    event("4", "start", 4),
    event("5", "middle", 5, "start"),
    event("6", "end", 6, "middle"),
    event("7", "left", 7, "right"),
    event("8", "right", 8, "left"),
    event("9", "browser", 9),
    ["10", "signup", 10, "user", "browser", null, null, null, null],
  ];
  const result = decodeExplorer([{ limited: true, items }]);
  assert.equal(result.limited, true);
  assert.equal(result.events.length, items.length);
  for (const row of result.events) assert.equal(row.person, row.actor);
});

test("malformed or truncated data cannot surface as a partial success", () => {
  const valid = { limited: false, items: [event("a", "browser", 1)] };
  for (const items of [
    { _truncated: true },
    [["missing fields"]],
    [event("b", "user", null)],
  ]) {
    const result = decodeExplorer([valid, { limited: false, items }]);
    assert.ok(result.error);
    assert.deepEqual(result.events, []);
  }
  assert.ok(decodeExplorer(null).error);
  assert.deepEqual(decodeExplorer([]), {
    events: [],
    limited: false,
    error: null,
  });
});
