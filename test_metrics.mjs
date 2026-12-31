import assert from "node:assert/strict";
import test from "node:test";
import {
  funnel,
  lifecycle,
  offsets,
  paths,
  retention,
  stickiness,
} from "./views/metrics.ts";

const DAY = 86_400_000;
const zero = Date.UTC(2024, 1, 28);
let serial = 0;
function hit(person, name, elapsed, session = null) {
  return {
    id: String(++serial),
    name,
    at: zero + elapsed,
    actor: person,
    person,
    session,
    account: null,
    channel: null,
    plan: null,
  };
}

test("funnels keep the best retry and include the exact elapsed deadline", () => {
  const events = [
    hit("early", "pay", -1),
    hit("early", "visit", 0),
    hit("late", "visit", 0),
    hit("early", "trial", 1),
    hit("late", "trial", 2),
    hit("early", "visit", DAY),
    hit("late", "pay", DAY + 1),
    hit("early", "trial", DAY + 2),
    hit("early", "pay", 2 * DAY),
    hit("early", "pay", 2 * DAY + 1),
  ];
  const steps = ["visit", "trial", "pay"];
  assert.deepEqual(funnel(events, steps, 1), {
    counts: [2, 2, 1],
    people: [["early", "late"], ["early", "late"], ["early"]],
  });
  assert.deepEqual(funnel(events, steps, 0).counts, [2, 2, 2]);
  assert.deepEqual(funnel([], steps, 0).counts, [0, 0, 0]);
});

test("tied timestamps cannot advance steps, including repeated step names", () => {
  const steps = ["open", "open", "save"];
  const events = [
    hit("a", "open", 0),
    hit("a", "open", 0),
    hit("a", "open", 1),
    hit("a", "save", 1),
  ];
  assert.deepEqual(funnel(events, steps, 0).counts, [1, 1, 0]);
  // A retry at the same instant as save cannot erase the prior valid prefix.
  events.push(hit("a", "open", 2), hit("a", "save", 2));
  assert.deepEqual(funnel(events, steps, 0).counts, [1, 1, 1]);
});

test("retention uses first-ever enrollment and distinct returns on complete UTC days", () => {
  assert.deepEqual(offsets, [1, 2, 3, 4, 5, 6, 7, 14]);
  const events = [
    hit("old", "join", -1),
    hit("old", "join", 0),
    hit("a", "join", 0),
    hit("b", "join", DAY - 1),
    hit("b", "run", DAY),
    hit("old", "run", DAY),
    hit("b", "run", 2 * DAY - 1),
    hit("a", "join", 2 * DAY),
    hit("a", "run", 7 * DAY),
    hit("b", "run", 7 * DAY + 1),
    hit("a", "run", 14 * DAY),
    hit("later", "join", 15 * DAY),
  ];
  const cohorts = (until) =>
    retention(events, "join", "run", zero, zero + until);
  assert.deepEqual(cohorts(8 * DAY - 2), [
    {
      day: "2024-02-28",
      size: 2,
      values: [1, 0, 0, 0, 0, 0, null, null],
    },
  ]);
  assert.deepEqual(cohorts(8 * DAY - 1)[0].values, [1, 0, 0, 0, 0, 0, 2, null]);
  assert.deepEqual(cohorts(15 * DAY - 1)[0].values, [1, 0, 0, 0, 0, 0, 2, 1]);
});

test("paths start once per explicit person-session pair and skip identify", () => {
  const events = [
    hit("a", "open", 0),
    hit("a", "open", 1, " "),
    hit("a", "other", 2, "s"),
    hit("a", "open", 3, "s"),
    hit("b", "open", 4, "s"),
    hit("a", "$identify", 5, "s"),
    hit("a", "click", 6, "s"),
    hit("a", "open", 7, "s"),
    hit("a", "open", 8, "t"),
    hit("a", "save", 9, "s"),
    hit("a", "ignore", 10, "s"),
  ];
  assert.deepEqual(paths(events, "open"), [
    { steps: ["open"], count: 2 },
    { steps: ["open", "click", "open", "save"], count: 1 },
  ]);
  const many = Array.from({ length: 14 }, (_, i) => [
    hit("a", "open", 2 * i, String(i)),
    hit("a", String(i), 2 * i + 1, String(i)),
  ]).flat();
  assert.equal(paths(many, "open").length, 12);
});

test("stickiness counts distinct active UTC dates with and without event filters", () => {
  const events = [
    hit("a", "hit", 0),
    hit("a", "hit", DAY - 1),
    hit("a", "hit", DAY),
    hit("b", "hit", DAY),
    hit("b", "other", 2 * DAY),
  ];
  assert.deepEqual(stickiness(events, "hit"), [
    { days: 1, people: 1 },
    { days: 2, people: 1 },
  ]);
  assert.deepEqual(stickiness(events, ""), [{ days: 2, people: 2 }]);
});

test("lifecycle distinguishes prior-day, older and first-time activity across gaps", () => {
  const events = [
    hit("a", "hit", -2 * DAY),
    hit("b", "hit", -DAY),
    hit("c", "hit", -1),
    hit("d", "other", -1),
    hit("a", "hit", 0),
    hit("a", "hit", 0),
    hit("c", "hit", 1),
    hit("d", "hit", DAY - 1),
    hit("a", "hit", 2 * DAY),
    hit("e", "hit", 2 * DAY + 1),
  ];
  assert.deepEqual(lifecycle(events, "hit", zero, zero + 2 * DAY), [
    { day: "2024-02-28", fresh: 1, returning: 1, resurrected: 1, dormant: 1 },
    { day: "2024-02-29", fresh: 0, returning: 0, resurrected: 0, dormant: 3 },
    { day: "2024-03-01", fresh: 0, returning: 0, resurrected: 1, dormant: 0 },
  ]);
  assert.deepEqual(lifecycle(events, "", zero, zero + DAY - 1), [
    { day: "2024-02-28", fresh: 0, returning: 2, resurrected: 1, dormant: 1 },
  ]);
});
