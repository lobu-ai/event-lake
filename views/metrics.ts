import type { LakeEvent } from "./source.ts";

// Inputs arrive in chronological order, with timestamps in Unix milliseconds.
const DAY = 86_400_000;
const utcDay = (at: number) => Math.floor(at / DAY);
const date = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

export function funnel(
  events: LakeEvent[],
  steps: string[],
  conversionDays: number,
) {
  const limit = conversionDays === 0 ? Infinity : conversionDays * DAY;
  const people = steps.map(() => [] as string[]);
  // For each completed prefix keep the newest successful start. It has the
  // most time left for the next step. A retry never resets a longer prefix.
  type Progress = { at: number; before: number[]; best: number[] };
  const progress = new Map<string, Progress>();
  for (const { name, person, at } of events) {
    if (!steps.includes(name)) continue;
    let state = progress.get(person);
    if (!state) {
      state = { at, before: [], best: [] };
      progress.set(person, state);
    } else if (state.at !== at) {
      // All events tied at one instant read the same earlier progress.
      state.before = state.best.slice();
      state.at = at;
    }
    for (let i = 0; i < steps.length; i++) {
      if (name !== steps[i]) continue;
      const start = i === 0 ? at : state.before[i - 1];
      if (start === undefined || at - start > limit) continue;
      if (state.best[i] === undefined) people[i].push(person);
      state.best[i] = start;
    }
  }
  return { counts: people.map((p) => p.length), people };
}

export const offsets = [1, 2, 3, 4, 5, 6, 7, 14];

export function retention(
  events: LakeEvent[],
  first: string,
  returning: string,
  start: number,
  end: number,
) {
  const joined = new Map<string, number | null>();
  const cohorts = new Map<number, { size: number; returns: Set<string>[] }>();
  for (const { name, person, at } of events) {
    if (at > end) break;
    const day = utcDay(at);
    if (name === first && !joined.has(person)) {
      // Remember earlier signups so retries cannot enter the selected cohort.
      joined.set(person, at < start ? null : day);
      if (at >= start) {
        const cohort = cohorts.get(day) ?? {
          size: 0,
          returns: offsets.map(() => new Set<string>()),
        };
        cohort.size++;
        cohorts.set(day, cohort);
      }
    }
    const origin = joined.get(person);
    if (name !== returning || origin == null) continue;
    const column = offsets.indexOf(day - origin);
    if (column >= 0) cohorts.get(origin)!.returns[column].add(person);
  }
  const incomplete = utcDay(end + 1);
  return Array.from(cohorts, ([day, cohort]) => ({
    day: date(day),
    size: cohort.size,
    values: offsets.map((n, i) =>
      day + n < incomplete ? cohort.returns[i].size : null,
    ),
  }));
}

export function paths(events: LakeEvent[], startEvent: string) {
  const sessions = new Map<string, string[]>();
  for (const { name, person, session } of events) {
    if (!session?.trim() || name === "$identify") continue;
    const key = JSON.stringify([person, session]);
    const path = sessions.get(key);
    if (!path) {
      if (name === startEvent) sessions.set(key, [name]);
    } else if (path.length < 4) {
      path.push(name);
    }
  }
  const counts = new Map<string, { steps: string[]; count: number }>();
  for (const steps of sessions.values()) {
    const key = JSON.stringify(steps);
    const path = counts.get(key);
    if (path) path.count++;
    else counts.set(key, { steps, count: 1 });
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);
}

export function stickiness(events: LakeEvent[], event: string) {
  const active = new Map<string, Set<number>>();
  for (const { name, person, at } of events) {
    if (event && name !== event) continue;
    const days = active.get(person) ?? new Set<number>();
    days.add(utcDay(at));
    active.set(person, days);
  }
  const histogram = new Map<number, number>();
  for (const { size } of active.values()) {
    histogram.set(size, (histogram.get(size) ?? 0) + 1);
  }
  return Array.from(histogram, ([days, people]) => ({ days, people })).sort(
    (a, b) => a.days - b.days,
  );
}

export function lifecycle(
  events: LakeEvent[],
  event: string,
  start: number,
  end: number,
) {
  const first = utcDay(start);
  const rows = Array.from({ length: utcDay(end) - first + 1 }, (_, i) => ({
    day: date(first + i),
    fresh: 0,
    returning: 0,
    resurrected: 0,
    dormant: 0,
  }));
  const last = new Map<string, number>();
  let previousActive = 0;
  for (const { name, person, at } of events) {
    if (at > end) break;
    if (event && name !== event) continue;
    const day = utcDay(at);
    const previous = last.get(person);
    if (previous === day) continue;
    last.set(person, day);
    if (day === first - 1) previousActive++;
    const row = rows[day - first];
    if (!row) continue;
    if (previous === undefined) row.fresh++;
    else if (previous === day - 1) row.returning++;
    else row.resurrected++;
  }
  for (const row of rows) {
    row.dormant = previousActive - row.returning;
    previousActive = row.fresh + row.returning + row.resurrected;
  }
  return rows;
}
