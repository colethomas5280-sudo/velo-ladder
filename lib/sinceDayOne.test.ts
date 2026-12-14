import { test } from "node:test";
import assert from "node:assert/strict";
import { sinceDayOne } from "@/lib/sinceDayOne";
import { fillNormal } from "@/lib/screen";
import type { TrainingSession } from "@/lib/types";

const session = (id: string, date: string, m5: number[]): TrainingSession => ({
  id, athleteId: "a1", type: "mound", date, notes: "", level: null, throws: { m5: [99, ...m5] },
});
const base = {
  today: "2027-01-20", hand: "R" as const,
  sessions: [], weighIns: [], screens: [], inhibitors: [], checkins: 0,
};

test("velocity shows where they started and the best they reached, not the latest", () => {
  const out = sinceDayOne({
    ...base,
    sessions: [
      session("c", "2026-12-20", [80, 80, 80]),
      session("a", "2026-09-01", [84]),
      session("b", "2026-10-01", [88, 86, 87]),
    ],
  });
  assert.deepEqual(out.velocity, [
    { tracker: "mound", oz: 5, startTop: 84, bestTop: 88, startAvg: 87, bestAvg: 87 },
  ]);
  assert.equal(out.sessions, 3);
});

test("an athlete with nothing logged gets empty figures, not zeros", () => {
  assert.deepEqual(sinceDayOne(base), {
    velocity: [], weight: null, cleared: [], inhibitorsCleared: [], sessions: 0, checkins: 0,
  });
});

test("weight, movement and inhibitors count from the first record, launch or not", () => {
  const on = (lb: number, ...dates: string[]) => dates.map((date) => ({ date, lb }));
  const clean = fillNormal({});
  const out = sinceDayOne({
    ...base,
    weighIns: [...on(150, "2026-10-05", "2026-10-06", "2026-10-07"), ...on(162, "2027-01-11", "2027-01-12", "2027-01-13")],
    screens: [
      { date: "2026-09-01", results: { ...clean, "shoulder-90-90.external-rotation:R": "less" } },
      { date: "2026-10-01", results: clean },
    ],
    inhibitors: [{ date: "2026-09-01", flaws: { sway: true } }, { date: "2026-10-01", flaws: {} }],
    checkins: 6,
  });
  assert.deepEqual(out.weight, { start: 150, now: 162 });
  assert.deepEqual(out.cleared, ["Shoulder 90/90"]);
  assert.deepEqual(out.inhibitorsCleared, ["Sway"]);
  assert.equal(out.checkins, 6);
});

test("the best of the first day is where they started, whatever order it was entered in", () => {
  const sessions = [session("b", "2026-09-01", [80, 80, 80]), session("a", "2026-09-01", [82, 82, 82])];
  for (const order of [sessions, [sessions[1], sessions[0]]]) {
    const [row] = sinceDayOne({ ...base, sessions: order }).velocity;
    assert.deepEqual([row.startTop, row.startAvg], [82, 82]);
  }
});
