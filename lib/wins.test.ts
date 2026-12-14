import { test } from "node:test";
import assert from "node:assert/strict";
import { pendingWins, type WinsInput } from "@/lib/wins";
import type { TrainingSession } from "@/lib/types";

const LAUNCH = "2026-12-14";

const input = (over: Partial<WinsInput> = {}): WinsInput => ({
  launch: LAUNCH,
  today: "2027-01-20",
  hand: "R",
  sessions: [],
  weighIns: [],
  screens: [],
  inhibitors: [],
  marks: [],
  celebrateWeightGain: true,
  ...over,
});

let n = 0;
/** One mound session. Each list is the counted throws; the primer is added. */
const mound = (date: string, throws: Record<string, number[]>): TrainingSession => ({
  id: `s${++n}`,
  athleteId: "a1",
  type: "mound",
  date,
  notes: "",
  level: null,
  throws: Object.fromEntries(Object.entries(throws).map(([k, v]) => [k, [99, ...v]])),
});
const lines = (over: Partial<WinsInput>) => pendingWins(input(over)).map((w) => w.line);

test("a new top speed, with both numbers, mph and percent", () => {
  assert.deepEqual(lines({ sessions: [mound("2026-12-01", { m5: [84.2] }), mound("2026-12-20", { m5: [86] })] }), [
    "5 oz mound top speed: 84.2 to 86.0, up 1.8 mph (2.1%)",
  ]);
});

test("equalling the best, or a gain too small to show, is not a win", () => {
  const before = mound("2026-12-01", { m5: [84.2] });
  assert.deepEqual(lines({ sessions: [before, mound("2026-12-20", { m5: [84.2] })] }), []);
  assert.deepEqual(lines({ sessions: [before, mound("2026-12-20", { m5: [84.24] })] }), []);
  assert.equal(lines({ sessions: [before, mound("2026-12-20", { m5: [84.3] })] }).length, 1);
});

test("the first session with a ball is the starting point, not a win", () => {
  assert.deepEqual(lines({ sessions: [mound("2026-12-20", { m5: [90, 91, 92] })] }), []);
  assert.equal(
    lines({ sessions: [mound("2026-12-20", { m5: [84] }), mound("2026-12-27", { m5: [85] })] }).length,
    1,
    "the next one can beat it",
  );
});

test("history from before launch never counts, but sets the line to beat", () => {
  const rising = [mound("2026-11-01", { m5: [80] }), mound("2026-12-13", { m5: [85] })];
  assert.deepEqual(lines({ sessions: rising }), []);
  assert.deepEqual(lines({ sessions: [...rising, mound("2026-12-14", { m5: [85.5] })] }), [
    "5 oz mound top speed: 85.0 to 85.5, up 0.5 mph (0.6%)",
  ]);
});

test("the 80% primer never counts", () => {
  const primerOnly = { ...mound("2026-12-20", { m5: [80] }), throws: { m5: [110, 80] } };
  assert.deepEqual(lines({ sessions: [mound("2026-12-01", { m5: [84] }), primerOnly] }), []);
});

test("an average needs three counted throws with that ball", () => {
  const before = mound("2026-12-01", { m5: [84, 84, 84] });
  assert.deepEqual(lines({ sessions: [before, mound("2026-12-20", { m5: [84, 84] })] }), []);
  assert.deepEqual(lines({ sessions: [before, mound("2026-12-20", { m5: [84, 84], m5b: [84.0, 84.0] })] }), []);
  assert.deepEqual(lines({ sessions: [before, mound("2026-12-20", { m5: [83, 84], m5b: [86] })] }), [
    "5 oz mound top speed: 84.0 to 86.0, up 2.0 mph (2.4%)",
    "5 oz mound average: 84.0 to 84.3, up 0.3 mph (0.4%)",
  ]);
});

test("5 oz comes first, and mound and pulldown are kept apart", () => {
  const before = mound("2026-12-01", { m3: [90], m6: [80], m5: [84] });
  const after = mound("2026-12-20", { m3: [91], m6: [81], m5: [85] });
  assert.deepEqual(
    pendingWins(input({ sessions: [before, after] })).map((w) => w.metric),
    ["velo:mound:5:top", "velo:mound:6:top", "velo:mound:3:top"],
  );
  const pulldown: TrainingSession = { ...mound("2026-12-21", { m5: [1] }), type: "pulldown", throws: { p1: [70, 95] } };
  assert.equal(lines({ sessions: [before, pulldown] }).length, 0, "a first pulldown is a starting point");
});

test("after a send or a skip, the next win is measured from that number", () => {
  const sessions = [
    mound("2026-12-01", { m5: [84] }),
    mound("2026-12-20", { m5: [86] }),
    mound("2026-12-27", { m5: [87] }),
  ];
  assert.deepEqual(lines({ sessions, marks: [{ metric: "velo:mound:5:top", value: 86 }] }), [
    "5 oz mound top speed: 86.0 to 87.0, up 1.0 mph (1.2%)",
  ]);
  assert.deepEqual(lines({ sessions, marks: [{ metric: "velo:mound:5:top", value: 87 }] }), []);
});

test("a corrected typo disappears, and the win is dated when it happened", () => {
  const before = mound("2026-12-01", { m5: [84] });
  const typo = mound("2026-12-20", { m5: [96] });
  assert.equal(pendingWins(input({ sessions: [before, typo] }))[0].value, 96);
  assert.deepEqual(lines({ sessions: [before, { ...typo, throws: { m5: [99, 83] } }] }), []);
  const [win] = pendingWins(input({ sessions: [before, typo, mound("2026-12-27", { m5: [96] })] }));
  assert.equal(win.date, "2026-12-20");
});
