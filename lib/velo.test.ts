import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import {
  TRACKERS,
  ALL_SLOT_KEYS,
  slotKeysFor,
  EMPTY,
  num,
  mean,
  fmt,
  fmtDate,
  fmtDateShort,
  isCalendarDate,
  scoredBoxes,
  PRIMER_BOXES,
  MAX_VELO_MPH,
  overLimit,
  overLimitMessage,
  throwValue,
  sBest,
  sAvg,
  hundredsG,
  sBestG,
  sAvgG,
  sMinG,
  recStatsG,
  gid,
  groupById,
  groupOf,
  fiveOzPR,
  lastBest,
  prWithDate,
  sessionsOfType,
  validateSessionInput,
  throwsFromDraft,
  sessionsToCsv,
} from "@/lib/velo";
import type { Throws, TrackerId, TrainingSession } from "@/lib/types";

/* ------------------------------------------------------------------ *
 * Fixtures
 *
 * Throw arrays are [80% primer, 100% #1, #2, #3, #4]. The primer is never
 * scored, so almost every test below puts a deliberately huge number in
 * index 0 — if it ever leaks into a stat, the assertion fails loudly.
 * ------------------------------------------------------------------ */

const S = (
  id: string,
  date: string,
  type: TrackerId,
  throws: Throws,
): TrainingSession =>
  ({ id, athleteId: "a1", type, date, notes: "", level: null, throws }) as TrainingSession;

/* ------------------------------------------------------------------ *
 * num / mean / fmt
 * ------------------------------------------------------------------ */

test("num accepts positive numbers and rejects everything else", () => {
  assert.equal(num(94.5), 94.5);
  assert.equal(num("94.5"), 94.5);
  assert.equal(num(0), null, "zero is not a velocity");
  assert.equal(num(-5), null);
  assert.equal(num(""), null);
  assert.equal(num(null), null);
  assert.equal(num(undefined), null);
  assert.equal(num("abc"), null);
  assert.equal(num(NaN), null);
  assert.equal(num(Infinity), null);
});

test("mean is null on an empty set rather than NaN", () => {
  assert.equal(mean([]), null);
  assert.equal(mean([90, 92, 94]), 92);
});

test("fmt shows at most one decimal and drops a trailing .0", () => {
  assert.equal(fmt(87), "87");
  assert.equal(fmt(87.0), "87");
  assert.equal(fmt(84.3), "84.3");
  assert.equal(fmt(94.85), "94.9");
  assert.equal(fmt(94.95), "95");
});

test("fmt renders a missing velocity as the en-dash placeholder", () => {
  assert.equal(fmt(null), EMPTY);
  assert.equal(fmt(undefined), EMPTY);
  assert.equal(fmt(Infinity), EMPTY);
});

/* ------------------------------------------------------------------ *
 * Dates
 * ------------------------------------------------------------------ */

/*
 * The three places that used to decide independently that box 0 is a primer:
 * the scoring, the client's "did they enter anything" guard, and the server's
 * validator. One rule now, and this pins all three to it — a slot holding
 * nothing but a primer is not a throw anybody scored, entered or may save.
 */
test("a primer alone is not a throw, on any of the three paths that ask", () => {
  const primerOnly = { p1: [88, null, null, null, null] };
  const session = {
    id: "s", athleteId: "a", type: "pulldown" as const, date: "2026-09-01",
    notes: "", throws: primerOnly, createdBy: null, level: null,
  };
  assert.deepEqual(hundredsG([session], ["p1"]), [], "not scored");
  assert.equal(
    throwsFromDraft({ p1: ["88", "", "", "", ""] }, ["p1"]).hasHundred,
    false,
    "not entered",
  );
  assert.equal(
    validateSessionInput({ type: "pulldown", date: "2026-09-01", throws: primerOnly }).ok,
    false,
    "and not saveable",
  );
});

test("scoredBoxes drops exactly the primer, and nothing else", () => {
  assert.deepEqual(scoredBoxes([80, 91, 92, 93, 94]), [91, 92, 93, 94]);
  assert.equal(PRIMER_BOXES, 1, "one primer at the front of every slot");
});

test("isCalendarDate accepts real days and refuses the rest", () => {
  for (const good of ["2026-08-05", "2024-02-29", "2026-12-31", "1900-01-01"])
    assert.equal(isCalendarDate(good), true, good);
  for (const bad of [
    "2026-02-30", // February has never had 30 days
    "2025-02-29", // 2025 is not a leap year
    "2026-04-31", // April has 30
    "2026-13-01", // no thirteenth month
    "2026-00-01", // nor a zeroth
    "0000-01-01", // JS reads years 0-99 as 1900+, so this is really 1900
    "0099-06-15", // and this is 1999 — a year still being typed
    "2026-08-5", // single digit
    "2026/08/05", // wrong separator
    "a-b-c",
    "",
    null,
    20260805,
  ])
    assert.equal(isCalendarDate(bad), false, String(bad));
});

test("fmtDate keeps the calendar day it was given", () => {
  // Built in local time on purpose. Parsing as UTC and rendering locally is
  // how a session logged on the 5th starts displaying as the 4th.
  const out = fmtDate("2026-08-05");
  assert.match(out, /\b5\b/);
  assert.match(out, /2026/);
});

test("fmtDate and fmtDateShort pass unparseable input straight through", () => {
  assert.equal(fmtDate(""), "");
  assert.equal(fmtDate("2026-08"), "2026-08");
  assert.equal(fmtDateShort(""), "");
  assert.equal(fmtDateShort("2026-08"), "2026-08");
});

/*
 * These used to print "Invalid Date" and "NaN/NaN" on screen, because the
 * guard counted hyphens rather than checking the pieces were a real day.
 */
test("anything that isn't a real day is passed through, not mangled", () => {
  for (const junk of ["a-b-c", "2026-02-30", "2026-13-45", "20260805"]) {
    assert.equal(fmtDate(junk), junk, junk);
    assert.equal(fmtDateShort(junk), junk, junk);
  }
});

test("fmtDateShort strips leading zeros", () => {
  assert.equal(fmtDateShort("2026-08-05"), "8/5");
  assert.equal(fmtDateShort("2026-12-25"), "12/25");
});

/* ------------------------------------------------------------------ *
 * The 80% primer is never scored
 * ------------------------------------------------------------------ */

test("sBest and sAvg ignore the 80% primer in index 0", () => {
  const s = S("s1", "2026-08-01", "pulldown", { p1: [999, 90, 92, 94] });
  assert.equal(sBest(s, "p1"), 94);
  assert.equal(sAvg(s, "p1"), 92);
});

test("stats read whatever length the array is, 4 boxes or 5", () => {
  const four = S("s1", "2026-08-01", "pulldown", { p1: [999, 90, 92, 94] });
  const five = S("s2", "2026-08-02", "pulldown", { p1: [999, 90, 92, 94, 96] });
  assert.equal(sBest(four, "p1"), 94);
  assert.equal(sBest(five, "p1"), 96);
});

test("a blank or missing slot yields null, not zero", () => {
  const s = S("s1", "2026-08-01", "pulldown", { p1: [999, null, null, null] });
  assert.equal(sBest(s, "p1"), null);
  assert.equal(sAvg(s, "p1"), null);
  assert.equal(sBest(s, "p2"), null);
});

test("a primer with no scored throws behind it contributes nothing", () => {
  const s = S("s1", "2026-08-01", "pulldown", { p1: [80, null, null, null] });
  assert.equal(sBest(s, "p1"), null);
  assert.deepEqual(hundredsG([s], ["p1"]), []);
});

/* ------------------------------------------------------------------ *
 * Group folding — the combined 5 oz record
 * ------------------------------------------------------------------ */

test("sBestG folds every slot in the group into one record", () => {
  const s = S("s1", "2026-08-01", "pulldown", {
    p1: [999, 93.4, 93.5, 94.5],
    p4: [999, 92.1, 93.1, 90.6],
  });
  assert.equal(sBestG(s, ["p1", "p4"]), 94.5);
  assert.equal(sMinG(s, ["p1", "p4"]), 90.6);
});

test("sAvgG pools the throws rather than averaging the two averages", () => {
  // p1 averages 100, p4 averages 91. Averaging those gives 95.5; pooling the
  // six actual throws gives 94. Pooling is right — the sets differ in size in
  // real sessions, and a half-finished set should not carry equal weight.
  const s = S("s1", "2026-08-01", "pulldown", {
    p1: [999, 100, 100, 100],
    p4: [999, 90, 91, 92],
  });
  assert.equal(sAvgG(s, ["p1", "p4"]), 95.5);

  const uneven = S("s2", "2026-08-02", "pulldown", {
    p1: [999, 100, 100, 100],
    p4: [999, 88, null, null],
  });
  assert.equal(sAvgG(uneven, ["p1", "p4"]), 97);
});

test("group stats skip slots the session never recorded", () => {
  const s = S("s1", "2026-08-01", "pulldown", { p1: [999, 90, 92, 94] });
  assert.equal(sBestG(s, ["p1", "p4"]), 94);
  assert.equal(sAvgG(s, ["p1", "p4"]), 92);
});

test("recStatsG reports count, PR, average and floor across sessions", () => {
  const a = S("s1", "2026-08-01", "pulldown", { p1: [999, 90, 92] });
  const b = S("s2", "2026-08-08", "pulldown", { p4: [999, 88, 96] });
  assert.deepEqual(recStatsG([a, b], ["p1", "p4"]), {
    n: 4,
    pr: 96,
    avg: 91.5,
    min: 88,
  });
});

test("recStatsG on no data is empty rather than zero", () => {
  assert.deepEqual(recStatsG([], ["p1", "p4"]), {
    n: 0,
    pr: null,
    avg: null,
    min: null,
  });
});

test("fiveOzPR folds both 5 oz sets in each tracker", () => {
  const pull = S("s1", "2026-08-01", "pulldown", {
    p1: [999, 93],
    p4: [999, 95],
  });
  assert.equal(fiveOzPR([pull], "pulldown"), 95);

  const mound = S("s2", "2026-08-01", "mound", {
    m5: [999, 88],
    m5b: [999, 91],
  });
  assert.equal(fiveOzPR([mound], "mound"), 91);
});

test("a mound session logged before m5b existed still reads correctly", () => {
  const legacy = S("s1", "2026-08-01", "mound", { m5: [999, 88, 90] });
  assert.equal(fiveOzPR([legacy], "mound"), 90);
});

/* ------------------------------------------------------------------ *
 * Group identity
 * ------------------------------------------------------------------ */

test("gid joins a group's slots into one stable id", () => {
  assert.equal(gid({ oz: 5, keys: ["p1", "p4"] }), "p1+p4");
});

test("groupById falls back to the first group on an unknown id", () => {
  const cfg = TRACKERS.pulldown;
  assert.deepEqual(groupById(cfg, "p1+p4"), { oz: 5, keys: ["p1", "p4"] });
  assert.deepEqual(groupById(cfg, "nonsense"), cfg.groups[0]);
  assert.deepEqual(groupById(cfg, undefined), cfg.groups[0]);
});

test("groupOf finds the group holding a slot, or invents a lone one", () => {
  const cfg = TRACKERS.pulldown;
  assert.deepEqual(groupOf(cfg, "p4"), { oz: 5, keys: ["p1", "p4"] });
  assert.deepEqual(groupOf(cfg, "zz"), { oz: 0, keys: ["zz"] });
});

test("every tracker group only references slots that tracker declares", () => {
  for (const id of Object.keys(TRACKERS) as TrackerId[]) {
    const slots = slotKeysFor(id);
    for (const g of TRACKERS[id].groups)
      for (const k of g.keys)
        assert.ok(slots.has(k), `${id} group ${gid(g)} references unknown slot ${k}`);
  }
});

test("every slot belongs to exactly one group", () => {
  for (const id of Object.keys(TRACKERS) as TrackerId[]) {
    for (const s of TRACKERS[id].slots) {
      const owning = TRACKERS[id].groups.filter((g) => g.keys.includes(s.key));
      assert.equal(owning.length, 1, `${id} slot ${s.key} is in ${owning.length} groups`);
      assert.equal(owning[0].oz, s.oz, `${id} slot ${s.key} oz disagrees with its group`);
    }
  }
});

test("ALL_SLOT_KEYS is the union of both trackers", () => {
  assert.equal(ALL_SLOT_KEYS.size, 12);
  assert.ok(ALL_SLOT_KEYS.has("m5b"));
  assert.ok(ALL_SLOT_KEYS.has("p4"));
});

/* ------------------------------------------------------------------ *
 * lastBest / prWithDate / sessionsOfType
 * ------------------------------------------------------------------ */

test("lastBest reads the most recent session that has a number", () => {
  const s = [
    S("s1", "2026-08-01", "pulldown", { p1: [999, 90] }),
    S("s2", "2026-08-08", "pulldown", { p1: [999, 94] }),
    S("s3", "2026-08-15", "pulldown", { p2: [999, 88] }),
  ];
  assert.deepEqual(lastBest(s, ["p1"]), { value: 94, date: "2026-08-08" });
});

test("lastBest skips the session being edited", () => {
  // Otherwise the entry form shows you your own in-progress numbers as the
  // target you are trying to beat.
  const s = [
    S("s1", "2026-08-01", "pulldown", { p1: [999, 90] }),
    S("s2", "2026-08-08", "pulldown", { p1: [999, 94] }),
  ];
  assert.deepEqual(lastBest(s, ["p1"], "s2"), { value: 90, date: "2026-08-01" });
});

test("lastBest is null when nothing in range has a number", () => {
  assert.equal(lastBest([], ["p1"]), null);
  const blank = [S("s1", "2026-08-01", "pulldown", { p1: [80, null] })];
  assert.equal(lastBest(blank, ["p1"]), null);
});

test("prWithDate gives a tie to the day it was first reached", () => {
  const s = [
    S("s1", "2026-08-01", "pulldown", { p1: [999, 94] }),
    S("s2", "2026-08-20", "pulldown", { p1: [999, 94] }),
  ];
  assert.deepEqual(prWithDate(s, ["p1"]), { value: 94, date: "2026-08-01" });
});

test("prWithDate is order-independent", () => {
  const a = S("s1", "2026-08-01", "pulldown", { p1: [999, 90] });
  const b = S("s2", "2026-08-20", "pulldown", { p1: [999, 96] });
  assert.deepEqual(prWithDate([a, b], ["p1"]), prWithDate([b, a], ["p1"]));
  assert.deepEqual(prWithDate([b, a], ["p1"]), { value: 96, date: "2026-08-20" });
});

test("sessionsOfType filters by tracker and sorts oldest first", () => {
  const s = [
    S("s3", "2026-08-15", "pulldown", { p1: [999, 90] }),
    S("s1", "2026-08-01", "mound", { m5: [999, 90] }),
    S("s2", "2026-08-08", "pulldown", { p1: [999, 90] }),
  ];
  assert.deepEqual(
    sessionsOfType(s, "pulldown").map((x) => x.id),
    ["s2", "s3"],
  );
  assert.deepEqual(
    sessionsOfType(s, "mound").map((x) => x.id),
    ["s1"],
  );
});

test("two sessions on the same date sort by id, not by insertion order", () => {
  const s = [
    S("sB", "2026-08-08", "pulldown", { p1: [999, 90] }),
    S("sA", "2026-08-08", "pulldown", { p1: [999, 90] }),
  ];
  assert.deepEqual(
    sessionsOfType(s, "pulldown").map((x) => x.id),
    ["sA", "sB"],
  );
});

/* ------------------------------------------------------------------ *
 * validateSessionInput — the server-side write guard
 * ------------------------------------------------------------------ */

const ok = (over: Record<string, unknown> = {}) =>
  validateSessionInput({
    type: "pulldown",
    date: "2026-08-01",
    throws: { p1: [80, 90, 92, 94] },
    ...over,
  });

test("a well-formed session is accepted", () => {
  const r = ok();
  assert.equal(r.ok, true);
  assert.deepEqual(r.value!.throws, { p1: [80, 90, 92, 94] });
});

test("validateSessionInput rejects a body that is not an object", () => {
  for (const bad of [null, undefined, "x", 5, true])
    assert.equal(validateSessionInput(bad).ok, false);
});

test("validateSessionInput rejects an unknown tracker", () => {
  assert.equal(ok({ type: "bullpen" }).ok, false);
  assert.equal(ok({ type: undefined }).ok, false);
});

test("validateSessionInput requires a YYYY-MM-DD date", () => {
  assert.equal(ok({ date: "8/1/2026" }).ok, false);
  assert.equal(ok({ date: "2026-8-1" }).ok, false);
  assert.equal(ok({ date: "" }).ok, false);
});

test("a mound slot is refused on a pulldown session", () => {
  // The tracker's own slot list is the allow-list, so a client cannot smuggle
  // throws into a column that tracker does not have.
  const r = validateSessionInput({
    type: "pulldown",
    date: "2026-08-01",
    throws: { m5: [80, 90, 92, 94] },
  });
  assert.equal(r.ok, false);
  assert.match(r.error!, /unknown slot 'm5' for pulldown/);
});

test("throw arrays must hold 4 or 5 boxes", () => {
  assert.equal(ok({ throws: { p1: [80, 90, 92] } }).ok, false);
  assert.equal(ok({ throws: { p1: [80, 90, 92, 94, 96, 98] } }).ok, false);
  assert.equal(ok({ throws: { p1: [80, 90, 92, 94, 96] } }).ok, true);
  assert.equal(ok({ throws: { p1: "90,92,94" } }).ok, false);
});

test("zero, negative and unreadable boxes are blanked, not accepted", () => {
  const r = ok({ throws: { p1: [80, "x", 0, -5, 94] } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value!.throws.p1, [80, null, null, null, 94]);
});

/*
 * A missed decimal point turns 83.9 into 839. The server used to blank
 * anything over 130 and save the rest, so the throw vanished with no warning.
 * Over the limit now rejects the whole save, loudly.
 */
test("120 is allowed and 120.1 rejects the whole session", () => {
  assert.equal(MAX_VELO_MPH, 120);
  assert.deepEqual(ok({ throws: { p1: [80, 120, null, null] } }).value!.throws.p1, [
    80, 120, null, null,
  ]);
  const r = ok({ throws: { p1: [80, 120.1, 94, null] } });
  assert.equal(r.ok, false, "not saved with the bad number quietly dropped");
  assert.equal(r.value, undefined);
  assert.equal(r.error, "120.1 is over 120 mph. Fix it before saving.");
});

test("an over-limit number in any box or slot rejects, the primer included", () => {
  assert.equal(ok({ throws: { p1: [839, 90, null, null] } }).ok, false);
  const r = ok({ throws: { p1: [80, 90, null, null], p2: [80, "839", null, null] } });
  assert.equal(r.ok, false);
  assert.match(r.error!, /^839 is over 120 mph/);
});

test("overLimit finds the typed text of every box over the limit, in slot order", () => {
  const throws = { p2: ["", "925", "", "", ""], p1: ["1000", "120", "119.9", "", "x"] };
  assert.deepEqual(overLimit(throws, ["p1", "p2"]), ["1000", "925"]);
  assert.deepEqual(overLimit({}, ["p1"]), []);
});

test("throwValue is a number up to the limit and null beyond it", () => {
  assert.equal(throwValue("120"), 120);
  assert.equal(throwValue("94."), 94);
  assert.equal(throwValue("120.1"), null);
  assert.equal(throwValue(""), null);
});

test("a decimal is suggested only when it is clearly what was meant", () => {
  assert.equal(overLimitMessage("839"), "839 is over 120 mph. Did you mean 83.9?");
  assert.equal(overLimitMessage("1025"), "1025 is over 120 mph. Did you mean 102.5?");
  assert.equal(overLimitMessage("121.5"), "121.5 is over 120 mph.");
  assert.equal(overLimitMessage("125"), "125 is over 120 mph.", "12.5 is not a pitch");
  assert.equal(overLimitMessage("8390"), "8390 is over 120 mph.", "839 is no better");
});

test("a session needs at least one 100% throw", () => {
  // A primer on its own is not a session. This mirrors the client guard.
  const primerOnly = ok({ throws: { p1: [80, null, null, null] } });
  assert.equal(primerOnly.ok, false);
  assert.match(primerOnly.error!, /at least one 100% throw/);
});

test("slots with nothing in them are dropped from the stored payload", () => {
  const r = ok({ throws: { p1: [80, 90, 92, 94], p2: [null, null, null, null] } });
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.value!.throws), ["p1"]);
});

test("notes are capped rather than rejected", () => {
  const r = ok({ notes: "x".repeat(3000) });
  assert.equal(r.value!.notes!.length, 2000);
  assert.equal(ok({ notes: 12345 }).value!.notes, "");
});

/*
 * This used to pass. The shape-only regex let "2026-02-30" through to die in
 * Postgres as a 500, where a 400 naming the problem belonged.
 */
test("a date the calendar doesn't have is refused here, not by Postgres", () => {
  for (const bad of ["2026-13-45", "2026-02-30", "2025-02-29", "2026-00-10", "2026-04-31"])
    assert.equal(ok({ date: bad }).ok, false, bad);
  assert.equal(ok({ date: "2024-02-29" }).ok, true, "a real leap day still passes");
});

/* ------------------------------------------------------------------ *
 * throwsFromDraft
 * ------------------------------------------------------------------ */

test("throwsFromDraft turns typed strings into numbers", () => {
  const r = throwsFromDraft({ p1: ["80", "90", "92", "94"] }, ["p1", "p2"]);
  assert.deepEqual(r.throws.p1, [80, 90, 92, 94, null]);
  assert.equal(r.hasHundred, true);
});

test("throwsFromDraft drops slots the athlete never touched", () => {
  const r = throwsFromDraft({ p1: ["", "", "", ""] }, ["p1", "p2"]);
  assert.deepEqual(r.throws, {});
  assert.equal(r.hasHundred, false);
});

test("throwsFromDraft does not count a lone primer as a real throw", () => {
  const r = throwsFromDraft({ p1: ["80", "", "", ""] }, ["p1"]);
  assert.deepEqual(Object.keys(r.throws), ["p1"]);
  assert.equal(r.hasHundred, false);
});

/* ------------------------------------------------------------------ *
 * CSV export
 * ------------------------------------------------------------------ */

test("sessionsToCsv emits a header and one row per recorded slot", () => {
  const s = [
    S("s1", "2026-08-01", "pulldown", { p1: [80, 90, 92, 94], p2: [78, 88] }),
  ];
  const lines = sessionsToCsv("Jordan Hale", s).split("\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^athlete,date,tracker,weight_oz,slot,/);
  assert.equal(lines[1], "Jordan Hale,2026-08-01,pulldown,5,p1,80,90,92,94,,94,92");
});

test("sessionsToCsv omits slots with no throws", () => {
  const s = [S("s1", "2026-08-01", "pulldown", { p1: [80, 90, 92, 94] })];
  assert.equal(sessionsToCsv("A", s).split("\n").length, 2);
});

test("sessionsToCsv quotes fields containing commas, quotes or newlines", () => {
  const s = [S("s1", "2026-08-01", "pulldown", { p1: [80, 90, 92, 94] })];
  const row = sessionsToCsv('Smith, John "JD"', s).split("\n")[1];
  assert.ok(row.startsWith('"Smith, John ""JD"""'), row);
});

test("sessionsToCsv groups mound rows before pulldown rows", () => {
  const s = [
    S("s1", "2026-08-01", "pulldown", { p1: [80, 90, 92, 94] }),
    S("s2", "2026-08-02", "mound", { m5: [80, 88, 89, 90] }),
  ];
  const trackers = sessionsToCsv("A", s)
    .split("\n")
    .slice(1)
    .map((r) => r.split(",")[2]);
  assert.deepEqual(trackers, ["mound", "pulldown"]);
});

test("an empty roster still produces a usable header row", () => {
  const csv = sessionsToCsv("A", []);
  assert.equal(csv.split("\n").length, 1);
  assert.match(csv, /^athlete,date,tracker/);
});

/* ------------------------------------------------------------------ *
 * One placeholder, from one place
 *
 * There were two: an en dash from `EMPTY` for a missing velocity, and an em
 * dash typed out in six components for a missing anything-else. Same idea,
 * two glyphs, and nothing keeping them in step — which is how the app came
 * to show "–" in one column and "—" in the next.
 * ------------------------------------------------------------------ */

test("no component types out an empty-value placeholder instead of importing it", () => {
  const walk = (dir: string, ok: (f: string) => boolean): string[] => {
    const out: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) out.push(...walk(p, ok));
      else if (ok(e.name)) out.push(p);
    }
    return out;
  };
  const files = [
    ...walk(join(process.cwd(), "components"), (f) => f.endsWith(".tsx")),
    ...walk(join(process.cwd(), "lib"), (f) => f.endsWith(".ts")),
    ...walk(join(process.cwd(), "app"), (f) => f.endsWith(".tsx")),
  ].filter((f) => !f.includes(".test.") && !f.endsWith(`velo.ts`));

  const typed: string[] = [];
  for (const file of files) {
    const src = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    // A dash standing alone as a whole string literal is a placeholder.
    if (/"[–—]"/.test(src)) typed.push(relative(process.cwd(), file).split(sep).join("/"));
  }
  assert.deepEqual(typed, []);
});

test("EMPTY is a single dash, so the check above is looking for the right thing", () => {
  assert.equal(EMPTY.length, 1);
  assert.match(EMPTY, /[–—]/);
});
