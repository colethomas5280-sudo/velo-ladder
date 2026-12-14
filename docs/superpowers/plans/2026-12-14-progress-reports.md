# Progress Reports Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show athletes proof the program is working: approved congratulation emails, a "Since day one" page and a monthly summary.

**Architecture:** Pure rules (`lib/wins.ts`, `lib/sinceDayOne.ts`) work out wins and figures from data already stored, so nothing pending is ever queued. `lib/progressData.ts` reads the data and remembers what was sent or skipped. Coach-only API routes feed two homepage cards; one athlete route feeds the new page.

**Tech Stack:** Next.js 16.3 App Router, React 19, TypeScript, SWR, Postgres (PGlite in tests), Resend.

**Spec:** `docs/superpowers/specs/2026-12-14-progress-reports-design.md`

**How this plan was checked:** every block below was built task by task in a throwaway copy of the repo at commit `d21e1b9`, without any `.env` file. At the end `npm run verify` passed: lint 0 errors (8 old warnings), 1704 of 1704 tests. Nothing was looked at in a browser; Task 12 does that.

## Global Constraints

- Read `AGENTS.md`: check `node_modules/next/dist/docs/` before changing Next code.
- Every shell needs `export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"`.
- Never read `.env.local`, never send real email, never push (Cole pushes from GitHub Desktop).
- Never change `canSeeAthlete` in `lib/scope.ts`. Coach-only values are removed on the server, never just hidden.
- The repo is public: no real athlete names, addresses or secrets in code or tests.
- Schema version is 33. The `-- v30:` row level security block stays last in `SCHEMA_SQL`.
- Progress emails stop at 25 a day. Each goes only to the athlete's stored login email.
- A velocity average needs 3 counted throws with that ball; the 80% primer never counts. Balls run 5, 6, 7, 4, 3 oz.
- Weight wins are each 5 lb over the starting weight; a week needs 3 weigh-ins; weeks are Monday to Sunday, Denver time.
- `lib/styles.test.ts` needs a CSS rule for every class used and no unused rules. New CSS uses the existing colour variables and fonts.
- If a diff below does not apply exactly because `main` has moved, make the same change by hand and say so in the task report.

## Decisions this plan makes where the spec is silent

1. The page figures live in `lib/sinceDayOne.ts`; `lib/progress.ts` already belongs to the chart.
2. `progress_marks` also stores the line of text and the day of the win (`line`, `won_on`), for the monthly email and later the Today screen's "Latest win".
3. The monthly email lists only wins the coach already approved (sent, or Done) and dated in that month. A win still waiting is not slipped into it.
4. Monthly summaries are offered from the launch month onward, so the first offer is on the 1st of the month after launch.
5. "The previous screen" is read per test: a reading stays open until a later screen actually re-checks it, so spot-checks work. A cleared test stays dated at the screen that cleared it.
6. Velocity "from" is the highest of: everything before launch, the first session ever, and the last number sent or skipped.
7. A weight week counts only if it ends on or after launch day. Milestones reached before launch are never announced.
8. Wins are marked before the email goes and unmarked if it fails. If the server dies mid-send they count as sent, the same trade the reminders make.

---

### Task 1: Schema v33 and the coach's weight switch

**Files:**
- Modify: `app/api/athletes/[id]/route.ts`
- Modify: `db/schema.sql` (generated)
- Modify: `lib/data.ts`
- Modify: `lib/profile.ts`
- Modify: `lib/reminderData.test.ts`
- Modify: `lib/schema.test.ts`
- Modify: `lib/schema.ts`
- Modify: `lib/types.ts`

**Interfaces:**
- Consumes: `updateAthlete`, `visibleProfile`, the athlete PATCH route.
- Produces: `Athlete.celebrateWeightGain: boolean`; tables `progress_launch(launched_on)`, `progress_marks(athlete_id, metric, value, status, line, won_on)`, `progress_sends(athlete_id, kind, period, sent_on, status)`.

- [ ] **Step 1: Write the failing test**

Change `lib/reminderData.test.ts`:

````diff
--- a/lib/reminderData.test.ts
+++ b/lib/reminderData.test.ts
@@ -51,8 +51,24 @@ test("the switch starts off and a coach can flip it both ways", async () => {
   await patch({ dailyReminder: false });
   assert.equal((await data.getAthlete(id))!.dailyReminder, false);
 });
 
+test("celebrate weight gain starts on, and only a coach can change it", async () => {
+  signedInAs = "coach@r.test";
+  assert.equal((await data.getAthlete(id))!.celebrateWeightGain, true);
+  await patch({ celebrateWeightGain: false });
+  assert.equal((await data.getAthlete(id))!.celebrateWeightGain, false);
+
+  signedInAs = "sam@r.test";
+  const res = await patch({ celebrateWeightGain: true });
+  assert.equal(res.status, 200, "ignored, like any field they cannot edit");
+  assert.equal((await data.getAthlete(id))!.celebrateWeightGain, false);
+  assert.equal("celebrateWeightGain" in (await res.json()), false, "not sent back to them");
+
+  signedInAs = "coach@r.test";
+  await patch({ celebrateWeightGain: true });
+});
+
 test("an athlete cannot flip their own switch through the app", async () => {
   signedInAs = "sam@r.test";
   const res = await patch({ dailyReminder: true });
   assert.equal(res.status, 200, "ignored, like any field they cannot edit");
````

Change `lib/schema.test.ts`:

````diff
--- a/lib/schema.test.ts
+++ b/lib/schema.test.ts
@@ -196,8 +196,11 @@ test("the schema applies to an empty database", async () => {
     "lift_sessions",
     "lifts",
     "movement_screens",
     "password_reset_sends",
+    "progress_launch",
+    "progress_marks",
+    "progress_sends",
     "recipes",
     "recovery_entries",
     "reminder_runs",
     "reminder_sends",
@@ -831,4 +834,35 @@ test("v32 upgrades a v31 database: the coach's list gets its table, locked, and
   await db.query("UPDATE athletes SET reminder_optout = true WHERE id = 'a1'");
   await applyAsProduction(db, SCHEMA_SQL);
   assert.equal((await read()).reminder_optout, true, "a later setup does not undo anyone's opt-out");
 });
+
+test("v33 upgrades a v32 database: the switch starts on, the launch day is written once, new tables are locked", async () => {
+  assert.ok(SCHEMA_VERSION >= 33, "a deploy without the progress tables must not report the current version");
+  const marker = SCHEMA_SQL.indexOf("-- v33:");
+  assert.ok(marker > -1, "could not find the v33 block");
+  const db = await freshDb();
+  await applyAsProduction(db, SCHEMA_SQL.slice(0, marker));
+  assert.ok(!(await tablesIn(db)).includes("progress_marks"), "the stand-in is pre-v33");
+  await db.query("INSERT INTO athletes (id, name) VALUES ('a1', 'Kept Athlete')");
+
+  await applyAsProduction(db, SCHEMA_SQL);
+  const launch = async () =>
+    (await db.query("SELECT launched_on::text AS d FROM progress_launch")).rows as { d: string }[];
+  assert.equal((await launch()).length, 1);
+  await db.query("UPDATE progress_launch SET launched_on = '2026-01-05'");
+  await db.query("UPDATE athletes SET celebrate_weight_gain = false WHERE id = 'a1'");
+
+  await applyAsProduction(db, SCHEMA_SQL);
+  assert.deepEqual(await launch(), [{ d: "2026-01-05" }], "a second setup does not move the launch day");
+  assert.deepEqual(
+    (await db.query("SELECT name, celebrate_weight_gain FROM athletes WHERE id = 'a1'")).rows,
+    [{ name: "Kept Athlete", celebrate_weight_gain: false }],
+  );
+  await db.query("INSERT INTO athletes (id, name) VALUES ('a2', 'New Athlete')");
+  assert.deepEqual(
+    (await db.query("SELECT celebrate_weight_gain FROM athletes WHERE id = 'a2'")).rows,
+    [{ celebrate_weight_gain: true }],
+    "on by default",
+  );
+  assert.deepEqual(await unlockedIn(db), []);
+});
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks lib/reminderData.test.ts lib/schema.test.ts
```

Expected: FAIL. `celebrateWeightGain` is undefined and there is no `-- v33:` block.

- [ ] **Step 3: Implement**

Change `app/api/athletes/[id]/route.ts`:

````diff
--- a/app/api/athletes/[id]/route.ts
+++ b/app/api/athletes/[id]/route.ts
@@ -57,8 +57,9 @@ export async function PATCH(
   const extra: {
     cnsThresholdPct?: number | null;
     dailyReminder?: boolean;
     reminderOptOut?: boolean;
+    celebrateWeightGain?: boolean;
   } = {};
   if (isCoach && body.cnsThresholdPct !== undefined) {
     const raw = body.cnsThresholdPct;
     if (raw === null || raw === "") extra.cnsThresholdPct = null;
@@ -71,8 +72,10 @@ export async function PATCH(
   }
 
   if (isCoach && typeof body.dailyReminder === "boolean")
     extra.dailyReminder = body.dailyReminder;
+  if (isCoach && typeof body.celebrateWeightGain === "boolean")
+    extra.celebrateWeightGain = body.celebrateWeightGain;
   // Lifting only: opting out is the athlete's own act, through the stop link.
   if (isCoach && body.reminderOptOut === false) extra.reminderOptOut = false;
 
   // Weight entered here is authored, not observed — record that, so the
````

Change `lib/data.ts`:

````diff
--- a/lib/data.ts
+++ b/lib/data.ts
@@ -33,8 +33,9 @@ function toAthlete(r: Record<string, unknown>): Athlete {
     hasPassword: !!r.password_hash,
     hasInvite: !!r.invite_token,
     dailyReminder: !!r.daily_reminder,
     reminderOptOut: !!r.reminder_optout,
+    celebrateWeightGain: r.celebrate_weight_gain !== false,
     cnsThresholdPct: r.cns_threshold_pct == null ? null : Number(r.cns_threshold_pct),
     birthDate: r.birth_date ? isoDate(r.birth_date) : null,
     level: (r.level as string | null) ?? null,
     firstName: (r.first_name as string | null) ?? null,
@@ -187,8 +188,9 @@ export type AthletePatch = Partial<
   password?: string;
   cnsThresholdPct?: number | null;
   dailyReminder?: boolean;
   reminderOptOut?: boolean;
+  celebrateWeightGain?: boolean;
 };
 
 export async function updateAthlete(
   id: string,
@@ -269,8 +271,10 @@ export async function updateAthlete(
   if (patch.dailyReminder !== undefined)
     set("daily_reminder", patch.dailyReminder);
   if (patch.reminderOptOut !== undefined)
     set("reminder_optout", patch.reminderOptOut);
+  if (patch.celebrateWeightGain !== undefined)
+    set("celebrate_weight_gain", patch.celebrateWeightGain);
   if (patch.password) set("password_hash", await hashPassword(patch.password));
   /*
    * A reset link mailed to the old address, or issued before the coach chose a
    * password, must not survive either change: it would still work for up to an
````

Change `lib/profile.ts`:

````diff
--- a/lib/profile.ts
+++ b/lib/profile.ts
@@ -157,16 +157,20 @@ export function joinName(first: string, last: string): string {
  * Drop fields this viewer may not see. Deletes the key rather than
  * blanking it — a null `coachNotes` in a payload still tells an athlete
  * the field exists.
  */
+/** Coach-only athlete values that are not profile fields. */
+const COACH_ONLY_COLUMNS = ["celebrateWeightGain"];
+
 export function visibleProfile<T extends Record<string, unknown>>(
   athlete: T,
   isCoach: boolean,
 ): Partial<T> {
   if (isCoach) return { ...athlete };
-  const hidden = new Set(
-    PROFILE_FIELDS.filter((f) => !f.athleteCanSee).map((f) => f.key),
-  );
+  const hidden = new Set<string>([
+    ...PROFILE_FIELDS.filter((f) => !f.athleteCanSee).map((f) => f.key),
+    ...COACH_ONLY_COLUMNS,
+  ]);
   const out: Partial<T> = {};
   for (const [k, v] of Object.entries(athlete))
     if (!hidden.has(k)) (out as Record<string, unknown>)[k] = v;
   return out;
````

Change `lib/schema.ts`:

````diff
--- a/lib/schema.ts
+++ b/lib/schema.ts
@@ -7,9 +7,9 @@ import { VELO_SEED_SQL, veloSeedData } from "./veloSeed";
  * GET /api/setup?key=SETUP_KEY. Every statement is idempotent.
  * `db/schema.sql` is a human-readable copy of this.
  */
 /** Bump when SCHEMA_SQL changes; surfaced by /api/setup to spot a stale deploy. */
-export const SCHEMA_VERSION = 32;
+export const SCHEMA_VERSION = 33;
 
 /** Single-quote a value for inline SQL. Only ever sees our own constants. */
 const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
 
@@ -605,8 +605,51 @@ CREATE TABLE IF NOT EXISTS coach_digests (
   sent_on    date PRIMARY KEY,
   created_at timestamptz NOT NULL DEFAULT now()
 );
 
+-- v33: progress reports and congratulations.
+--
+-- celebrate_weight_gain is the coach's per-athlete switch, on until unticked.
+ALTER TABLE athletes ADD COLUMN IF NOT EXISTS celebrate_weight_gain boolean NOT NULL DEFAULT true;
+
+-- The day this arrived. Only improvements from then on count as wins. The first
+-- setup run writes it and no later run moves it.
+CREATE TABLE IF NOT EXISTS progress_launch (
+  one         boolean PRIMARY KEY DEFAULT true CHECK (one),
+  launched_on date NOT NULL
+);
+INSERT INTO progress_launch (launched_on)
+VALUES ((now() AT TIME ZONE 'America/Denver')::date)
+ON CONFLICT (one) DO NOTHING;
+
+-- What the coach has sent or skipped, so it is never offered again. Pending
+-- wins are not stored: they are worked out from the data each time.
+CREATE TABLE IF NOT EXISTS progress_marks (
+  id         bigserial PRIMARY KEY,
+  athlete_id text NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
+  metric     text NOT NULL,
+  value      numeric NOT NULL,
+  status     text NOT NULL CHECK (status IN ('sent','skipped')),
+  line       text NOT NULL,
+  won_on     date NOT NULL,
+  created_at timestamptz NOT NULL DEFAULT now(),
+  UNIQUE (athlete_id, metric, value)
+);
+
+-- One row per progress email, for the daily limit. A month is sent or skipped once.
+CREATE TABLE IF NOT EXISTS progress_sends (
+  id         bigserial PRIMARY KEY,
+  athlete_id text NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
+  kind       text NOT NULL CHECK (kind IN ('wins','monthly')),
+  period     text NOT NULL,
+  sent_on    date NOT NULL,
+  status     text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed','sent','skipped')),
+  created_at timestamptz NOT NULL DEFAULT now()
+);
+CREATE INDEX IF NOT EXISTS progress_sends_sent_on_idx ON progress_sends(sent_on);
+CREATE UNIQUE INDEX IF NOT EXISTS progress_sends_month_idx
+  ON progress_sends(athlete_id, period) WHERE kind = 'monthly';
+
 -- v30: lock every table against Supabase's web API. KEEP THIS BLOCK LAST.
 --
 -- Supabase serves the public schema over its own web API, and a table with row
 -- level security off can be read and changed there by anyone holding the
````

Change `lib/types.ts`:

````diff
--- a/lib/types.ts
+++ b/lib/types.ts
@@ -21,8 +21,10 @@ export interface Athlete {
   /** The coach's switch for the daily recovery check-in email. */
   dailyReminder: boolean;
   /** True once the athlete used the stop link; no daily email until the coach lifts it. */
   reminderOptOut: boolean;
+  /** The coach's switch for body weight wins. Never sent to an athlete. */
+  celebrateWeightGain: boolean;
   /** percent below the 30-day average that trips the CNS flag; null = facility default */
   cnsThresholdPct: number | null;
   /** "YYYY-MM-DD"; coach-visible only, never sent to the leaderboard */
   birthDate: string | null;
````

Then regenerate the readable schema (never edit `db/schema.sql` by hand):

```bash
npx tsx scripts/schema-sql.ts
```

Add `lib/schemaFile.test.ts lib/setupRoute.test.ts` to the command in Step 4.

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add "app/api/athletes/[id]/route.ts" db/schema.sql lib/data.ts lib/profile.ts lib/reminderData.test.ts lib/schema.test.ts lib/schema.ts lib/types.ts
git commit -m "Progress reports: schema v33 and the weight-gain switch" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Velocity wins

**Files:**
- Create: `lib/wins.test.ts`
- Create: `lib/wins.ts`

**Interfaces:**
- Consumes: `sBestG`, `scoredBoxes`, `sessionsOfType`, `TRACKERS` from `lib/velo.ts`.
- Produces: `pendingWins(input: WinsInput): Win[]`; `Win { id, metric, value, date, line }`; `WinsInput`, `Mark`, `BALL_ORDER`, `TRACKER_NAMES`, `round1`, `winId`, `sessionAverage`.

- [ ] **Step 1: Write the failing test**

Create `lib/wins.test.ts`:

````ts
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
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks lib/wins.test.ts
```

Expected: FAIL. Cannot find module `@/lib/wins`.

- [ ] **Step 3: Implement**

Create `lib/wins.ts`:

````ts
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
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add lib/wins.test.ts lib/wins.ts
git commit -m "Progress reports: velocity wins" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Body weight wins

**Files:**
- Modify: `lib/wins.test.ts`
- Modify: `lib/wins.ts`

**Interfaces:**
- Consumes: `WinsInput`, `Win`, `highestMark`, `round1`, `winId` from Task 2.
- Produces: `startingWeight(weighIns)`, `currentWeight(weighIns, today)`, `lastSunday(today)`, `WEIGHT_STEP`.

- [ ] **Step 1: Write the failing test**

Change `lib/wins.test.ts`:

````diff
--- a/lib/wins.test.ts
+++ b/lib/wins.test.ts
@@ -1,7 +1,7 @@
 import { test } from "node:test";
 import assert from "node:assert/strict";
-import { pendingWins, type WinsInput } from "@/lib/wins";
+import { currentWeight, lastSunday, pendingWins, startingWeight, type WinsInput } from "@/lib/wins";
 import type { TrainingSession } from "@/lib/types";
 
 const LAUNCH = "2026-12-14";
 
@@ -106,4 +106,57 @@ test("a corrected typo disappears, and the win is dated when it happened", () =>
   assert.deepEqual(lines({ sessions: [before, { ...typo, throws: { m5: [99, 83] } }] }), []);
   const [win] = pendingWins(input({ sessions: [before, typo, mound("2026-12-27", { m5: [96] })] }));
   assert.equal(win.date, "2026-12-20");
 });
+
+/* ---------------- body weight ---------------- */
+
+const on = (lb: number, ...dates: string[]) => dates.map((date) => ({ date, lb }));
+// Three weigh-ins in November set the start at 150.
+const START = on(150, "2026-11-02", "2026-11-04", "2026-11-06");
+// 2027-01-20 is a Wednesday, so the last full week is Jan 11 to 17.
+const lastWeek = (lb: number) => on(lb, "2027-01-11", "2027-01-13", "2027-01-17");
+
+test("the last full week runs Monday to Sunday", () => {
+  assert.equal(lastSunday("2027-01-20"), "2027-01-17");
+  assert.equal(lastSunday("2027-01-18"), "2027-01-17", "Monday");
+  assert.equal(lastSunday("2027-01-17"), "2027-01-10", "Sunday is not over yet");
+});
+
+test("starting weight is the first 14 days holding three weigh-ins", () => {
+  assert.equal(startingWeight(on(150, "2026-10-01", "2026-10-20")), null);
+  const late = [...on(200, "2026-10-01"), ...on(150, "2026-11-02", "2026-11-09", "2026-11-15")];
+  assert.equal(startingWeight(late), 150, "the lone October weigh-in starts no window");
+  assert.equal(startingWeight(on(150, "2026-11-01", "2026-11-07", "2026-11-15")), null, "day 15 is outside");
+});
+
+test("each further 5 lb over the start is a win", () => {
+  assert.deepEqual(lines({ weighIns: [...START, ...lastWeek(155)] }), [
+    "Body weight up 5 lb: 150.0 to 155.0 lb",
+  ]);
+  assert.deepEqual(lines({ weighIns: [...START, ...lastWeek(154.9)] }), []);
+  assert.equal(pendingWins(input({ weighIns: [...START, ...lastWeek(166)] }))[0].value, 15);
+});
+
+test("a week with fewer than three weigh-ins is not judged", () => {
+  const thin = on(160, "2027-01-11", "2027-01-13");
+  assert.deepEqual(lines({ weighIns: [...START, ...thin] }), []);
+  assert.equal(currentWeight([...START, ...thin], "2027-01-20"), 150, "the last judged week stands");
+});
+
+test("a milestone is announced once, even after a dip", () => {
+  const weighIns = [...START, ...lastWeek(156)];
+  assert.deepEqual(lines({ weighIns, marks: [{ metric: "weight", value: 5 }] }), []);
+  assert.deepEqual(lines({ weighIns, marks: [{ metric: "weight", value: 10 }] }), []);
+});
+
+test("milestones reached before launch are never announced", () => {
+  const before = on(156, "2026-11-30", "2026-12-02", "2026-12-04");
+  assert.deepEqual(lines({ weighIns: [...START, ...before, ...lastWeek(157)] }), []);
+  assert.equal(pendingWins(input({ weighIns: [...START, ...before, ...lastWeek(161)] }))[0].value, 10);
+});
+
+test("switched off means no weight win, and switched on offers only the highest", () => {
+  const weighIns = [...START, ...lastWeek(166)];
+  assert.deepEqual(lines({ weighIns, celebrateWeightGain: false }), []);
+  assert.equal(lines({ weighIns }).length, 1);
+});
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks lib/wins.test.ts
```

Expected: FAIL. The new names do not exist yet (for example `startingWeight is not a function`).

- [ ] **Step 3: Implement**

Change `lib/wins.ts`:

````diff
--- a/lib/wins.ts
+++ b/lib/wins.ts
@@ -111,8 +111,86 @@ function velocityWins(input: WinsInput): Win[] {
     }
   return wins;
 }
 
+/* ---------------- body weight ---------------- */
+
+export const WEIGHT_STEP = 5;
+const START_DAYS = 14;
+const WEIGH_INS = 3;
+
+type WeighIn = { date: string; lb: number };
+
+const mean = (a: WeighIn[]) => a.reduce((n, w) => n + w.lb, 0) / a.length;
+const between = (a: WeighIn[], first: string, last: string) =>
+  a.filter((w) => w.date >= first && w.date <= last);
+const byDate = (a: WeighIn[]) => [...a].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
+
+/** The average of the first 14 days that hold at least 3 weigh-ins. */
+export function startingWeight(weighIns: WeighIn[]): number | null {
+  const sorted = byDate(weighIns);
+  for (const from of sorted) {
+    const window = between(sorted, from.date, shiftDate(from.date, START_DAYS - 1));
+    if (window.length >= WEIGH_INS) return mean(window);
+  }
+  return null;
+}
+
+/** The last Sunday before `today`: the end of the last full Monday to Sunday week. */
+export function lastSunday(today: string): string {
+  const day = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 is Sunday
+  return shiftDate(today, -(((day + 6) % 7) + 1));
+}
+
+/** The average of the Monday to Sunday week ending on `sunday`, or null when thin. */
+function weekAverage(weighIns: WeighIn[], sunday: string): number | null {
+  const week = between(weighIns, shiftDate(sunday, -6), sunday);
+  return week.length >= WEIGH_INS ? mean(week) : null;
+}
+
+/** The latest full week that has enough weigh-ins to be judged. */
+export function currentWeight(weighIns: WeighIn[], today: string): number | null {
+  const first = byDate(weighIns)[0]?.date;
+  if (!first) return null;
+  for (let sunday = lastSunday(today); sunday >= first; sunday = shiftDate(sunday, -7)) {
+    const avg = weekAverage(weighIns, sunday);
+    if (avg != null) return avg;
+  }
+  return null;
+}
+
+/** How many whole 5 lb steps a week sits over the start, in pounds. */
+const milestone = (avg: number, start: number) =>
+  Math.max(0, Math.floor(round1(avg - start) / WEIGHT_STEP) * WEIGHT_STEP);
+
+function weightWins(input: WinsInput): Win[] {
+  if (!input.celebrateWeightGain) return [];
+  const start = startingWeight(input.weighIns);
+  if (start == null) return [];
+  const sunday = lastSunday(input.today);
+  if (sunday < input.launch) return [];
+  const now = weekAverage(input.weighIns, sunday);
+  if (now == null) return [];
+  const reached = milestone(now, start);
+
+  // Milestones met before launch are part of the starting line.
+  let before = 0;
+  const first = byDate(input.weighIns)[0].date;
+  for (let s = lastSunday(input.launch); s >= first; s = shiftDate(s, -7)) {
+    const avg = weekAverage(input.weighIns, s);
+    if (avg != null) before = Math.max(before, milestone(avg, start));
+  }
+
+  if (reached <= Math.max(before, highestMark(input.marks, "weight") ?? 0)) return [];
+  return [{
+    id: winId("weight", reached),
+    metric: "weight",
+    value: reached,
+    date: sunday,
+    line: `Body weight up ${reached} lb: ${start.toFixed(1)} to ${now.toFixed(1)} lb`,
+  }];
+}
+
 /** Every win still to offer, velocity first with the 5 oz ball at the top. */
 export function pendingWins(input: WinsInput): Win[] {
-  return velocityWins(input);
+  return [...velocityWins(input), ...weightWins(input)];
 }
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add lib/wins.test.ts lib/wins.ts
git commit -m "Progress reports: body weight wins" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Screen and Pitching Inhibitor wins

**Files:**
- Modify: `lib/wins.test.ts`
- Modify: `lib/wins.ts`

**Interfaces:**
- Consumes: `deviations`, `alerts`, `isApplicable`, `findingFor`, `screenFields` from `lib/screen.ts`; `BIG_12`.
- Produces: `clearedTests(screens, hand): Cleared[]`, `clearedInhibitors(assessments): Cleared[]`, `Cleared { key, label, date }`.

- [ ] **Step 1: Write the failing test**

Change `lib/wins.test.ts`:

````diff
--- a/lib/wins.test.ts
+++ b/lib/wins.test.ts
@@ -1,8 +1,9 @@
 import { test } from "node:test";
 import assert from "node:assert/strict";
-import { currentWeight, lastSunday, pendingWins, startingWeight, type WinsInput } from "@/lib/wins";
+import { clearedInhibitors, clearedTests, currentWeight, lastSunday, pendingWins, startingWeight, type WinsInput } from "@/lib/wins";
 import type { TrainingSession } from "@/lib/types";
+import { fillNormal, PAINFUL } from "@/lib/screen";
 
 const LAUNCH = "2026-12-14";
 
 const input = (over: Partial<WinsInput> = {}): WinsInput => ({
@@ -159,4 +160,64 @@ test("switched off means no weight win, and switched on offers only the highest"
   const weighIns = [...START, ...lastWeek(166)];
   assert.deepEqual(lines({ weighIns, celebrateWeightGain: false }), []);
   assert.equal(lines({ weighIns }).length, 1);
 });
+
+/* ---------------- screens ---------------- */
+
+const CLEAN = fillNormal({});
+const screen = (date: string, over: Record<string, string> = {}) => ({ date, results: { ...CLEAN, ...over } });
+const only = (date: string, results: Record<string, string>) => ({ date, results });
+const L = "shoulder-90-90.external-rotation:L";
+const R = "shoulder-90-90.external-rotation:R";
+const cleared = (screens: { date: string; results: Record<string, string> }[], hand: "R" | "L" | "" = "R") =>
+  clearedTests(screens, hand).map((c) => `${c.key} ${c.date}`);
+
+test("a test with a deviation that is now clean is cleared", () => {
+  const screens = [screen("2026-12-01", { [R]: "less" }), screen("2026-12-20")];
+  assert.deepEqual(cleared(screens), ["shoulder-90-90 2026-12-20"]);
+  assert.deepEqual(lines({ screens }), ["Shoulder 90/90 cleared on the movement screen"]);
+});
+
+test("a reading left blank does not count as re-checked", () => {
+  const before = screen("2026-12-01", { [R]: "less" });
+  assert.deepEqual(cleared([before, only("2026-12-20", { [L]: "greater" })]), []);
+  const later = only("2026-12-27", { [R]: "greater" });
+  assert.deepEqual(cleared([before, only("2026-12-20", {}), later]), ["shoulder-90-90 2026-12-27"]);
+});
+
+test("pain is never a pass, on either arm", () => {
+  const before = screen("2026-12-01", { [R]: "less" });
+  assert.deepEqual(cleared([before, screen("2026-12-20", { [L]: PAINFUL })]), []);
+  assert.deepEqual(cleared([before, screen("2026-12-20", { [R]: PAINFUL })]), []);
+});
+
+test("on the arm tests only the throwing arm counts", () => {
+  const screens = [screen("2026-12-01", { [R]: "less", [L]: "less" }), screen("2026-12-20", { [L]: "less" })];
+  assert.deepEqual(cleared(screens, "R"), ["shoulder-90-90 2026-12-20"]);
+  assert.deepEqual(cleared(screens, "L"), []);
+  assert.deepEqual(cleared(screens, ""), [], "hand unknown: both count");
+});
+
+test("still clean at a later screen keeps the date; a relapse takes it away", () => {
+  const screens = [screen("2026-12-01", { [R]: "less" }), screen("2026-12-20"), screen("2027-01-05")];
+  assert.deepEqual(cleared(screens), ["shoulder-90-90 2026-12-20"]);
+  assert.deepEqual(cleared([...screens, screen("2027-01-12", { [R]: "equal" })]), []);
+});
+
+test("cleared before launch, or already sent, is not offered", () => {
+  const old = [screen("2026-11-01", { [R]: "less" }), screen("2026-12-01")];
+  assert.deepEqual(lines({ screens: old }), []);
+  const fresh = [screen("2026-12-01", { [R]: "less" }), screen("2026-12-20")];
+  assert.deepEqual(
+    lines({ screens: fresh, marks: [{ metric: "screen:shoulder-90-90:2026-12-20", value: 1 }] }),
+    [],
+  );
+});
+
+test("a Pitching Inhibitor is cleared when the last assessment no longer marks it", () => {
+  const marked = { date: "2026-12-01", flaws: { sway: true } };
+  const clean = { date: "2026-12-20", flaws: {} };
+  assert.deepEqual(clearedInhibitors([clean, marked]).map((c) => c.key), ["sway"]);
+  assert.deepEqual(lines({ inhibitors: [marked, clean] }), ["Pitching Inhibitor cleared: Sway"]);
+  assert.deepEqual(clearedInhibitors([marked, clean, { date: "2027-01-05", flaws: { sway: true } }]), []);
+});
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks lib/wins.test.ts
```

Expected: FAIL. The new names do not exist yet (for example `clearedTests is not a function`).

- [ ] **Step 3: Implement**

Change `lib/wins.ts`:

````diff
--- a/lib/wins.ts
+++ b/lib/wins.ts
@@ -1,5 +1,16 @@
 import type { Hand, TrackerId, TrainingSession } from "@/lib/types";
+import {
+  alerts,
+  deviations,
+  fieldKey,
+  findingFor,
+  isApplicable,
+  screenFields,
+  SCREEN_TESTS,
+  type ScreenTest,
+} from "@/lib/screen";
+import { BIG_12 } from "@/lib/big12";
 import { num, sBestG, scoredBoxes, sessionsOfType, shiftDate, TRACKERS, TRACKER_IDS } from "@/lib/velo";
 
 /* ------------------------------------------------------------------ *
  * What counts as a win
@@ -189,8 +200,107 @@ function weightWins(input: WinsInput): Win[] {
     line: `Body weight up ${reached} lb: ${start.toFixed(1)} to ${now.toFixed(1)} lb`,
   }];
 }
 
+/* ---------------- movement screens and Pitching Inhibitors ---------------- */
+
+type Screen = WinsInput["screens"][number];
+type Assessment = WinsInput["inhibitors"][number];
+export interface Cleared {
+  key: string;
+  label: string;
+  date: string;
+}
+
+const inOrder = <T extends { date: string }>(a: T[]) =>
+  [...a].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
+
+/**
+ * The day a test last went from something to work on to clean, or null when it
+ * is not clean now.
+ *
+ * A reading stays open until a later screen actually re-checks it: blank does
+ * not count, and a follow-up only counts as looked at when the question that
+ * opens it was answered. On the arm tests only the throwing arm counts, but
+ * pain on either arm is never a pass.
+ */
+function testClearedOn(test: ScreenTest, screens: Screen[], hand: Hand): string | null {
+  const fields = screenFields([test]);
+  const open = new Set<string>();
+  let clearedOn: string | null = null;
+  for (const screen of screens) {
+    const results = screen.results;
+    const now = new Set(
+      [
+        ...deviations(results, [test]).filter(
+          (d) => !test.throwingArmOnly || !hand || d.field.side === hand,
+        ),
+        ...alerts(results, [test]),
+      ].map((d) => d.field.key),
+    );
+    const had = open.size > 0;
+    for (const key of open) {
+      if (now.has(key)) continue;
+      const field = fields.find((f) => f.key === key)!;
+      const gate = field.subTest.dependsOn;
+      const looked = isApplicable(field, results)
+        ? !!findingFor(field, results)
+        : !!findingFor(
+            fields.find((f) => f.key === fieldKey(test.key, gate!.subTest, field.side))!,
+            results,
+          );
+      if (looked) open.delete(key);
+    }
+    for (const key of now) open.add(key);
+    if (open.size) clearedOn = null;
+    else if (had) clearedOn = screen.date;
+  }
+  return clearedOn;
+}
+
+export function clearedTests(screens: Screen[], hand: Hand): Cleared[] {
+  const sorted = inOrder(screens);
+  return SCREEN_TESTS.flatMap((test) => {
+    const date = testClearedOn(test, sorted, hand);
+    return date ? [{ key: test.key, label: test.label, date }] : [];
+  });
+}
+
+/** Flaws marked at some assessment and not at the latest, dated when they went. */
+export function clearedInhibitors(assessments: Assessment[]): Cleared[] {
+  const sorted = inOrder(assessments);
+  return BIG_12.flatMap((flaw) => {
+    let marked = false;
+    let date: string | null = null;
+    for (const a of sorted) {
+      if (a.flaws[flaw.key]) {
+        marked = true;
+        date = null;
+      } else if (marked) {
+        marked = false;
+        date = a.date;
+      }
+    }
+    return date ? [{ key: flaw.key, label: flaw.label, date }] : [];
+  });
+}
+
+function clearedWins(input: WinsInput): Win[] {
+  const offer = (kind: "screen" | "inhibitor", c: Cleared, line: string): Win[] => {
+    const metric = `${kind}:${c.key}:${c.date}`;
+    if (c.date < input.launch || highestMark(input.marks, metric) != null) return [];
+    return [{ id: winId(metric, 1), metric, value: 1, date: c.date, line }];
+  };
+  return [
+    ...clearedTests(input.screens, input.hand).flatMap((c) =>
+      offer("screen", c, `${c.label} cleared on the movement screen`),
+    ),
+    ...clearedInhibitors(input.inhibitors).flatMap((c) =>
+      offer("inhibitor", c, `Pitching Inhibitor cleared: ${c.label}`),
+    ),
+  ];
+}
+
 /** Every win still to offer, velocity first with the 5 oz ball at the top. */
 export function pendingWins(input: WinsInput): Win[] {
-  return [...velocityWins(input), ...weightWins(input)];
+  return [...velocityWins(input), ...weightWins(input), ...clearedWins(input)];
 }
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add lib/wins.test.ts lib/wins.ts
git commit -m "Progress reports: cleared tests and inhibitors" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Since-day-one figures

**Files:**
- Create: `lib/sinceDayOne.test.ts`
- Create: `lib/sinceDayOne.ts`

**Interfaces:**
- Consumes: `clearedTests`, `clearedInhibitors`, `startingWeight`, `currentWeight`, `sessionAverage`, `BALL_ORDER`, `round1`.
- Produces: `sinceDayOne(input): SinceDayOne`; `SinceDayOne { velocity: VelocityRow[], weight, cleared: string[], inhibitorsCleared: string[], sessions, checkins }`.

- [ ] **Step 1: Write the failing test**

Create `lib/sinceDayOne.test.ts`:

````ts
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
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks lib/sinceDayOne.test.ts
```

Expected: FAIL. Cannot find module `@/lib/sinceDayOne`.

- [ ] **Step 3: Implement**

Create `lib/sinceDayOne.ts`:

````ts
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
          return v == null ? [] : [round1(v)];
        });
      const tops = read(sBestG);
      if (!tops.length) continue;
      const avgs = read(sessionAverage);
      velocity.push({
        tracker,
        oz,
        startTop: tops[0],
        bestTop: Math.max(...tops),
        startAvg: avgs.length ? avgs[0] : null,
        bestAvg: avgs.length ? Math.max(...avgs) : null,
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
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add lib/sinceDayOne.test.ts lib/sinceDayOne.ts
git commit -m "Progress reports: since-day-one figures" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: The two emails

**Files:**
- Modify: `lib/email.ts`
- Create: `lib/progressEmail.test.ts`

**Interfaces:**
- Consumes: `deliver`, `esc`, `link`, `firstName`, `SIGNATURE` inside `lib/email.ts`.
- Produces: `winsEmailContent(name, WinsEmail)`, `monthlyEmailContent(name, MonthlyEmail)`, `sendWinsEmail(to, name, w)`, `sendMonthlyEmail(to, name, m)`; `WinsEmail { note, lines, url }`, `MonthlyEmail { month, wins, sessions, checkins, url }`.

- [ ] **Step 1: Write the failing test**

Create `lib/progressEmail.test.ts`:

````ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { monthlyEmailContent, winsEmailContent } from "@/lib/email";

const url = "https://velo.test/athletes/a1/progress";

test("the wins email: first name, the coach's line on top, each win, one link", () => {
  const e = winsEmailContent("Sam One", {
    note: "Proud of you.\nKeep going <3",
    lines: ["5 oz mound top speed: 84.2 to 86.0, up 1.8 mph (2.1%)", "Body weight up 5 lb: 150.0 to 155.0 lb"],
    url,
  });
  assert.equal(e.subject, "You're making progress");
  assert.ok(e.text.startsWith("Hi Sam,\n\nProud of you.\nKeep going <3\n\nHere's what you've improved:"), e.text);
  assert.ok(e.text.includes("- 5 oz mound top speed"), e.text);
  assert.ok(e.text.includes(url) && e.text.endsWith("Coach Cole\nFAST Performance, Denver"));
  assert.ok(e.html.includes("Proud of you.<br>Keep going &lt;3"), e.html);
  assert.equal(e.html.split("<li>").length - 1, 2);
  assert.ok(!e.text.includes("One"), "first name only");
});

test("no note leaves no gap", () => {
  const e = winsEmailContent("Sam One", { note: "  ", lines: ["x"], url });
  assert.ok(e.text.startsWith("Hi Sam,\n\nHere's what you've improved:"), e.text);
});

test("the monthly email counts the work and leaves the wins out when there are none", () => {
  const e = monthlyEmailContent("Sam One", { month: "December", wins: [], sessions: 1, checkins: 12, url });
  assert.equal(e.subject, "Your December in Velo Ladder");
  assert.ok(e.text.includes("- 1 session logged\n- 12 check-ins logged"), e.text);
  assert.ok(!e.text.includes("Your wins"), e.text);
  assert.ok(!e.html.includes("Your wins"));
  const w = monthlyEmailContent("Sam One", { month: "December", wins: ["Sway"], sessions: 0, checkins: 1, url });
  assert.ok(w.text.includes("Your wins:\n- Sway"), w.text);
});
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks lib/progressEmail.test.ts
```

Expected: FAIL. The new names do not exist yet (for example `winsEmailContent is not a function`).

- [ ] **Step 3: Implement**

Change `lib/email.ts`:

````diff
--- a/lib/email.ts
+++ b/lib/email.ts
@@ -109,8 +109,9 @@ function replyTo(): string | null {
 }
 
 const firstName = (name: string) => name.trim().split(/\s+/)[0] || "there";
 const signoffHtml = `<p>${SIGNATURE.map(esc).join("<br>")}</p>`;
+const list = (items: string[]) => `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
 const link = (url: string) => `<p><a href="${esc(url)}">${esc(url)}</a></p>`;
 
 export function checkinReminderContent(name: string, checkinUrl: string, stopUrl: string) {
   const first = firstName(name);
@@ -282,4 +283,76 @@ export function coachDigestContent(d: CoachDigest) {
 
 export function sendCoachDigest(to: string, d: CoachDigest): Promise<EmailResult> {
   return deliver(to, coachDigestContent(d));
 }
+
+export type WinsEmail = { note: string; lines: string[]; url: string };
+
+/** The congratulation the coach approves. His own line, if any, goes on top. */
+export function winsEmailContent(name: string, w: WinsEmail) {
+  const first = firstName(name);
+  const note = w.note.trim();
+  const text =
+    [
+      `Hi ${first},`,
+      note,
+      "Here's what you've improved:",
+      w.lines.map((l) => `- ${l}`).join("\n"),
+      `See your progress since day one:\n${w.url}`,
+      SIGNATURE.join("\n"),
+    ]
+      .filter(Boolean)
+      .join("\n\n");
+  const html =
+    `<p>Hi ${esc(first)},</p>` +
+    (note ? `<p>${esc(note).replace(/\n/g, "<br>")}</p>` : "") +
+    `<p>Here&rsquo;s what you&rsquo;ve improved:</p>` +
+    list(w.lines) +
+    `<p>See your progress since day one:</p>` +
+    link(w.url) +
+    signoffHtml;
+  return { subject: "You're making progress", text, html };
+}
+
+export type MonthlyEmail = {
+  /** "October" */
+  month: string;
+  wins: string[];
+  sessions: number;
+  checkins: number;
+  url: string;
+};
+
+const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
+
+export function monthlyEmailContent(name: string, m: MonthlyEmail) {
+  const first = firstName(name);
+  const work = [`${count(m.sessions, "session")} logged`, `${count(m.checkins, "check-in")} logged`];
+  const text =
+    [
+      `Hi ${first},`,
+      `Here's your ${m.month}:`,
+      work.map((l) => `- ${l}`).join("\n"),
+      m.wins.length ? `Your wins:\n${m.wins.map((l) => `- ${l}`).join("\n")}` : "",
+      `See where you started and where you are:\n${m.url}`,
+      SIGNATURE.join("\n"),
+    ]
+      .filter(Boolean)
+      .join("\n\n");
+  const html =
+    `<p>Hi ${esc(first)},</p>` +
+    `<p>Here&rsquo;s your ${esc(m.month)}:</p>` +
+    list(work) +
+    (m.wins.length ? `<p>Your wins:</p>${list(m.wins)}` : "") +
+    `<p>See where you started and where you are:</p>` +
+    link(m.url) +
+    signoffHtml;
+  return { subject: `Your ${m.month} in Velo Ladder`, text, html };
+}
+
+export function sendWinsEmail(to: string, name: string, w: WinsEmail): Promise<EmailResult> {
+  return deliver(to, winsEmailContent(name, w));
+}
+
+export function sendMonthlyEmail(to: string, name: string, m: MonthlyEmail): Promise<EmailResult> {
+  return deliver(to, monthlyEmailContent(name, m));
+}
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add lib/email.ts lib/progressEmail.test.ts
git commit -m "Progress reports: wins and monthly emails" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Reading, sending and remembering

**Files:**
- Modify: `lib/data.ts`
- Create: `lib/progressData.test.ts`
- Create: `lib/progressData.ts`

**Interfaces:**
- Consumes: Tasks 1 to 6; `toSession` (now exported), `listAthletes`, `getAthlete`, `isoDate`, `denverDate`, `SEND_GAP_MS`.
- Produces: `PROGRESS_CAP`, `listPendingWins(now)`, `sendWins({athleteId, ids, note, origin, now, cap})`, `markWins(athleteId, ids, status, now)`, `athleteProgress(athleteId, now)`, `listMonthly({origin, now})`, `skipMonthly(athleteId, now)`, `sendMonthly({origin, now, cap, gapMs})`; types `PendingWins`, `PendingAthlete`, `WinsOutcome`, `AthleteProgress`, `Monthly`, `MonthlyRun`.

- [ ] **Step 1: Write the failing test**

Create `lib/progressData.test.ts`:

````ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* Sending, skipping and the daily limit against a real (PGlite) database. */

process.env.USE_PGLITE = "1";
process.env.DATABASE_URL = "";
const DB_DIR = mkdtempSync(join(tmpdir(), "velo-progress-"));
process.env.PGLITE_DIR = DB_DIR;
after(async () => {
  const { closeDb } = await import("@/lib/db");
  await closeDb();
  rmSync(DB_DIR, { recursive: true, force: true });
});

const NOW = new Date("2027-01-20T19:00:00Z"); // Jan 20, noon in Denver
const ORIGIN = "https://velo.test";

type Sent = { to: string[]; subject: string; text: string };
let sent: Sent[] = [];
let reject = false;

let p: typeof import("@/lib/progressData");
let data: typeof import("@/lib/data");
let sql: typeof import("@/lib/db").sql;

before(async () => {
  const db = await import("@/lib/db");
  sql = db.sql;
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await db.execScript(SCHEMA_SQL);
  await sql`UPDATE progress_launch SET launched_on = '2026-12-14'`;
  data = await import("@/lib/data");
  p = await import("@/lib/progressData");
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (reject) return new Response(JSON.stringify({ message: "rejected" }), { status: 422 });
    sent.push(JSON.parse(String(init?.body)) as Sent);
    return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
  }) as typeof fetch;
});

beforeEach(async () => {
  await sql`DELETE FROM athletes`;
  sent = [];
  reject = false;
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_FROM = "Velo Ladder <invites@example.test>";
});

let n = 0;
async function athlete(o: { claimed?: boolean; email?: string | null } = {}) {
  n += 1;
  const a = await data.createAthlete({
    name: `Kid${n} Test`,
    inviteEmail: o.email === undefined ? `kid${n}@r.test` : o.email,
    password: (o.claimed ?? true) ? "secret1" : null,
  });
  return { id: a.id, email: a.inviteEmail ?? "", name: a.name };
}
const throwAt = (id: string, date: string, mph: number) =>
  data.createSession({
    athleteId: id, type: "mound", date, notes: "", throws: { m5: [70, mph] }, createdBy: "coach@r.test",
  });
/** An athlete with one win waiting: 84.0 in November, 86.0 in January. */
async function winner(o: Parameters<typeof athlete>[0] = {}) {
  const a = await athlete(o);
  await throwAt(a.id, "2026-11-02", 84);
  await throwAt(a.id, "2027-01-05", 86);
  return a;
}
const pending = async () => (await p.listPendingWins(NOW)).athletes;
const idsOf = async (id: string) => (await pending()).find((a) => a.athleteId === id)?.wins.map((w) => w.id) ?? [];
const send = async (id: string, over: { ids?: string[]; note?: string; cap?: number } = {}) =>
  p.sendWins({ athleteId: id, ids: over.ids ?? (await idsOf(id)), note: over.note ?? "", origin: ORIGIN, now: NOW, cap: over.cap });

test("pending wins are listed, and someone without an account is marked for telling in person", async () => {
  const a = await winner();
  const b = await winner({ claimed: false });
  await athlete();
  const list = await pending();
  assert.deepEqual(list.map((x) => [x.athleteId, x.canEmail]), [[a.id, true], [b.id, false]]);
  assert.equal(list[0].wins[0].line, "5 oz mound top speed: 84.0 to 86.0, up 2.0 mph (2.4%)");
});

test("send emails the stored address once, then the win is gone", async () => {
  const a = await winner();
  assert.deepEqual(await send(a.id, { note: "Great work." }), { ok: true, count: 1 });
  assert.deepEqual(sent.map((s) => s.to), [[a.email]]);
  assert.ok(sent[0].text.includes("Great work."));
  assert.ok(sent[0].text.includes(`${ORIGIN}/athletes/${a.id}/progress`));
  assert.deepEqual(await pending(), []);
  assert.deepEqual(await send(a.id, { ids: ["velo:mound:5:top=86"] }), { ok: false, reason: "nothing" });
  assert.equal(sent.length, 1);
});

test("two presses at once send one email", async () => {
  const a = await winner();
  const ids = await idsOf(a.id);
  await Promise.all([send(a.id, { ids }), send(a.id, { ids })]);
  assert.equal(sent.length, 1);
});

test("only the wins the coach saw are sent", async () => {
  const a = await winner();
  const seen = await idsOf(a.id);
  await throwAt(a.id, "2027-01-12", 88);
  assert.deepEqual(await send(a.id, { ids: seen }), { ok: false, reason: "nothing" }, "86 is no longer the best");
  assert.equal((await pending())[0].wins[0].line, "5 oz mound top speed: 84.0 to 88.0, up 4.0 mph (4.8%)");
});

test("a failed email leaves the win waiting and the day's count untouched", async () => {
  const a = await winner();
  reject = true;
  assert.deepEqual(await send(a.id), { ok: false, reason: "send_failed" });
  assert.equal((await pending()).length, 1);
  assert.equal((await p.listPendingWins(NOW)).sentToday, 0);
});

test("the daily limit holds", async () => {
  const a = await winner();
  const b = await winner();
  assert.equal((await send(a.id, { cap: 1 })).ok, true);
  assert.deepEqual(await send(b.id, { cap: 1 }), { ok: false, reason: "limit" });
  assert.equal((await pending()).length, 1, "still waiting");
  assert.equal(p.PROGRESS_CAP, 25);
});

test("no account means no email, and Done records it", async () => {
  const b = await winner({ claimed: false });
  assert.deepEqual(await send(b.id), { ok: false, reason: "cannot_email" });
  assert.equal(await p.markWins(b.id, await idsOf(b.id), "sent", NOW), 1);
  assert.deepEqual(await pending(), []);
  assert.equal(sent.length, 0);
});

test("a skipped win stays away, and the next is measured from it", async () => {
  const a = await winner();
  assert.equal(await p.markWins(a.id, await idsOf(a.id), "skipped", NOW), 1);
  assert.deepEqual(await pending(), []);
  await throwAt(a.id, "2027-01-12", 87);
  assert.equal((await pending())[0].wins[0].line, "5 oz mound top speed: 86.0 to 87.0, up 1.0 mph (1.2%)");
});

test("nothing is sent when email is not set up", async () => {
  const a = await winner();
  const ids = await idsOf(a.id);
  delete process.env.RESEND_API_KEY;
  assert.deepEqual(await send(a.id, { ids }), { ok: false, reason: "not_configured" });
  assert.equal((await pending()).length, 1);
});

test("an athlete's figures come from their own records", async () => {
  const a = await winner();
  const out = (await p.athleteProgress(a.id, NOW))!;
  assert.equal(out.name, a.name);
  assert.deepEqual([out.velocity[0].startTop, out.velocity[0].bestTop, out.sessions], [84, 86, 2]);
  assert.equal(await p.athleteProgress("nobody", NOW), null);
});

/* ---------------- monthly ---------------- */

const FEB = new Date("2027-02-01T19:00:00Z");
const monthly = (now = FEB) => p.listMonthly({ origin: ORIGIN, now });
const sendAll = (cap?: number, now = FEB) => p.sendMonthly({ origin: ORIGIN, now, cap, gapMs: 0 });

test("last month is offered for athletes with an account and some work in it", async () => {
  const a = await winner();
  await send(a.id);
  await winner({ claimed: false });
  const idle = await athlete();
  await throwAt(idle.id, "2026-12-20", 80);
  const out = await monthly();
  assert.equal(out.month, "2027-01");
  assert.equal(out.label, "January");
  assert.deepEqual(out.items.map((i) => i.athleteId), [a.id]);
  assert.ok(out.items[0].text.includes("1 session logged"), out.items[0].text);
  assert.ok(out.items[0].text.includes("84.0 to 86.0"), "the approved win");
});

test("a weight win is left out of the month once the switch is off", async () => {
  const a = await athlete();
  await throwAt(a.id, "2027-01-05", 80);
  await sql`INSERT INTO progress_marks (athlete_id, metric, value, status, line, won_on)
            VALUES (${a.id}, 'weight', 5, 'sent', 'Body weight up 5 lb: 150.0 to 155.0 lb', '2027-01-17')`;
  assert.ok((await monthly()).items[0].text.includes("Body weight"));
  await data.updateAthlete(a.id, { celebrateWeightGain: false });
  assert.ok(!(await monthly()).items[0].text.includes("Body weight"));
});

test("send all sends each once, and a skipped one not at all", async () => {
  const a = await winner();
  const b = await winner();
  assert.equal(await p.skipMonthly(b.id, FEB), true);
  assert.deepEqual(await sendAll(), { configured: true, sent: 1, failed: 0, waiting: 0 });
  assert.deepEqual(await sendAll(), { configured: true, sent: 0, failed: 0, waiting: 0 });
  assert.deepEqual(sent.map((s) => [s.to[0], s.subject]), [[a.email, "Your January in Velo Ladder"]]);
  assert.deepEqual((await monthly()).items, []);
});

test("over the limit waits, and a failure can be tried again", async () => {
  await winner();
  await winner();
  assert.deepEqual(await sendAll(1), { configured: true, sent: 1, failed: 0, waiting: 1 });
  reject = true;
  assert.deepEqual(await sendAll(), { configured: true, sent: 0, failed: 1, waiting: 0 });
  assert.equal((await monthly()).items.length, 1);
});

test("nothing is offered for a month before this arrived", async () => {
  const a = await athlete();
  await throwAt(a.id, "2026-11-05", 80);
  assert.deepEqual((await monthly(new Date("2026-12-20T19:00:00Z"))).items, []);
});
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks lib/progressData.test.ts
```

Expected: FAIL. Cannot find module `@/lib/progressData`.

- [ ] **Step 3: Implement**

Change `lib/data.ts`:

````diff
--- a/lib/data.ts
+++ b/lib/data.ts
@@ -67,9 +67,9 @@ export function isoDate(v: unknown): string {
   if (v instanceof Date) return v.toISOString().slice(0, 10);
   return String(v).slice(0, 10);
 }
 
-function toSession(r: Record<string, unknown>): TrainingSession {
+export function toSession(r: Record<string, unknown>): TrainingSession {
   return {
     id: String(r.id),
     athleteId: String(r.athlete_id),
     type: r.type as TrackerId,
````

Create `lib/progressData.ts`:

````ts
import { sql } from "@/lib/db";
import { getAthlete, isoDate, listAthletes, toSession } from "@/lib/data";
import {
  emailConfigured,
  isEmailAddress,
  monthlyEmailContent,
  sendMonthlyEmail,
  sendWinsEmail,
  type MonthlyEmail,
} from "@/lib/email";
import { denverDate, SEND_GAP_MS } from "@/lib/reminderRules";
import { sinceDayOne, type SinceDayOne } from "@/lib/sinceDayOne";
import { pendingWins, type Win, type WinsInput } from "@/lib/wins";
import type { Athlete } from "@/lib/types";

/* ------------------------------------------------------------------ *
 * Progress reports: reading the data, and remembering what went out
 *
 * No HTTP here. Nothing is sent unless the coach asks, and only ever to the
 * athlete's own stored login email.
 * ------------------------------------------------------------------ */

/** Progress emails a day. Resend allows 100, and reminders may use 70. */
export const PROGRESS_CAP = 25;

type Data = Pick<WinsInput, "sessions" | "weighIns" | "screens" | "inhibitors"> & {
  checkinDates: string[];
  marks: { metric: string; value: number; status: string; line: string; wonOn: string }[];
};

/** Everything the rules read, for several athletes in one go. */
async function load(ids: string[]): Promise<Map<string, Data>> {
  const out = new Map<string, Data>(
    ids.map((id) => [id, { sessions: [], weighIns: [], checkinDates: [], screens: [], inhibitors: [], marks: [] }]),
  );
  type Row = Record<string, unknown>;
  const [sessions, recovery, screens, delivery, marks] = (await Promise.all([
    sql`SELECT * FROM training_sessions WHERE athlete_id = ANY(${ids}) ORDER BY date, id`,
    sql`SELECT athlete_id, date, body_weight FROM recovery_entries WHERE athlete_id = ANY(${ids}) ORDER BY date`,
    sql`SELECT athlete_id, date, results FROM movement_screens WHERE athlete_id = ANY(${ids}) ORDER BY date`,
    sql`SELECT athlete_id, date, flaws FROM delivery_screens WHERE athlete_id = ANY(${ids}) ORDER BY date`,
    sql`SELECT athlete_id, metric, value, status, line, won_on FROM progress_marks
        WHERE athlete_id = ANY(${ids}) ORDER BY id`,
  ])) as Row[][];
  const of = (r: Row) => out.get(String(r.athlete_id))!;
  for (const r of sessions) of(r).sessions.push(toSession(r));
  for (const r of recovery) {
    const date = isoDate(r.date);
    of(r).checkinDates.push(date);
    if (r.body_weight != null) of(r).weighIns.push({ date, lb: Number(r.body_weight) });
  }
  for (const r of screens)
    of(r).screens.push({ date: isoDate(r.date), results: (r.results ?? {}) as Record<string, string> });
  for (const r of delivery)
    of(r).inhibitors.push({ date: isoDate(r.date), flaws: (r.flaws ?? {}) as Record<string, boolean> });
  for (const r of marks)
    of(r).marks.push({
      metric: String(r.metric),
      value: Number(r.value),
      status: String(r.status),
      line: String(r.line),
      wonOn: isoDate(r.won_on),
    });
  return out;
}

async function launchDate(): Promise<string | null> {
  const [row] = (await sql`SELECT launched_on FROM progress_launch`) as { launched_on: unknown }[];
  return row ? isoDate(row.launched_on) : null;
}

const canEmail = (a: Athlete) => a.hasPassword && !!a.inviteEmail && isEmailAddress(a.inviteEmail);

const winsFor = (a: Athlete, d: Data, launch: string, today: string): Win[] =>
  pendingWins({ ...d, launch, today, hand: a.hand, celebrateWeightGain: a.celebrateWeightGain });

async function sentToday(today: string): Promise<number> {
  const [{ n }] = (await sql`
    SELECT count(*)::int AS n FROM progress_sends
    WHERE sent_on = ${today}::date AND status IN ('claimed', 'sent')
  `) as { n: number }[];
  return n;
}

/* ---------------- wins ---------------- */

export interface PendingAthlete {
  athleteId: string;
  name: string;
  /** False: no account or no email, so the coach tells them in person. */
  canEmail: boolean;
  wins: { id: string; line: string; date: string }[];
}
export interface PendingWins {
  athletes: PendingAthlete[];
  sentToday: number;
  cap: number;
}

export async function listPendingWins(now = new Date()): Promise<PendingWins> {
  const today = denverDate(now);
  const launch = await launchDate();
  const out: PendingWins = { athletes: [], sentToday: await sentToday(today), cap: PROGRESS_CAP };
  if (!launch) return out;
  const athletes = await listAthletes();
  const data = await load(athletes.map((a) => a.id));
  for (const a of athletes) {
    const wins = winsFor(a, data.get(a.id)!, launch, today);
    if (wins.length)
      out.athletes.push({
        athleteId: a.id,
        name: a.name,
        canEmail: canEmail(a),
        wins: wins.map((w) => ({ id: w.id, line: w.line, date: w.date })),
      });
  }
  return out;
}

/**
 * The wins still pending for one athlete, narrowed to the ones the coach saw.
 * Worked out again here, so nothing a browser sends becomes the text of a win.
 */
async function chosen(athleteId: string, ids: string[], now: Date) {
  const today = denverDate(now);
  const launch = await launchDate();
  const athlete = await getAthlete(athleteId);
  if (!launch || !athlete || athlete.archived) return null;
  const data = (await load([athleteId])).get(athleteId)!;
  const wins = winsFor(athlete, data, launch, today).filter((w) => ids.includes(w.id));
  return { athlete, wins, today };
}

/**
 * Remember wins as sent or skipped. One statement, so of two presses at the
 * same moment only one gets any rows back.
 */
async function remember(athleteId: string, wins: Win[], status: "sent" | "skipped") {
  if (!wins.length) return [];
  return (await sql`
    INSERT INTO progress_marks (athlete_id, metric, value, status, line, won_on)
    SELECT ${athleteId}, w.metric, w.value, ${status}, w.line, w.date::date
    FROM jsonb_to_recordset(${JSON.stringify(wins)}::jsonb)
      AS w(metric text, value numeric, line text, date text)
    ON CONFLICT (athlete_id, metric, value) DO NOTHING
    RETURNING id, line
  `) as { id: string | number; line: string }[];
}

export type WinsOutcome =
  | { ok: true; count: number }
  | { ok: false; reason: "nothing" | "limit" | "cannot_email" | "not_configured" | "send_failed" };

export async function sendWins({
  athleteId,
  ids,
  note,
  origin,
  now = new Date(),
  cap = PROGRESS_CAP,
}: {
  athleteId: string;
  ids: string[];
  note: string;
  origin: string;
  now?: Date;
  cap?: number;
}): Promise<WinsOutcome> {
  if (!emailConfigured()) return { ok: false, reason: "not_configured" };
  const found = await chosen(athleteId, ids, now);
  if (!found?.wins.length) return { ok: false, reason: "nothing" };
  const { athlete, wins, today } = found;
  if (!canEmail(athlete)) return { ok: false, reason: "cannot_email" };
  if ((await sentToday(today)) >= cap) return { ok: false, reason: "limit" };

  // Marked before sending, so a second press finds nothing left.
  const marked = await remember(athlete.id, wins, "sent");
  if (!marked.length) return { ok: false, reason: "nothing" };
  const [send] = (await sql`
    INSERT INTO progress_sends (athlete_id, kind, period, sent_on)
    VALUES (${athlete.id}, 'wins', ${today}, ${today}::date)
    RETURNING id
  `) as { id: string | number }[];

  const texts = new Set(marked.map((m) => m.line));
  const res = await sendWinsEmail(athlete.inviteEmail!, athlete.name, {
    note,
    lines: wins.filter((w) => texts.has(w.line)).map((w) => w.line),
    url: `${origin}/athletes/${athlete.id}/progress`,
  });
  if (!res.sent) {
    // Nothing went out, so the wins are offered again and the day's count is given back.
    await sql`DELETE FROM progress_marks WHERE id = ANY(${marked.map((m) => String(m.id))}::bigint[])`;
    await sql`DELETE FROM progress_sends WHERE id = ${String(send.id)}`;
    return { ok: false, reason: "send_failed" };
  }
  await sql`UPDATE progress_sends SET status = 'sent' WHERE id = ${String(send.id)}`;
  return { ok: true, count: marked.length };
}

/** "skipped": the coach passed on them. "sent": he told the athlete himself. */
export async function markWins(
  athleteId: string,
  ids: string[],
  status: "sent" | "skipped",
  now = new Date(),
): Promise<number> {
  const found = await chosen(athleteId, ids, now);
  if (!found) return 0;
  return (await remember(found.athlete.id, found.wins, status)).length;
}

/* ---------------- since day one ---------------- */

export type AthleteProgress = SinceDayOne & { name: string };

export async function athleteProgress(athleteId: string, now = new Date()): Promise<AthleteProgress | null> {
  const a = await getAthlete(athleteId);
  if (!a || a.archived) return null;
  const d = (await load([a.id])).get(a.id)!;
  return {
    name: a.name,
    ...sinceDayOne({ ...d, today: denverDate(now), hand: a.hand, checkins: d.checkinDates.length }),
  };
}

/* ---------------- monthly summaries ---------------- */

export interface MonthlyItem {
  athleteId: string;
  name: string;
  /** The email as it will read. */
  text: string;
}
export interface Monthly {
  /** "2026-12" */
  month: string;
  /** "December" */
  label: string;
  items: MonthlyItem[];
  sentToday: number;
  cap: number;
}

export function previousMonth(today: string): string {
  const [y, m] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

const monthName = (month: string) =>
  new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(`${month}-15T12:00:00Z`));

/** Last month's summaries still to send or skip. */
async function due(origin: string, now: Date) {
  const month = previousMonth(denverDate(now));
  const label = monthName(month);
  const out: { athlete: Athlete; email: MonthlyEmail }[] = [];
  const launch = await launchDate();
  // Nothing before the month this arrived in.
  if (!launch || month < launch.slice(0, 7)) return { month, label, out };

  const done = new Set(
    ((await sql`SELECT athlete_id FROM progress_sends WHERE kind = 'monthly' AND period = ${month}`) as {
      athlete_id: string;
    }[]).map((r) => r.athlete_id),
  );
  const athletes = (await listAthletes()).filter((a) => canEmail(a) && !done.has(a.id));
  const data = await load(athletes.map((a) => a.id));
  const inMonth = (date: string) => date.startsWith(month);
  for (const athlete of athletes) {
    const d = data.get(athlete.id)!;
    const sessions = d.sessions.filter((s) => inMonth(s.date)).length;
    const checkins = d.checkinDates.filter(inMonth).length;
    if (!sessions && !checkins) continue;
    const wins = d.marks
      .filter((m) => m.status === "sent" && inMonth(m.wonOn))
      // Switched off means nothing congratulates a gain that was not wanted.
      .filter((m) => athlete.celebrateWeightGain || m.metric !== "weight")
      .map((m) => m.line);
    out.push({
      athlete,
      email: { month: label, wins, sessions, checkins, url: `${origin}/athletes/${athlete.id}/progress` },
    });
  }
  return { month, label, out };
}

export async function listMonthly({ origin, now = new Date() }: { origin: string; now?: Date }): Promise<Monthly> {
  const { month, label, out } = await due(origin, now);
  return {
    month,
    label,
    items: out.map(({ athlete, email }) => ({
      athleteId: athlete.id,
      name: athlete.name,
      text: monthlyEmailContent(athlete.name, email).text,
    })),
    sentToday: await sentToday(denverDate(now)),
    cap: PROGRESS_CAP,
  };
}

/** One row per athlete and month: null when it is already sent or skipped. */
async function claimMonth(athleteId: string, month: string, today: string, status: "claimed" | "skipped") {
  const [row] = (await sql`
    INSERT INTO progress_sends (athlete_id, kind, period, sent_on, status)
    VALUES (${athleteId}, 'monthly', ${month}, ${today}::date, ${status})
    ON CONFLICT (athlete_id, period) WHERE kind = 'monthly' DO NOTHING
    RETURNING id
  `) as { id: string | number }[];
  return row ? String(row.id) : null;
}

export async function skipMonthly(athleteId: string, now = new Date()): Promise<boolean> {
  const athlete = await getAthlete(athleteId);
  if (!athlete) return false;
  const today = denverDate(now);
  return (await claimMonth(athlete.id, previousMonth(today), today, "skipped")) !== null;
}

export type MonthlyRun = { configured: boolean; sent: number; failed: number; waiting: number };

export async function sendMonthly({
  origin,
  now = new Date(),
  cap = PROGRESS_CAP,
  gapMs = SEND_GAP_MS,
}: {
  origin: string;
  now?: Date;
  cap?: number;
  gapMs?: number;
}): Promise<MonthlyRun> {
  const run: MonthlyRun = { configured: emailConfigured(), sent: 0, failed: 0, waiting: 0 };
  if (!run.configured) return run;
  const today = denverDate(now);
  const { month, out } = await due(origin, now);
  for (const [i, { athlete, email }] of out.entries()) {
    if ((await sentToday(today)) >= cap) {
      run.waiting = out.length - i;
      break;
    }
    const id = await claimMonth(athlete.id, month, today, "claimed");
    if (id === null) continue;
    const res = await sendMonthlyEmail(athlete.inviteEmail!, athlete.name, email);
    if (res.sent) {
      await sql`UPDATE progress_sends SET status = 'sent' WHERE id = ${id}`;
      run.sent++;
    } else {
      // Given back, so it can be tried again.
      await sql`DELETE FROM progress_sends WHERE id = ${id}`;
      run.failed++;
    }
    if (gapMs) await new Promise((r) => setTimeout(r, gapMs));
  }
  return run;
}
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add lib/data.ts lib/progressData.test.ts lib/progressData.ts
git commit -m "Progress reports: sending, skipping and the daily limit" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 8: API routes and the sign-in return link

**Files:**
- Create: `app/api/athletes/[id]/progress/route.ts`
- Create: `app/api/progress/monthly/route.ts`
- Create: `app/api/progress/wins/route.ts`
- Modify: `lib/athleteWire.test.ts`
- Modify: `lib/checkin.test.ts`
- Modify: `lib/checkin.ts`
- Create: `lib/progressRoute.test.ts`

**Interfaces:**
- Consumes: Everything `lib/progressData.ts` produces; `getScope`, `canSeeAthlete`, `appOrigin`, `lib/http`.
- Produces: `GET/POST /api/progress/wins` (POST `{action: send|skip|done, athleteId, ids, note?}`), `GET/POST /api/progress/monthly` (POST `{action: send}` or `{action: skip, athleteId}`), `GET /api/athletes/{id}/progress`; `safeNext` accepts `/athletes/{id}/progress`.

- [ ] **Step 1: Write the failing test**

Change `lib/athleteWire.test.ts`:

````diff
--- a/lib/athleteWire.test.ts
+++ b/lib/athleteWire.test.ts
@@ -359,8 +359,14 @@ test("seed a database and sweep every GET route as each role", async () => {
     for (const r of asAthlete)
       console.log(`  ${String(r.status).padEnd(4)} ${r.body.length.toString().padStart(6)}b  ${r.file}`);
 });
 
+test("the body weight switch never reaches the athlete", () => {
+  swept();
+  for (const r of asAthlete)
+    assert.equal(r.body.includes("celebrateWeightGain"), false, `${r.file} (${r.status}) sent the coach's switch`);
+});
+
 test("no coach-only note reaches the athlete on any route", () => {
   swept();
   for (const r of asAthlete) {
     assert.equal(
````

Change `lib/checkin.test.ts`:

````diff
--- a/lib/checkin.test.ts
+++ b/lib/checkin.test.ts
@@ -14,8 +14,17 @@ test("only the check-in address survives a sign-in; everything else goes home",
 });
 
 const athlete: Scope = { role: "athlete", email: "p@x.test", athleteIds: ["kid-1", "kid-2"] };
 
+test("a progress link from an email survives a sign-in too", () => {
+  assert.equal(safeNext("/athletes/1f2e-99/progress"), "/athletes/1f2e-99/progress");
+  for (const bad of [
+    "/athletes//progress", "/athletes/x/progress/../..", "/athletes/x/progress?next=//evil.test",
+    "/athletes/a/b/progress", "https://evil.test/athletes/x/progress",
+  ])
+    assert.equal(safeNext(bad), "/", bad);
+});
+
 test("signed out goes to sign in and comes back", () => {
   assert.equal(checkinDestination(null, "kid-2"), "/login?next=%2Fcheckin%3Fa%3Dkid-2");
   assert.equal(checkinDestination(null), "/login?next=%2Fcheckin");
 });
````

Create `lib/progressRoute.test.ts`:

````ts
import { test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* Who may call the progress routes, and what they refuse. */

process.env.USE_PGLITE = "1";
process.env.DATABASE_URL = "";
const DB_DIR = mkdtempSync(join(tmpdir(), "velo-progress-route-"));
process.env.PGLITE_DIR = DB_DIR;
process.env.COACH_EMAILS = "coach@r.test";
delete process.env.RESEND_API_KEY;
after(async () => {
  const { closeDb } = await import("@/lib/db");
  await closeDb();
  rmSync(DB_DIR, { recursive: true, force: true });
});

let signedInAs: string | null = "coach@r.test";
mock.module("@/lib/auth", {
  exports: { auth: async () => (signedInAs ? { user: { email: signedInAs } } : null) },
} as Parameters<typeof mock.module>[1]);

let wins: typeof import("../app/api/progress/wins/route");
let monthly: typeof import("../app/api/progress/monthly/route");
let one: typeof import("../app/api/athletes/[id]/progress/route");
let mine = "";
let theirs = "";

before(async () => {
  const db = await import("@/lib/db");
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await db.execScript(SCHEMA_SQL);
  const data = await import("@/lib/data");
  mine = (await data.createAthlete({ name: "Sam One", inviteEmail: "sam@r.test" })).id;
  theirs = (await data.createAthlete({ name: "Pat Two", inviteEmail: "pat@r.test" })).id;
  wins = await import("../app/api/progress/wins/route");
  monthly = await import("../app/api/progress/monthly/route");
  one = await import("../app/api/athletes/[id]/progress/route");
});

const get = () => new Request("http://r.test/api");
const post = (body: unknown) => new Request("http://r.test/api", { method: "POST", body: JSON.stringify(body) });
const progress = async (id: string) => (await one.GET(get(), { params: Promise.resolve({ id }) })).status;

test("wins and monthly summaries are the coach's alone", async () => {
  for (const [who, status] of [["sam@r.test", 403], [null, 401]] as const) {
    signedInAs = who;
    assert.equal((await wins.GET()).status, status);
    assert.equal((await wins.POST(post({ action: "skip", athleteId: mine, ids: ["x"] }))).status, status);
    assert.equal((await monthly.GET(get())).status, status);
    assert.equal((await monthly.POST(post({ action: "send" }))).status, status);
  }
  signedInAs = "coach@r.test";
  assert.equal((await wins.GET()).status, 200);
  assert.equal((await monthly.GET(get())).status, 200);
});

test("an athlete reads their own page and nobody else's", async () => {
  signedInAs = "sam@r.test";
  assert.equal(await progress(mine), 200);
  assert.equal(await progress(theirs), 403);
  signedInAs = null;
  assert.equal(await progress(mine), 401);
  signedInAs = "coach@r.test";
  assert.equal(await progress(theirs), 200);
  assert.equal(await progress("nobody"), 404);
});

test("the routes refuse what they can't act on", async () => {
  const status = async (body: unknown) => (await wins.POST(post(body))).status;
  assert.equal(await status(null), 400);
  assert.equal(await status({ action: "delete", athleteId: mine, ids: ["x"] }), 400);
  assert.equal(await status({ action: "send", athleteId: mine, ids: [] }), 400);
  assert.equal(await status({ action: "send", athleteId: mine, ids: ["x"], note: "a".repeat(501) }), 400);
  assert.equal((await monthly.POST(post({ action: "skip" }))).status, 400);

  const refused = await wins.POST(post({ action: "send", athleteId: mine, ids: ["x"] }));
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, "Email isn't set up, so nothing was sent.");
  assert.equal((await monthly.POST(post({ action: "send" }))).status, 409);
});
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks lib/athleteWire.test.ts lib/checkin.test.ts lib/progressRoute.test.ts
```

Expected: FAIL. The route modules do not exist and `safeNext` returns `/` for a progress link. (`lib/athleteWire.test.ts` already passes; it guards the new routes.)

- [ ] **Step 3: Implement**

Create `app/api/athletes/[id]/progress/route.ts`:

````ts
import { getScope, canSeeAthlete } from "@/lib/scope";
import { athleteProgress } from "@/lib/progressData";
import { json, unauthorized, forbidden, notFound, guard } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** "Since day one": the athlete's own figures, for them or the coach. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (!canSeeAthlete(scope, id)) return forbidden();
  return guard(async () => {
    const out = await athleteProgress(id);
    return out ? json(out) : notFound();
  }, "Loading the progress report failed");
}
````

Create `app/api/progress/monthly/route.ts`:

````ts
import { getScope } from "@/lib/scope";
import { listMonthly, sendMonthly, skipMonthly } from "@/lib/progressData";
import { appOrigin } from "@/lib/origin";
import { json, unauthorized, forbidden, badRequest, guard } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (scope.role !== "coach") return forbidden();
  return guard(
    async () => json(await listMonthly({ origin: appOrigin(request) })),
    "Loading the monthly summaries failed",
  );
}

export async function POST(request: Request) {
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (scope.role !== "coach") return forbidden();

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;
  const athleteId = typeof body?.athleteId === "string" ? body.athleteId : "";
  if (action !== "send" && action !== "skip") return badRequest("Unknown action");
  if (action === "skip" && !athleteId) return badRequest("Nothing was chosen");

  return guard(async () => {
    if (action === "skip") return json({ ok: await skipMonthly(athleteId) });
    const run = await sendMonthly({ origin: appOrigin(request) });
    return run.configured ? json(run) : json({ error: "Email isn't set up, so nothing was sent." }, 409);
  }, "Updating the monthly summaries failed");
}
````

Create `app/api/progress/wins/route.ts`:

````ts
import { getScope } from "@/lib/scope";
import { listPendingWins, markWins, sendWins, type WinsOutcome } from "@/lib/progressData";
import { appOrigin } from "@/lib/origin";
import { json, unauthorized, forbidden, badRequest, guard } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The longest line the coach can put on top of an email. */
const MAX_NOTE = 500;

type Refusal = Extract<WinsOutcome, { ok: false }>["reason"];
const REFUSALS: Record<Refusal, string> = {
  nothing: "Nothing left to send there. The list has been refreshed.",
  limit: "Today's progress emails are used up. These can go tomorrow.",
  cannot_email: "No account or email yet. Tell them in person and press Done.",
  not_configured: "Email isn't set up, so nothing was sent.",
  send_failed: "The email didn't go. The wins are still here.",
};

export async function GET() {
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (scope.role !== "coach") return forbidden();
  return guard(async () => json(await listPendingWins()), "Loading the wins failed");
}

export async function POST(request: Request) {
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (scope.role !== "coach") return forbidden();

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;
  const athleteId = typeof body?.athleteId === "string" ? body.athleteId : "";
  const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
  if (action !== "send" && action !== "skip" && action !== "done") return badRequest("Unknown action");
  if (!athleteId || !ids.length) return badRequest("Nothing was chosen");
  const note = typeof body?.note === "string" ? body.note : "";
  if (note.length > MAX_NOTE) return badRequest(`Keep the note under ${MAX_NOTE} characters`);

  return guard(async () => {
    if (action !== "send") {
      const count = await markWins(athleteId, ids, action === "skip" ? "skipped" : "sent");
      return json({ ok: true, count });
    }
    const out = await sendWins({ athleteId, ids, note, origin: appOrigin(request) });
    return out.ok ? json(out) : json({ error: REFUSALS[out.reason] }, 409);
  }, "Updating the wins failed");
}
````

Change `lib/checkin.ts`:

````diff
--- a/lib/checkin.ts
+++ b/lib/checkin.ts
@@ -1,12 +1,15 @@
 import type { Scope } from "@/lib/types";
 
 /*
- * Where to go after signing in. Only the check-in link is honoured, matched
- * whole, so the login page can never be used to send someone to another site.
+ * Where to go after signing in. Only the links we email are honoured, each
+ * matched whole, so the login page can never be used to send someone to
+ * another site.
  */
+const EMAILED = /^\/(checkin(\?a=[A-Za-z0-9-]+)?|athletes\/[A-Za-z0-9-]+\/progress)$/;
+
 export function safeNext(v: unknown): string {
-  return typeof v === "string" && /^\/checkin(\?a=[A-Za-z0-9-]+)?$/.test(v) ? v : "/";
+  return typeof v === "string" && EMAILED.test(v) ? v : "/";
 }
 
 /** Where the link in the daily reminder leads, for whoever opened it. */
 export function checkinDestination(scope: Scope | null, athleteId?: string): string {
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add "app/api/athletes/[id]/progress/route.ts" app/api/progress/monthly/route.ts app/api/progress/wins/route.ts lib/athleteWire.test.ts lib/checkin.test.ts lib/checkin.ts lib/progressRoute.test.ts
git commit -m "Progress reports: API routes" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Homepage: Wins to send and monthly summaries

**Files:**
- Modify: `app/globals.css`
- Modify: `components/Dashboard.tsx`
- Create: `components/MonthlySummaries.tsx`
- Create: `components/ProgressHome.test.tsx`
- Create: `components/WinsToSend.tsx`

**Interfaces:**
- Consumes: The two coach routes from Task 8 and their types.
- Produces: `<WinsToSend />`, `<MonthlySummaries />`, both in `Dashboard`; CSS classes `wins`, `wins-athlete`, `wins-list`, `wins-actions`, `mail-preview`.

- [ ] **Step 1: Write the failing test**

Create `components/ProgressHome.test.tsx`:

````tsx
import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { withSwr } from "./testSwr";
import WinsToSend from "./WinsToSend";
import MonthlySummaries from "./MonthlySummaries";

beforeEach(() => cleanup());

const WINS = {
  sentToday: 0,
  cap: 25,
  athletes: [
    { athleteId: "a", name: "Sam One", canEmail: true, wins: [
      { id: "w1", line: "5 oz mound top speed: 84.0 to 86.0", date: "2027-01-05" },
      { id: "w2", line: "Body weight up 5 lb", date: "2027-01-17" },
    ] },
    { athleteId: "b", name: "Pat Two", canEmail: false, wins: [{ id: "w3", line: "Sway", date: "2027-01-05" }] },
  ],
};
const MONTHLY = {
  month: "2027-01", label: "January", sentToday: 0, cap: 25,
  items: [{ athleteId: "a", name: "Sam One", text: "Hi Sam,\n\nHere's your January:" }],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Records each POST; every GET answers with `after`. */
function stub(after: unknown, answer: () => Response = () => json({ ok: true })) {
  const calls: unknown[] = [];
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (init?.method !== "POST") return json(after);
    calls.push(JSON.parse(String(init.body)));
    return answer();
  }) as typeof fetch;
  return calls;
}
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await new Promise((r) => setTimeout(r, 30));
  });
};
const showWins = (data: unknown = WINS) => render(withSwr({ "/api/progress/wins": data }, <WinsToSend />));

test("send posts the wins on screen with the note", async () => {
  const calls = stub(WINS);
  showWins();
  fireEvent.change(screen.getByRole("textbox", { name: "Note to Sam One" }), { target: { value: "Nice." } });
  await click("Send to Sam");
  assert.deepEqual(calls, [{ action: "send", athleteId: "a", ids: ["w1", "w2"], note: "Nice." }]);
});

test("skip takes one win, and Done is offered where there is no account", async () => {
  const calls = stub(WINS);
  showWins();
  await click("Skip Body weight up 5 lb for Sam One");
  await click("Done");
  assert.deepEqual(calls, [
    { action: "skip", athleteId: "a", ids: ["w2"], note: "" },
    { action: "done", athleteId: "b", ids: ["w3"], note: "" },
  ]);
  assert.ok(document.body.textContent!.includes("Tell them in person"));
  assert.equal(screen.queryByRole("button", { name: "Send to Pat" }), null);
});

test("a refusal is shown in the server's words", async () => {
  stub(WINS, () => json({ error: "The email didn't go. The wins are still here." }, 409));
  showWins();
  await click("Send to Sam");
  assert.equal(screen.getByRole("alert").textContent, "The email didn't go. The wins are still here.");
});

test("at the daily limit Send is off and the card says why", () => {
  showWins({ ...WINS, sentToday: 25 });
  assert.equal((screen.getByRole("button", { name: "Send to Sam" }) as HTMLButtonElement).disabled, true);
  assert.ok(document.body.textContent!.includes("progress emails are used"));
});

test("nothing waiting shows nothing", () => {
  showWins({ athletes: [], sentToday: 0, cap: 25 });
  render(withSwr({ "/api/progress/monthly": { ...MONTHLY, items: [] } }, <MonthlySummaries />));
  assert.equal(document.body.textContent, "");
});

test("a summary can be read, and Send all says what happened", async () => {
  const calls = stub({ ...MONTHLY, items: [] }, () => json({ configured: true, sent: 1, failed: 0, waiting: 2 }));
  render(withSwr({ "/api/progress/monthly": MONTHLY }, <MonthlySummaries />));
  await click("Read Sam One’s summary");
  assert.ok(document.querySelector(".mail-preview")!.textContent!.startsWith("Hi Sam,"));
  await click("Send all");
  assert.deepEqual(calls, [{ action: "send" }]);
  assert.equal(screen.getByRole("status").textContent, "1 sent · 2 waiting for tomorrow (daily limit)");
  cleanup();
});
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks components/ProgressHome.test.tsx
```

Expected: FAIL. Cannot find module `./WinsToSend`.

- [ ] **Step 3: Implement**

Change `app/globals.css`:

````diff
--- a/app/globals.css
+++ b/app/globals.css
@@ -1406,8 +1406,51 @@ table.roster-table {
 }
 .reminder-status.warn {
   color: var(--bad);
 }
+.wins {
+  margin-bottom: 16px;
+}
+.wins-athlete {
+  border-top: 1px solid var(--line);
+  padding: 12px 0;
+}
+.wins-list {
+  list-style: none;
+  margin: 8px 0;
+  padding: 0;
+}
+.wins-list li {
+  display: flex;
+  flex-wrap: wrap;
+  align-items: center;
+  justify-content: space-between;
+  gap: 8px;
+  padding: 3px 0;
+  font-size: 14px;
+  font-variant-numeric: tabular-nums;
+}
+.wins-actions {
+  display: flex;
+  flex-wrap: wrap;
+  align-items: center;
+  gap: 8px;
+}
+.wins-actions .tin {
+  flex: 1 1 220px;
+  min-width: 0;
+}
+.mail-preview {
+  flex-basis: 100%;
+  margin: 4px 0 8px;
+  padding: 10px 12px;
+  border: 1px solid var(--line);
+  border-radius: 8px;
+  font-family: var(--font-body), system-ui, sans-serif;
+  font-size: 13px;
+  white-space: pre-wrap;
+  overflow-wrap: anywhere;
+}
 .snapshot {
   display: grid;
   grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
   gap: 10px;
````

Change `components/Dashboard.tsx`:

````diff
--- a/components/Dashboard.tsx
+++ b/components/Dashboard.tsx
@@ -12,11 +12,13 @@ import CustomizeDashboard, {
   type WidgetId,
   setWidgets,
   useWidgets,
 } from "./CustomizeDashboard";
+import MonthlySummaries from "./MonthlySummaries";
 import QuickStart from "./QuickStart";
 import ReminderStatusLine from "./ReminderStatusLine";
 import { useScreeningDue, screeningDueLabel } from "./RetestPrompt";
+import WinsToSend from "./WinsToSend";
 
 export default function Dashboard() {
   const { data, isLoading } = useSWR<DashboardData>("/api/dashboard", fetcher);
   const on = useWidgets();
@@ -44,8 +46,10 @@ export default function Dashboard() {
 
       {data && (
         <>
           <ReminderStatusLine status={data.reminders} />
+          <WinsToSend />
+          <MonthlySummaries />
 
           {shown("snapshot") && <Snapshot data={data} />}
 
           {(shown("leaderboard") || shown("prs") || shown("setbacks")) && (
````

Create `components/MonthlySummaries.tsx`:

````tsx
"use client";

import { useState } from "react";
import useSWR from "swr";
import type { Monthly, MonthlyRun } from "@/lib/progressData";
import { api, ApiError, fetcher } from "@/lib/fetcher";

/** Last month's emails, each readable and skippable. Nothing sends by itself. */
export default function MonthlySummaries() {
  const { data, mutate } = useSWR<Monthly>("/api/progress/monthly", fetcher);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  if (!data || (!data.items.length && !result)) return null;

  const post = async <T,>(body: unknown): Promise<T | null> => {
    setBusy(true);
    setResult(null);
    let out: T | null = null;
    try {
      out = await api<T>("/api/progress/monthly", "POST", body);
    } catch (e) {
      setResult(e instanceof ApiError ? e.message : "Something went wrong");
    }
    await mutate().catch(() => {});
    setBusy(false);
    return out;
  };

  const sendAll = async () => {
    const run = await post<MonthlyRun>({ action: "send" });
    if (!run) return;
    const parts = [`${run.sent} sent`];
    if (run.failed) parts.push(`${run.failed} failed`);
    if (run.waiting) parts.push(`${run.waiting} waiting for tomorrow (daily limit)`);
    setResult(parts.join(" · "));
  };

  return (
    <section className="card pad wins">
      <div className="sec-h">
        <h3>{data.label} summaries</h3>
        <span className="sub">{data.items.length} to send</span>
      </div>
      {data.sentToday >= data.cap && (
        <p className="reminder-status warn">
          Today’s {data.cap} progress emails are used. The rest can go tomorrow.
        </p>
      )}
      <ul className="wins-list">
        {data.items.map((i) => (
          <li key={i.athleteId}>
            <span>{i.name}</span>
            <span className="wins-actions">
              <button
                className="btn sm"
                aria-expanded={open === i.athleteId}
                aria-label={`Read ${i.name}’s summary`}
                onClick={() => setOpen(open === i.athleteId ? null : i.athleteId)}
              >
                Read
              </button>
              <button
                className="btn sm ghost"
                disabled={busy}
                aria-label={`Skip ${i.name}’s summary`}
                onClick={() => post({ action: "skip", athleteId: i.athleteId })}
              >
                Skip
              </button>
            </span>
            {open === i.athleteId && <pre className="mail-preview">{i.text}</pre>}
          </li>
        ))}
      </ul>
      {data.items.length > 0 && (
        <button className="btn primary" disabled={busy || data.sentToday >= data.cap} onClick={sendAll}>
          Send all
        </button>
      )}
      {result && (
        <p className="reminder-status" role="status">
          {result}
        </p>
      )}
    </section>
  );
}
````

Create `components/WinsToSend.tsx`:

````tsx
"use client";

import { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import type { PendingAthlete, PendingWins } from "@/lib/progressData";
import { api, ApiError, fetcher } from "@/lib/fetcher";

/** Improvements waiting for the coach: nothing goes out until he presses Send. */
export default function WinsToSend() {
  const { data, mutate } = useSWR<PendingWins>("/api/progress/wins", fetcher);
  if (!data?.athletes.length) return null;
  const capped = data.sentToday >= data.cap;
  return (
    <section className="card pad wins">
      <div className="sec-h">
        <h3>Wins to send</h3>
        <span className="sub">
          {data.athletes.length} athlete{data.athletes.length === 1 ? "" : "s"}
        </span>
      </div>
      {capped && (
        <p className="reminder-status warn">
          Today’s {data.cap} progress emails are used. The rest can go tomorrow.
        </p>
      )}
      {data.athletes.map((a) => (
        <AthleteWins key={a.athleteId} athlete={a} capped={capped} refresh={() => mutate()} />
      ))}
    </section>
  );
}

function AthleteWins({
  athlete,
  capped,
  refresh,
}: {
  athlete: PendingAthlete;
  capped: boolean;
  refresh: () => Promise<unknown>;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = athlete.name.trim().split(/\s+/)[0];

  const act = async (action: "send" | "skip" | "done", ids: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/progress/wins", "POST", { action, athleteId: athlete.athleteId, ids, note });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
    }
    await refresh().catch(() => {});
    setBusy(false);
  };
  const all = athlete.wins.map((w) => w.id);

  return (
    <div className="wins-athlete">
      <Link href={`/athletes/${athlete.athleteId}`} className="name-link">
        {athlete.name}
      </Link>
      <ul className="wins-list">
        {athlete.wins.map((w) => (
          <li key={w.id}>
            <span>{w.line}</span>
            <button
              className="btn sm ghost"
              disabled={busy}
              onClick={() => act("skip", [w.id])}
              aria-label={`Skip ${w.line} for ${athlete.name}`}
            >
              Skip
            </button>
          </li>
        ))}
      </ul>
      {athlete.canEmail ? (
        <div className="wins-actions">
          <input
            className="tin"
            placeholder="Add a line from you (optional)"
            aria-label={`Note to ${athlete.name}`}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button className="btn sm primary" disabled={busy || capped} onClick={() => act("send", all)}>
            Send to {first}
          </button>
        </div>
      ) : (
        <div className="wins-actions">
          <span className="reminder-note">No account yet. Tell them in person.</span>
          <button className="btn sm" disabled={busy} onClick={() => act("done", all)}>
            Done
          </button>
        </div>
      )}
      {error && (
        <p className="reminder-status warn" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add app/globals.css components/Dashboard.tsx components/MonthlySummaries.tsx components/ProgressHome.test.tsx components/WinsToSend.tsx
git commit -m "Progress reports: homepage cards" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 10: The Since day one page

**Files:**
- Create: `app/athletes/[id]/progress/page.tsx`
- Modify: `app/globals.css`
- Modify: `components/AthleteProfile.tsx`
- Create: `components/ProgressReport.test.tsx`
- Create: `components/ProgressReport.tsx`

**Interfaces:**
- Consumes: `GET /api/athletes/{id}/progress`, `AthleteProgress`, `TRACKER_NAMES`.
- Produces: Page `/athletes/{id}/progress`, `<ProgressReport athleteId />`, a link in the athlete page's Progress section; CSS class `since`.

- [ ] **Step 1: Write the failing test**

Create `components/ProgressReport.test.tsx`:

````tsx
import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, cleanup } from "@testing-library/react";
import { withSwr } from "./testSwr";
import ProgressReport from "./ProgressReport";

beforeEach(() => cleanup());

const show = (data: Record<string, unknown>) => {
  render(withSwr({ "/api/athletes/a/progress": data }, <ProgressReport athleteId="a" />));
  return document.body.textContent!;
};
const EMPTY_REPORT = {
  name: "Sam One", velocity: [], weight: null, cleared: [], inhibitorsCleared: [], sessions: 0, checkins: 0,
};

test("an athlete with nothing yet is told so, section by section", () => {
  const text = show(EMPTY_REPORT);
  for (const line of [
    "No velocity logged yet.", "Three weigh-ins within two weeks", "No tests cleared yet.", "None cleared yet.",
  ])
    assert.ok(text.includes(line), line);
});

test("start and best are shown side by side", () => {
  const text = show({
    ...EMPTY_REPORT,
    velocity: [{ tracker: "mound", oz: 5, startTop: 84, bestTop: 88.2, startAvg: null, bestAvg: 86.5 }],
    weight: { start: 150, now: 162.4 },
    cleared: ["Shoulder 90/90"],
    sessions: 1,
    checkins: 12,
  });
  assert.deepEqual(
    [...document.querySelectorAll("tbody td")].map((c) => c.textContent),
    ["5 oz mound", "84", "88.2", "–", "86.5"],
  );
  assert.ok(text.includes("Started at 150.0 lb. Latest weekly average 162.4 lb."), text);
  assert.ok(text.includes("Shoulder 90/90 cleared"));
  assert.ok(text.includes("1 session logged · 12 check-ins"), text);
});

test("there is a way back to the tracker", () => {
  show(EMPTY_REPORT);
  assert.equal(document.querySelector("a")!.getAttribute("href"), "/athletes/a");
});
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks components/ProgressReport.test.tsx
```

Expected: FAIL. Cannot find module `./ProgressReport`.

- [ ] **Step 3: Implement**

Create `app/athletes/[id]/progress/page.tsx`:

````tsx
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import AppHeader from "@/components/AppHeader";
import ProgressReport from "@/components/ProgressReport";

export const dynamic = "force-dynamic";

export default async function ProgressPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await auth();
  // Emails link here, so signing in has to bring them back.
  if (!session?.user?.email)
    redirect(`/login?next=${encodeURIComponent(`/athletes/${id}/progress`)}`);

  return (
    <div className="wrap">
      <AppHeader email={session.user.email} />
      <ProgressReport athleteId={id} />
    </div>
  );
}
````

Change `app/globals.css`:

````diff
--- a/app/globals.css
+++ b/app/globals.css
@@ -1438,8 +1438,11 @@ table.roster-table {
 .wins-actions .tin {
   flex: 1 1 220px;
   min-width: 0;
 }
+.since > * {
+  margin-bottom: 12px;
+}
 .mail-preview {
   flex-basis: 100%;
   margin: 4px 0 8px;
   padding: 10px 12px;
````

Change `components/AthleteProfile.tsx`:

````diff
--- a/components/AthleteProfile.tsx
+++ b/components/AthleteProfile.tsx
@@ -389,8 +389,15 @@ export default function AthleteProfile({
       </div>
 
       {section === "progress" && (
         <>
+          <Link href={`/athletes/${athleteId}/progress`} className="card pad screen-link">
+            <div>
+              <div className="eyebrow">Since day one</div>
+              <b>The starting point and the best so far</b>
+            </div>
+            <span className="sl-go">Open →</span>
+          </Link>
           <div className="view-switch">
             <span className="eyebrow">Progress</span>
             <div className="seg" role="group" aria-label="Tracker">
               {TRACKER_IDS.map((t) => (
````

Create `components/ProgressReport.tsx`:

````tsx
"use client";

import Link from "next/link";
import useSWR from "swr";
import type { AthleteProgress } from "@/lib/progressData";
import { fetcher } from "@/lib/fetcher";
import { EMPTY, fmt } from "@/lib/velo";
import { TRACKER_NAMES } from "@/lib/wins";

/** "Since day one": where they started and the best they have reached. */
export default function ProgressReport({ athleteId }: { athleteId: string }) {
  const { data, error } = useSWR<AthleteProgress>(`/api/athletes/${athleteId}/progress`, fetcher);
  const back = (
    <Link href={`/athletes/${athleteId}`} className="name-link">
      ← Back to the tracker
    </Link>
  );
  if (error)
    return (
      <div className="card pad">
        {back}
        <p className="reminder-status warn">Couldn’t load this page. Reload to try again.</p>
      </div>
    );
  if (!data) return <div className="card pad">Loading…</div>;

  return (
    <div className="since">
      {back}
      <div className="eyebrow">Since day one</div>
      <h2>{data.name}</h2>

      <section className="card pad">
        <div className="sec-h">
          <h3>Velocity</h3>
          <span className="sub">mph · start and best</span>
        </div>
        {data.velocity.length ? (
          <div className="scroll-x">
            <table>
              <thead>
                <tr>
                  <th>Ball</th>
                  <th>Starting top</th>
                  <th>Best top</th>
                  <th>Starting average</th>
                  <th>Best average</th>
                </tr>
              </thead>
              <tbody>
                {data.velocity.map((v) => (
                  <tr key={`${v.tracker}-${v.oz}`}>
                    <td>
                      {v.oz} oz {TRACKER_NAMES[v.tracker]}
                    </td>
                    <td className="mono">{fmt(v.startTop)}</td>
                    <td className="mono">{fmt(v.bestTop)}</td>
                    <td className="mono">{v.startAvg == null ? EMPTY : fmt(v.startAvg)}</td>
                    <td className="mono">{v.bestAvg == null ? EMPTY : fmt(v.bestAvg)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="widget-empty">No velocity logged yet.</p>
        )}
      </section>

      <section className="card pad">
        <h3>Body weight</h3>
        {data.weight ? (
          <p>
            Started at <b>{data.weight.start.toFixed(1)} lb</b>.{" "}
            {data.weight.now == null ? (
              "No full week of weigh-ins since."
            ) : (
              <>
                Latest weekly average <b>{data.weight.now.toFixed(1)} lb</b>.
              </>
            )}
          </p>
        ) : (
          <p className="widget-empty">Three weigh-ins within two weeks set the starting weight.</p>
        )}
      </section>

      <Cleared title="Movement" items={data.cleared} none="No tests cleared yet." />
      <Cleared title="Pitching Inhibitors" items={data.inhibitorsCleared} none="None cleared yet." />

      <section className="card pad">
        <h3>Work put in</h3>
        <p>
          <b>{data.sessions}</b> session{data.sessions === 1 ? "" : "s"} logged ·{" "}
          <b>{data.checkins}</b> check-in{data.checkins === 1 ? "" : "s"}
        </p>
      </section>
    </div>
  );
}

function Cleared({ title, items, none }: { title: string; items: string[]; none: string }) {
  return (
    <section className="card pad">
      <h3>{title}</h3>
      {items.length ? (
        <ul>
          {items.map((i) => (
            <li key={i}>{i} cleared</li>
          ))}
        </ul>
      ) : (
        <p className="widget-empty">{none}</p>
      )}
    </section>
  );
}
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add "app/athletes/[id]/progress/page.tsx" app/globals.css components/AthleteProfile.tsx components/ProgressReport.test.tsx components/ProgressReport.tsx
git commit -m "Progress reports: since-day-one page" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Roster switch: Celebrate weight gain

**Files:**
- Modify: `components/AthletesTable.reminder.test.tsx`
- Modify: `components/AthletesTable.tsx`

**Interfaces:**
- Consumes: `AthleteOverview.celebrateWeightGain`, the athlete PATCH route.
- Produces: A column beside "Daily reminder", ticked by default.

- [ ] **Step 1: Write the failing test**

Change `components/AthletesTable.reminder.test.tsx`:

````diff
--- a/components/AthletesTable.reminder.test.tsx
+++ b/components/AthletesTable.reminder.test.tsx
@@ -7,9 +7,9 @@ import { withSwr } from "./testSwr";
 import AthletesTable from "./AthletesTable";
 
 const row = (over: { id: string } & Record<string, unknown>) => ({
   hand: "R", level: null, birthDate: null, phone: null, guardianPhone: null,
-  mound: 0, pulldown: 0, lastDate: null, missing: 0, hasInvite: false, dailyReminder: false, reminderOptOut: false, ...over,
+  mound: 0, pulldown: 0, lastDate: null, missing: 0, hasInvite: false, dailyReminder: false, reminderOptOut: false, celebrateWeightGain: true, ...over,
 });
 const ROWS = [
   row({ id: "a", name: "Sam One", inviteEmail: "a@x.test", hasPassword: true }),
   row({ id: "b", name: "Pat Two", inviteEmail: "b@x.test", hasPassword: false }),
@@ -235,4 +235,18 @@ test("unticking and ticking the switch again still shows the athlete as stopped"
   assert.ok(back("Sam One"));
   assert.deepEqual(calls, [{ dailyReminder: false }, { dailyReminder: true }]);
   cleanup();
 });
+
+test("celebrate weight gain starts ticked, and unticking it saves", async () => {
+  const calls = show();
+  const gain = () => screen.getByRole("checkbox", { name: "Sam One celebrate weight gain" }) as HTMLInputElement;
+  assert.equal(gain().checked, true);
+  await act(async () => {
+    fireEvent.click(gain());
+    await new Promise((r) => setTimeout(r, 30));
+  });
+  assert.deepEqual(calls, [{ url: "/api/athletes/a", body: { celebrateWeightGain: false } }]);
+  assert.equal(gain().checked, false);
+  assert.equal(box("Sam One").checked, false, "the reminder switch is left alone");
+  cleanup();
+});
````

- [ ] **Step 2: Run it and watch it fail**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
node --import tsx --test --experimental-test-module-mocks components/AthletesTable.reminder.test.tsx
```

Expected: FAIL. No checkbox named "Sam One celebrate weight gain".

- [ ] **Step 3: Implement**

Change `components/AthletesTable.tsx`:

````diff
--- a/components/AthletesTable.tsx
+++ b/components/AthletesTable.tsx
@@ -80,14 +80,17 @@ export default function AthletesTable() {
     }
   };
 
   // Shown at once, then re-read: a failed save puts the box back.
-  const setReminder = (a: AthleteOverview, on: boolean) =>
+  const setSwitch = (
+    a: AthleteOverview,
+    key: "dailyReminder" | "celebrateWeightGain",
+    on: boolean,
+  ) =>
     whileSaving(a.id, async () => {
-      put(a.id, { dailyReminder: on });
+      put(a.id, { [key]: on });
       // Undone by hand too: with no connection the re-read fails as well.
-      if (!(await patch(a.id, { dailyReminder: on })))
-        await put(a.id, { dailyReminder: !on });
+      if (!(await patch(a.id, { [key]: on }))) await put(a.id, { [key]: !on });
       await mutate();
     });
 
   // Not shown until it is saved. Set by hand after, in case the re-read failed.
@@ -235,16 +238,17 @@ export default function AthletesTable() {
                 <th>Level</th>
                 <th>Date of birth</th>
                 <th>Access</th>
                 <th>Daily reminder</th>
+                <th>Celebrate weight gain</th>
                 <th>Last session</th>
                 <th />
               </tr>
             </thead>
             <tbody>
               {isLoading && (
                 <tr>
-                  <td colSpan={10} style={{ color: "var(--ink-dim)" }}>
+                  <td colSpan={11} style={{ color: "var(--ink-dim)" }}>
                     Loading…
                   </td>
                 </tr>
               )}
@@ -401,9 +405,9 @@ export default function AthletesTable() {
                     <input
                       type="checkbox"
                       checked={a.dailyReminder}
                       disabled={saving.has(a.id)}
-                      onChange={(e) => setReminder(a, e.target.checked)}
+                      onChange={(e) => setSwitch(a, "dailyReminder", e.target.checked)}
                       aria-label={`${a.name} daily reminder`}
                     />
                     {!a.inviteEmail ? (
                       <span className="reminder-note">no email</span>
@@ -423,8 +427,17 @@ export default function AthletesTable() {
                         </button>
                       </>
                     )}
                   </td>
+                  <td className="cell-reminder">
+                    <input
+                      type="checkbox"
+                      checked={a.celebrateWeightGain}
+                      disabled={saving.has(a.id)}
+                      onChange={(e) => setSwitch(a, "celebrateWeightGain", e.target.checked)}
+                      aria-label={`${a.name} celebrate weight gain`}
+                    />
+                  </td>
                   <td className="mono">
                     {a.lastDate ? fmtDate(a.lastDate) : EMPTY}
                   </td>
                   <td style={{ textAlign: "right" }}>
@@ -455,9 +468,9 @@ export default function AthletesTable() {
                 </tr>
               ))}
               {!isLoading && filtered.length === 0 && (
                 <tr>
-                  <td colSpan={10} style={{ color: "var(--ink-dim)" }}>
+                  <td colSpan={11} style={{ color: "var(--ink-dim)" }}>
                     No athletes match.
                   </td>
                 </tr>
               )}
````

- [ ] **Step 4: Run the same command again**

Expected: every test passes, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add components/AthletesTable.reminder.test.tsx components/AthletesTable.tsx
git commit -m "Progress reports: celebrate weight gain switch" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Handoff note, full check and browser check

**Files:**
- Modify: `HANDOFF.md`

- [ ] **Step 1: Add this section to `HANDOFF.md`, above "## Homepage quick start and group tests"**

```markdown
## Progress reports (`lib/wins.ts`, `lib/progressData.ts`)

Spec: `docs/superpowers/specs/2026-12-14-progress-reports-design.md`.

- Wins are worked out from the data every time and never queued. `progress_marks`
  remembers only what the coach sent, marked Done or skipped.
- Only improvements dated on or after `progress_launch.launched_on` count. The first
  setup run after deploy writes it (schema v33), so run `/api/setup` once.
- Nothing sends by itself. The coach sends from the homepage; 25 progress emails a day.
- "Celebrate weight gain" on the roster is coach-only and on by default.
- Group testing's "Save all" never saves a clean Pitching Inhibitors assessment, so
  clearing the last flaw shows only after that athlete's own Save.
```

- [ ] **Step 2: Run the full check**

```bash
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"; rm -rf .next/static .next/server && npm run verify
```

Expected: exit 0, lint 0 errors, `fail 0`.

- [ ] **Step 3: Look at it in the browser**

Start a throwaway preview: `USE_PGLITE=1`, `PGLITE_DIR` in the scratchpad, `DATABASE_URL`, `POSTGRES_URL`, `RESEND_API_KEY`, `EMAIL_FROM`, `TWILIO_*` and `CRON_SECRET` blank, a made-up coach email and password, `AUTH_URL` on localhost, `npm run dev -- -p 3217`. `preview_start` reads `/Users/colethomas/.claude/launch.json`, not the project's: back that file up, add the throwaway entry, and restore it byte for byte afterwards. Run `/api/setup?key=...&seed=1`, then set `progress_launch.launched_on` a month back so wins appear.

Check at computer and phone width, with no sideways scroll:
- homepage: "Wins to send" with Skip, the note box and Send (Send should answer "Email isn't set up")
- roster: the new column
- `/athletes/{id}/progress` as coach and as that athlete
- an athlete gets no homepage cards and no "Celebrate weight gain" anywhere

Stop only the preview you started.

- [ ] **Step 4: Commit**

```bash
git add HANDOFF.md
git commit -m "Progress reports: handoff note" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

## After it is built (Cole)

1. Push from GitHub Desktop.
2. Run `/api/setup?key=YOUR_KEY&seed=1` once and read the response: `schemaVersion` 33, `missing` empty, `unlocked` empty. That run sets the launch day.
