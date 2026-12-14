import type { Hand, TrackerId, TrainingSession } from "@/lib/types";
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
        // The starting line: everything before launch, the first time ever,
        // and the last number sent or skipped.
        const from = Math.max(
          readings[0].v,
          ...readings.filter((r) => r.date < input.launch).map((r) => r.v),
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

/** Every win still to offer, velocity first with the 5 oz ball at the top. */
export function pendingWins(input: WinsInput): Win[] {
  return velocityWins(input);
}
