import type { Hand, TrackerId, TrainingSession } from "@/lib/types";
import {
  alerts,
  deviations,
  fieldKey,
  findingFor,
  isApplicable,
  screenFields,
  SCREEN_TESTS,
  type ScreenTest,
} from "@/lib/screen";
import { BIG_12 } from "@/lib/big12";
import { num, sBestG, scoredBoxes, sessionsOfType, shiftDate, TRACKERS, TRACKER_IDS } from "@/lib/velo";

/* ------------------------------------------------------------------ *
 * What counts as a win
 *
 * Pure: one athlete's data and what has already been sent or skipped go in,
 * the wins still to offer come out. Nothing pending is stored, so a corrected
 * typo simply disappears.
 *
 * Only improvements dated on or after launch day count. Everything before it
 * is the starting line.
 * ------------------------------------------------------------------ */

export interface Mark {
  metric: string;
  value: number;
}

export interface Win {
  /** metric and value together: what "sent or skipped" is remembered by. */
  id: string;
  metric: string;
  value: number;
  /** The day it was achieved. */
  date: string;
  line: string;
}

export interface WinsInput {
  launch: string;
  /** Denver's date. */
  today: string;
  hand: Hand;
  sessions: TrainingSession[];
  weighIns: { date: string; lb: number }[];
  screens: { date: string; results: Record<string, string> }[];
  inhibitors: { date: string; flaws: Record<string, boolean> }[];
  marks: Mark[];
  celebrateWeightGain: boolean;
}

export const BALL_ORDER = [5, 6, 7, 4, 3];
export const TRACKER_NAMES: Record<TrackerId, string> = { mound: "mound", pulldown: "pulldown" };
/** A session needs this many counted throws with a ball to have an average. */
export const MIN_THROWS = 3;

export const round1 = (v: number) => Math.round(v * 10) / 10;

export const winId = (metric: string, value: number) => `${metric}=${value}`;

function highestMark(marks: Mark[], metric: string): number | null {
  const values = marks.filter((m) => m.metric === metric).map((m) => m.value);
  return values.length ? Math.max(...values) : null;
}

/* ---------------- velocity ---------------- */

export function sessionAverage(s: TrainingSession, keys: string[]): number | null {
  const all: number[] = [];
  for (const k of keys)
    for (const box of scoredBoxes(s.throws[k] ?? [])) {
      const v = num(box);
      if (v) all.push(v);
    }
  return all.length >= MIN_THROWS ? all.reduce((a, b) => a + b, 0) / all.length : null;
}

const MEASURES = [
  { key: "top", label: "top speed", read: sBestG },
  { key: "avg", label: "average", read: sessionAverage },
] as const;

function velocityWins(input: WinsInput): Win[] {
  const wins: Win[] = [];
  for (const oz of BALL_ORDER)
    for (const tracker of TRACKER_IDS) {
      const keys = TRACKERS[tracker].groups.find((g) => g.oz === oz)!.keys;
      const sessions = sessionsOfType(input.sessions, tracker);
      for (const m of MEASURES) {
        const readings = sessions.flatMap((s) => {
          const v = m.read(s, keys);
          return v == null ? [] : [{ v: round1(v), date: s.date }];
        });
        if (!readings.length) continue;
        const metric = `velo:${tracker}:${oz}:${m.key}`;
        const mark = highestMark(input.marks, metric);
        // The starting line: everything before launch, the whole first day ever,
        // and the last number sent or skipped.
        const from = Math.max(
          ...readings
            .filter((r) => r.date === readings[0].date || r.date < input.launch)
            .map((r) => r.v),
          ...(mark == null ? [] : [mark]),
        );
        let best: { v: number; date: string } | null = null;
        for (const r of readings)
          if (r.date >= input.launch && r.v > from && (!best || r.v > best.v)) best = r;
        if (!best) continue;
        const gain = round1(best.v - from);
        const pct = (((best.v - from) / from) * 100).toFixed(1);
        wins.push({
          id: winId(metric, best.v),
          metric,
          value: best.v,
          date: best.date,
          line:
            `${oz} oz ${TRACKER_NAMES[tracker]} ${m.label}: ` +
            `${from.toFixed(1)} to ${best.v.toFixed(1)}, up ${gain.toFixed(1)} mph (${pct}%)`,
        });
      }
    }
  return wins;
}

/* ---------------- body weight ---------------- */

export const WEIGHT_STEP = 5;
const START_DAYS = 14;
const WEIGH_INS = 3;

type WeighIn = { date: string; lb: number };

const mean = (a: WeighIn[]) => a.reduce((n, w) => n + w.lb, 0) / a.length;
const between = (a: WeighIn[], first: string, last: string) =>
  a.filter((w) => w.date >= first && w.date <= last);
const byDate = (a: WeighIn[]) => [...a].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));

/** The average of the first 14 days that hold at least 3 weigh-ins. */
export function startingWeight(weighIns: WeighIn[]): number | null {
  const sorted = byDate(weighIns);
  for (const from of sorted) {
    const window = between(sorted, from.date, shiftDate(from.date, START_DAYS - 1));
    if (window.length >= WEIGH_INS) return mean(window);
  }
  return null;
}

/** The last Sunday before `today`: the end of the last full Monday to Sunday week. */
export function lastSunday(today: string): string {
  const day = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 is Sunday
  return shiftDate(today, -(((day + 6) % 7) + 1));
}

/** The average of the Monday to Sunday week ending on `sunday`, or null when thin. */
function weekAverage(weighIns: WeighIn[], sunday: string): number | null {
  const week = between(weighIns, shiftDate(sunday, -6), sunday);
  return week.length >= WEIGH_INS ? mean(week) : null;
}

/** The latest full week that has enough weigh-ins to be judged. */
export function currentWeight(weighIns: WeighIn[], today: string): number | null {
  const first = byDate(weighIns)[0]?.date;
  if (!first) return null;
  for (let sunday = lastSunday(today); sunday >= first; sunday = shiftDate(sunday, -7)) {
    const avg = weekAverage(weighIns, sunday);
    if (avg != null) return avg;
  }
  return null;
}

/** How many whole 5 lb steps a week sits over the start, in pounds. */
const milestone = (avg: number, start: number) =>
  Math.max(0, Math.floor(round1(avg - start) / WEIGHT_STEP) * WEIGHT_STEP);

function weightWins(input: WinsInput): Win[] {
  if (!input.celebrateWeightGain) return [];
  const start = startingWeight(input.weighIns);
  if (start == null) return [];
  const sunday = lastSunday(input.today);
  if (sunday < input.launch) return [];
  const now = weekAverage(input.weighIns, sunday);
  if (now == null) return [];
  const reached = milestone(now, start);

  // Milestones met before launch are part of the starting line. That includes
  // the week launch falls in (unless it was a Monday): its average can rest
  // wholly on weigh-ins from before.
  let before = 0;
  const first = byDate(input.weighIns)[0].date;
  for (let s = lastSunday(shiftDate(input.launch, 6)); s >= first; s = shiftDate(s, -7)) {
    const avg = weekAverage(input.weighIns, s);
    if (avg != null) before = Math.max(before, milestone(avg, start));
  }

  if (reached <= Math.max(before, highestMark(input.marks, "weight") ?? 0)) return [];
  return [{
    id: winId("weight", reached),
    metric: "weight",
    value: reached,
    date: sunday,
    line: `Body weight up ${reached} lb: ${start.toFixed(1)} to ${now.toFixed(1)} lb`,
  }];
}

/* ---------------- movement screens and Pitching Inhibitors ---------------- */

type Screen = WinsInput["screens"][number];
type Assessment = WinsInput["inhibitors"][number];
export interface Cleared {
  key: string;
  label: string;
  date: string;
  /** The last reading that still had it, before it cleared. */
  failedOn: string;
}

const inOrder = <T extends { date: string }>(a: T[]) =>
  [...a].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));

/**
 * The day a test last went from something to work on to clean, and the last day
 * it was failing. Null when it is not clean now.
 *
 * A reading stays open until a later screen actually re-checks it: blank does
 * not count, and a follow-up only counts as looked at when the question that
 * opens it was answered. On the arm tests only the throwing arm counts, but
 * pain on either arm is never a pass.
 */
function testClearedOn(
  test: ScreenTest,
  screens: Screen[],
  hand: Hand,
): Pick<Cleared, "date" | "failedOn"> | null {
  const fields = screenFields([test]);
  const open = new Set<string>();
  let clearedOn: string | null = null;
  let failedOn = "";
  for (const screen of screens) {
    const results = screen.results;
    const now = new Set(
      [
        ...deviations(results, [test]).filter(
          (d) => !test.throwingArmOnly || !hand || d.field.side === hand,
        ),
        ...alerts(results, [test]),
      ].map((d) => d.field.key),
    );
    const had = open.size > 0;
    for (const key of open) {
      if (now.has(key)) continue;
      const field = fields.find((f) => f.key === key)!;
      const gate = field.subTest.dependsOn;
      const looked = isApplicable(field, results)
        ? !!findingFor(field, results)
        : !!findingFor(
            fields.find((f) => f.key === fieldKey(test.key, gate!.subTest, field.side))!,
            results,
          );
      if (looked) open.delete(key);
    }
    for (const key of now) open.add(key);
    if (now.size) failedOn = screen.date;
    if (open.size) clearedOn = null;
    else if (had) clearedOn = screen.date;
  }
  return clearedOn ? { date: clearedOn, failedOn } : null;
}

export function clearedTests(screens: Screen[], hand: Hand): Cleared[] {
  const sorted = inOrder(screens);
  return SCREEN_TESTS.flatMap((test) => {
    const cleared = testClearedOn(test, sorted, hand);
    return cleared ? [{ key: test.key, label: test.label, ...cleared }] : [];
  });
}

/** Flaws marked at some assessment and not at the latest, dated when they went. */
export function clearedInhibitors(assessments: Assessment[]): Cleared[] {
  const sorted = inOrder(assessments);
  return BIG_12.flatMap((flaw) => {
    let marked = false;
    let date: string | null = null;
    let failedOn = "";
    for (const a of sorted) {
      if (a.flaws[flaw.key]) {
        marked = true;
        date = null;
        failedOn = a.date;
      } else if (marked) {
        marked = false;
        date = a.date;
      }
    }
    return date ? [{ key: flaw.key, label: flaw.label, date, failedOn }] : [];
  });
}

function clearedWins(input: WinsInput): Win[] {
  const offer = (kind: "screen" | "inhibitor", c: Cleared, line: string): Win[] => {
    const metric = `${kind}:${c.key}:${c.date}`;
    // Sent or skipped once, it comes back only after a real relapse. Backdating
    // or re-dating a record moves the clearing date, which is not one.
    const before = `${kind}:${c.key}:`;
    const offered = input.marks.some(
      (m) => m.metric.startsWith(before) && m.metric.slice(before.length) >= c.failedOn,
    );
    if (c.date < input.launch || offered) return [];
    return [{ id: winId(metric, 1), metric, value: 1, date: c.date, line }];
  };
  return [
    ...clearedTests(input.screens, input.hand).flatMap((c) =>
      offer("screen", c, `${c.label} cleared on the movement screen`),
    ),
    ...clearedInhibitors(input.inhibitors).flatMap((c) =>
      offer("inhibitor", c, `Pitching Inhibitor cleared: ${c.label}`),
    ),
  ];
}

/** Every win still to offer, velocity first with the 5 oz ball at the top. */
export function pendingWins(input: WinsInput): Win[] {
  return [...velocityWins(input), ...weightWins(input), ...clearedWins(input)];
}
