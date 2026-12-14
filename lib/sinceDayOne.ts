import type { Hand, TrackerId, TrainingSession } from "@/lib/types";
import { sBestG, sessionsOfType, TRACKERS, TRACKER_IDS } from "@/lib/velo";
import {
  BALL_ORDER,
  clearedInhibitors,
  clearedTests,
  currentWeight,
  round1,
  sessionAverage,
  startingWeight,
  type WinsInput,
} from "@/lib/wins";

/* ------------------------------------------------------------------ *
 * The "Since day one" figures
 *
 * Start and best, never the latest session, so an off day is not shown as lost
 * progress. The athlete's own numbers only: no benchmarks, no notes, nobody
 * else. Launch day plays no part here; this is everything they have done.
 * ------------------------------------------------------------------ */

export interface VelocityRow {
  tracker: TrackerId;
  oz: number;
  startTop: number;
  bestTop: number;
  /** Null until a session holds enough throws with this ball. */
  startAvg: number | null;
  bestAvg: number | null;
}

export interface SinceDayOne {
  velocity: VelocityRow[];
  weight: { start: number; now: number | null } | null;
  cleared: string[];
  inhibitorsCleared: string[];
  sessions: number;
  checkins: number;
}

export function sinceDayOne(input: {
  today: string;
  hand: Hand;
  sessions: TrainingSession[];
  weighIns: WinsInput["weighIns"];
  screens: WinsInput["screens"];
  inhibitors: WinsInput["inhibitors"];
  checkins: number;
}): SinceDayOne {
  const velocity: VelocityRow[] = [];
  for (const oz of BALL_ORDER)
    for (const tracker of TRACKER_IDS) {
      const keys = TRACKERS[tracker].groups.find((g) => g.oz === oz)!.keys;
      const sessions = sessionsOfType(input.sessions, tracker);
      const read = (f: typeof sBestG) =>
        sessions.flatMap((s) => {
          const v = f(s, keys);
          return v == null ? [] : [{ v: round1(v), date: s.date }];
        });
      const tops = read(sBestG);
      if (!tops.length) continue;
      const avgs = read(sessionAverage);
      const best = (a: typeof tops) => Math.max(...a.map((r) => r.v));
      // The whole first day is where they started, however it was split up.
      const first = (a: typeof tops) => best(a.filter((r) => r.date === a[0].date));
      velocity.push({
        tracker,
        oz,
        startTop: first(tops),
        bestTop: best(tops),
        startAvg: avgs.length ? first(avgs) : null,
        bestAvg: avgs.length ? best(avgs) : null,
      });
    }

  const start = startingWeight(input.weighIns);
  const now = currentWeight(input.weighIns, input.today);
  return {
    velocity,
    weight: start == null ? null : { start: round1(start), now: now == null ? null : round1(now) },
    cleared: clearedTests(input.screens, input.hand).map((c) => c.label),
    inhibitorsCleared: clearedInhibitors(input.inhibitors).map((c) => c.label),
    sessions: input.sessions.length,
    checkins: input.checkins,
  };
}
