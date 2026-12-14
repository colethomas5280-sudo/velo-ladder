import { test } from "node:test";
import assert from "node:assert/strict";
import { clearedInhibitors, clearedTests, currentWeight, lastSunday, pendingWins, startingWeight, type WinsInput } from "@/lib/wins";
import type { TrainingSession } from "@/lib/types";
import { fillNormal, PAINFUL } from "@/lib/screen";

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

/* ---------------- body weight ---------------- */

const on = (lb: number, ...dates: string[]) => dates.map((date) => ({ date, lb }));
// Three weigh-ins in November set the start at 150.
const START = on(150, "2026-11-02", "2026-11-04", "2026-11-06");
// 2027-01-20 is a Wednesday, so the last full week is Jan 11 to 17.
const lastWeek = (lb: number) => on(lb, "2027-01-11", "2027-01-13", "2027-01-17");

test("the last full week runs Monday to Sunday", () => {
  assert.equal(lastSunday("2027-01-20"), "2027-01-17");
  assert.equal(lastSunday("2027-01-18"), "2027-01-17", "Monday");
  assert.equal(lastSunday("2027-01-17"), "2027-01-10", "Sunday is not over yet");
});

test("starting weight is the first 14 days holding three weigh-ins", () => {
  assert.equal(startingWeight(on(150, "2026-10-01", "2026-10-20")), null);
  const late = [...on(200, "2026-10-01"), ...on(150, "2026-11-02", "2026-11-09", "2026-11-15")];
  assert.equal(startingWeight(late), 150, "the lone October weigh-in starts no window");
  assert.equal(startingWeight(on(150, "2026-11-01", "2026-11-07", "2026-11-15")), null, "day 15 is outside");
});

test("each further 5 lb over the start is a win", () => {
  assert.deepEqual(lines({ weighIns: [...START, ...lastWeek(155)] }), [
    "Body weight up 5 lb: 150.0 to 155.0 lb",
  ]);
  assert.deepEqual(lines({ weighIns: [...START, ...lastWeek(154.9)] }), []);
  assert.equal(pendingWins(input({ weighIns: [...START, ...lastWeek(166)] }))[0].value, 15);
});

test("a week with fewer than three weigh-ins is not judged", () => {
  const thin = on(160, "2027-01-11", "2027-01-13");
  assert.deepEqual(lines({ weighIns: [...START, ...thin] }), []);
  assert.equal(currentWeight([...START, ...thin], "2027-01-20"), 150, "the last judged week stands");
});

test("a milestone is announced once, even after a dip", () => {
  const weighIns = [...START, ...lastWeek(156)];
  assert.deepEqual(lines({ weighIns, marks: [{ metric: "weight", value: 5 }] }), []);
  assert.deepEqual(lines({ weighIns, marks: [{ metric: "weight", value: 10 }] }), []);
});

test("milestones reached before launch are never announced", () => {
  const before = on(156, "2026-11-30", "2026-12-02", "2026-12-04");
  assert.deepEqual(lines({ weighIns: [...START, ...before, ...lastWeek(157)] }), []);
  assert.equal(pendingWins(input({ weighIns: [...START, ...before, ...lastWeek(161)] }))[0].value, 10);
});

test("switched off means no weight win, and switched on offers only the highest", () => {
  const weighIns = [...START, ...lastWeek(166)];
  assert.deepEqual(lines({ weighIns, celebrateWeightGain: false }), []);
  assert.equal(lines({ weighIns }).length, 1);
});

/* ---------------- screens ---------------- */

const CLEAN = fillNormal({});
const screen = (date: string, over: Record<string, string> = {}) => ({ date, results: { ...CLEAN, ...over } });
const only = (date: string, results: Record<string, string>) => ({ date, results });
const L = "shoulder-90-90.external-rotation:L";
const R = "shoulder-90-90.external-rotation:R";
const cleared = (screens: { date: string; results: Record<string, string> }[], hand: "R" | "L" | "" = "R") =>
  clearedTests(screens, hand).map((c) => `${c.key} ${c.date}`);

test("a test with a deviation that is now clean is cleared", () => {
  const screens = [screen("2026-12-01", { [R]: "less" }), screen("2026-12-20")];
  assert.deepEqual(cleared(screens), ["shoulder-90-90 2026-12-20"]);
  assert.deepEqual(lines({ screens }), ["Shoulder 90/90 cleared on the movement screen"]);
});

test("a reading left blank does not count as re-checked", () => {
  const before = screen("2026-12-01", { [R]: "less" });
  assert.deepEqual(cleared([before, only("2026-12-20", { [L]: "greater" })]), []);
  const later = only("2026-12-27", { [R]: "greater" });
  assert.deepEqual(cleared([before, only("2026-12-20", {}), later]), ["shoulder-90-90 2026-12-27"]);
});

test("pain is never a pass, on either arm", () => {
  const before = screen("2026-12-01", { [R]: "less" });
  assert.deepEqual(cleared([before, screen("2026-12-20", { [L]: PAINFUL })]), []);
  assert.deepEqual(cleared([before, screen("2026-12-20", { [R]: PAINFUL })]), []);
});

test("on the arm tests only the throwing arm counts", () => {
  const screens = [screen("2026-12-01", { [R]: "less", [L]: "less" }), screen("2026-12-20", { [L]: "less" })];
  assert.deepEqual(cleared(screens, "R"), ["shoulder-90-90 2026-12-20"]);
  assert.deepEqual(cleared(screens, "L"), []);
  assert.deepEqual(cleared(screens, ""), [], "hand unknown: both count");
});

test("still clean at a later screen keeps the date; a relapse takes it away", () => {
  const screens = [screen("2026-12-01", { [R]: "less" }), screen("2026-12-20"), screen("2027-01-05")];
  assert.deepEqual(cleared(screens), ["shoulder-90-90 2026-12-20"]);
  assert.deepEqual(cleared([...screens, screen("2027-01-12", { [R]: "equal" })]), []);
});

test("cleared before launch, or already sent, is not offered", () => {
  const old = [screen("2026-11-01", { [R]: "less" }), screen("2026-12-01")];
  assert.deepEqual(lines({ screens: old }), []);
  const fresh = [screen("2026-12-01", { [R]: "less" }), screen("2026-12-20")];
  assert.deepEqual(
    lines({ screens: fresh, marks: [{ metric: "screen:shoulder-90-90:2026-12-20", value: 1 }] }),
    [],
  );
});

test("a Pitching Inhibitor is cleared when the last assessment no longer marks it", () => {
  const marked = { date: "2026-12-01", flaws: { sway: true } };
  const clean = { date: "2026-12-20", flaws: {} };
  assert.deepEqual(clearedInhibitors([clean, marked]).map((c) => c.key), ["sway"]);
  assert.deepEqual(lines({ inhibitors: [marked, clean] }), ["Pitching Inhibitor cleared: Sway"]);
  assert.deepEqual(clearedInhibitors([marked, clean, { date: "2027-01-05", flaws: { sway: true } }]), []);
});

/* ---------------- never twice, never from before launch ---------------- */

test("a clearance already sent is not offered again when records are backdated or re-dated", () => {
  const marked = { date: "2026-12-01", flaws: { sway: true } };
  const sent = [{ metric: "inhibitor:sway:2026-12-20", value: 1 }];
  const clean = (date: string) => ({ date, flaws: {} as Record<string, boolean> });
  const backdated = [marked, clean("2026-12-18"), clean("2026-12-20")];
  assert.deepEqual(lines({ inhibitors: backdated, marks: sent }), []);
  assert.deepEqual(lines({ inhibitors: [marked, clean("2026-12-22")], marks: sent }), []);

  const screens = [screen("2026-12-01", { [R]: "less" }), screen("2026-12-18"), screen("2026-12-20")];
  assert.deepEqual(lines({ screens, marks: [{ metric: "screen:shoulder-90-90:2026-12-20", value: 1 }] }), []);
});

test("cleared again after a real relapse is a new win", () => {
  const inhibitors: { date: string; flaws: Record<string, boolean> }[] = [
    { date: "2026-12-01", flaws: { sway: true } },
    { date: "2026-12-20", flaws: {} },
    { date: "2027-01-05", flaws: { sway: true } },
    { date: "2027-01-10", flaws: {} },
  ];
  assert.deepEqual(
    lines({ inhibitors, marks: [{ metric: "inhibitor:sway:2026-12-20", value: 1 }] }),
    ["Pitching Inhibitor cleared: Sway"],
  );
});

test("the week launch falls in is part of the starting line, unless launch was its Monday", () => {
  // Launch on Thursday 17 December; the gain was already there on Monday to Wednesday.
  const early = on(156, "2026-12-14", "2026-12-15", "2026-12-16");
  const midweek = { launch: "2026-12-17", today: "2026-12-22" };
  assert.deepEqual(lines({ ...midweek, weighIns: [...START, ...early] }), []);
  const later = on(161, "2026-12-21", "2026-12-23", "2026-12-25");
  assert.deepEqual(
    lines({ launch: "2026-12-17", today: "2026-12-29", weighIns: [...START, ...early, ...later] }),
    ["Body weight up 10 lb: 150.0 to 161.0 lb"],
  );
});

test("two sessions on the first day are both the starting point", () => {
  for (const pair of [[80, 82], [82, 80]]) {
    const sessions = pair.map((v) => mound("2026-12-20", { m5: [v] }));
    assert.deepEqual(lines({ sessions }), [], String(pair));
  }
});
