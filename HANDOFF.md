# Velo Ladder — Handoff

Weighted-ball velocity tracker for Cole Thomas's pitching athletes (FAST Performance,
Denver). Coach manages a roster; each athlete logs in and tracks their own mound and
pull-down velocity.

---

## Status: live and in use

| | |
|---|---|
| **Live** | https://velo-ladder.vercel.app |
| **Repo** | https://github.com/colethomas5280-sudo/velo-ladder |
| **Hosting** | Vercel — org "FAST Baseball" (Hobby plan), auto-deploys on push to `main` |
| **Database** | Supabase (project ref `shrqazkodfiruilfhpwe`), Transaction pooler |
| **Coach login** | `cole@fastcolorado.com` + `COACH_PASSWORD` env var (revealable in Vercel) |

Everything below is working and verified: password login, per-athlete authorization,
the roster/spreadsheet home page, athlete profile pages, single- and multi-athlete
session entry, the 3-line progress chart, CSV export.

Onboarding is by invite link; entry is a pop-up with a 6-weight ladder of five
boxes each. Confirm the repo on GitHub is at the latest commit before starting.

---

## Outstanding — do these soon

1. **Rotate the three secrets that passed through the chat build session:**
   `AUTH_SECRET`, `SETUP_KEY`, and the **Supabase database password**. For each:
   edit it in Vercel → **Settings → Environment Variables**, then **Deployments →
   Redeploy**. For the DB password also reset it in Supabase (**Settings → Database →
   Reset database password**) — use a letters-and-numbers-only password, put the exact
   same string in Supabase and in `DATABASE_URL`, wait ~2 min for the pooler to
   propagate, then redeploy.
2. **Delete the dead `EMAIL_HOST/PORT/USER/PASS` env vars** in Vercel. They were for
   an abandoned SMTP login. (`EMAIL_FROM` is live again, now for Resend: see
   **Emailing invites**.) Login itself is still password-based.
3. **Re-run DB setup after any schema change:**
   `https://velo-ladder.vercel.app/api/setup?key=<SETUP_KEY>&seed=1` — idempotent,
   safe to hit anytime. Check `schemaVersion` in the response matches
   `SCHEMA_VERSION` in `lib/schema.ts`; if it doesn't, the deploy is stale.
4. **Optional cleanup:** the retired Auth.js adapter tables (`users`, `accounts`,
   `sessions`, `verification_token`) are still in the production database, orphaned and
   unused. Their foreign keys into our tables are now dropped, so they are harmless.
   Drop them by hand in the Supabase SQL editor whenever convenient.

---

## Architecture

- **Next.js 16** (App Router, Turbopack), **React 19**, TypeScript.
- **Auth.js v5 beta** — Credentials provider, JWT sessions, **no database adapter**.
  Coach = any `COACH_EMAILS` address + shared `COACH_PASSWORD`. Athlete = their
  `invite_email` + a bcrypt password they set themselves from an invite link (or one
  the coach sets manually). `lib/auth.ts`.
- **Postgres** via `pg` (node-postgres) — works with any Postgres. Local dev uses
  **PGlite** (in-process, `USE_PGLITE=1`). `lib/db.ts`.
- **Client data** via SWR against REST route handlers. No global state library.
- Charts are hand-drawn on `<canvas>` (`components/ProgressChart.tsx`).

### Routes

| Path | What |
|---|---|
| `/` | Coach → the **dashboard** (customizable widgets). Athlete → redirected to their own profile. |
| `/athletes` | The roster/spreadsheet (coach only). |
| `/resources` | Shared protocol/how-to library. Coaches write, athletes read. |
| `/athletes/[id]` | One athlete's profile — **progress first**: name, "+ Track a new session", Mound/Pull-Down view toggle, progress chart, session history. Data entry lives only in the pop-up. |
| `/profile` | The athlete's own profile — "My profile" in the nav. Same `ProfileSummary` the coach sees as a section of `/athletes/[id]`, behind an `auth()`-only server component that resolves the athlete id client-side via `/api/me`. The edit modal opens by itself while anything required is blank. See **## Athlete profile**. |
| `/login` | Email + password. |
| `/join/[token]` | Public. An invited athlete sets their own password and is signed straight in. |
| `/forgot-password` | Public. An athlete enters their login email to get a reset link. Shows an unavailable notice (ask the coach for a new invite) when email is not configured. |
| `/reset-password/[token]` | Public. A server component that checks the link, then an athlete sets a new password and is signed straight in. Never cached; sends `referrer: no-referrer`. |
| `/leaderboard` | Facility + level velocity record boards. Coach and athlete both. See **## Leaderboard**. |
| `/api/me` | `{ role, email, athleteId }` for the signed-in user. |
| `/api/resources` | GET any signed-in user; POST coach-only. `/[id]` PATCH + DELETE (soft) coach-only. |
| `/api/dashboard` | GET — everything the dashboard widgets need, in one call (coach only). |
| `/api/athletes` | GET (scoped list), POST (coach: create). |
| `/api/athletes/overview` | GET — roster + session counts + last date (coach only). Powers the home table. |
| `/api/athletes/[id]` | GET (role-filtered through `visibleProfile` — the `coachNotes` key is stripped for an athlete, not blanked) / PATCH (profile fields via `parseProfilePatch`, plus name, email, hand, password, archive, CNS band) / DELETE (soft). See **## Athlete profile**. |
| `/api/athletes/[id]/sessions` | GET / POST. |
| `/api/athletes/[id]/status` | GET — today's guidance, open flags, flag history, CNS band. |
| `/api/setbacks/[id]` | PATCH marks a flag reviewed. **Coach-only** — the human checkpoint. |
| `/api/athletes/[id]/recovery` | GET / POST (upsert by date) / DELETE `?date=`. Athlete-scoped. |
| `/api/sessions/[id]` | PATCH / DELETE. |
| `/api/athletes/[id]/invite` | POST issues a single-use invite link (coach only); body `{ channel: "email" }` also emails it to the athlete's stored login email, `{ to }` texts it; DELETE cancels one. |
| `/api/email` | GET - whether emailing invites is configured. Coach-only, boolean only. |
| `/api/sms` | GET - whether automated texting is configured. Coach-only, boolean only. |
| `/api/join/[token]` | Public. GET reveals only the invited athlete's name/email; POST spends the invite. |
| `/api/password-reset/request` | Public POST. Always answers {"ok":true}. Emails a reset link to the athlete's stored login email after the response. |
| `/api/password-reset/confirm` | Public POST. Spends a reset link and sets the password. |
| `/api/leaderboard?tracker=&oz=` | GET — the record boards. `coach` + `athlete`; `none` → 403. Never touches `canSeeAthlete`. |
| `/api/setup?key=…&seed=1` | One-time (idempotent) schema + seed. `SETUP_KEY`-guarded. |
| `/api/auth/*` | Auth.js. |

Every API route calls `getScope()` (`lib/scope.ts`) and enforces: **coach** = all
athletes; **athlete** = their own only; anyone else = 403. The one deliberate
exception is `/api/leaderboard`, which serves an athlete a cross-athlete board — a
separate narrow read that still never widens `canSeeAthlete`. See **## Leaderboard**.

### Key components

- `HomeView` → `Dashboard` — widget grid; which widgets show is per-browser in
  `localStorage["veloladder:dashboard"]`, edited via `CustomizeDashboard`. **To add a
  widget: append to `WIDGETS` in `CustomizeDashboard.tsx`, add its data to
  `lib/dashboard.ts`, and render it in `Dashboard.tsx`.** Unknown ids in a saved
  choice are dropped on load, so removing a widget can't wedge someone's dashboard.
- `Resources` (`/resources`) — grouped by category, expandable. Bodies render via
  `RichText`, a ~50-line formatter supporting `## heading`, `- bullet`, `**bold**` and
  auto-linked URLs. It builds **React nodes, never HTML**, so nothing typed can execute.
- `RosterView` → `AthletesTable` (spreadsheet: inline-edit email/hand, per-row invite
  and password reset, remove, search; check rows → **`GroupSession`** modal;
  **+ Invite athlete** → `InviteAthleteModal`, which creates the athlete and mints
  the link in one step).
- `AthleteProfile` → `Masthead` + view toggle + `ProgressChart` + `HistoryTable`
  + password box. Entry is **not** on the page — it opens in `SessionModal`.
- `SessionModal` — single-athlete entry pop-up, two steps: **pick** (Mound or
  Pull-Down cards) → **entry** (the grid, with a ← back arrow). Picking a type also
  switches what the page behind it is showing. History "Edit" opens it straight at the
  entry step with that session's type and values pre-filled.
- `GroupSession` → `GroupEntryModal` wrapping `EntryForm` — athlete tabs, per-athlete
  draft, "Save all N" / "Save one". Type is chosen with the seg control in its header
  (not the two-step picker).
- `QuickStart` → `AthletePicker` → `GroupSession` or `GroupTest`: the two homepage
  buttons and the multi-athlete test screen. See **## Homepage quick start and group
  tests**.
- `EntryForm` — the weight lanes. Each shows five boxes (80% primer + four 100%
  throws) and, stacked beneath, **Last** over **PR** with the session date on hover;
  plus a live `max·avg·new PR` while typing. Average and floor live on the chart, not
  here. **Renders no header of its own** — both call sites are modals whose chrome
  supplies the title.
- `JoinForm` (`/join/[token]`) — invited athlete sets a password, then is signed in
  via `signIn("credentials")` and dropped on their profile.

### Data model (`lib/schema.ts`, `db/schema.sql`)

```
athletes(id, name, hand, invite_email, password_hash,
         invite_token, invite_expires, archived, created_at,
         birth_date, level,
         first_name, last_name, phone, height_in, weight_lb,
         weight_source, weight_at, bats, school,
         hs_grad_year, college_grad_year, status,
         guardian_name, guardian_phone, emergency_contact,
         -- `positions` also exists but is retired: it only held RHP/LHP,
         -- which `hand` already determines. Unread, kept so fresh and
         -- existing databases match.
         injury_notes, coach_notes)
resources(id, title, category, body, link, position, archived,
          created_at, updated_at)
recovery_entries(id, athlete_id, date, sleep_hours, sleep_quality, soreness,
                 energy, stress, mood, resting_hr, hrv, arm_status,
                 arm_readiness, body_weight, sleep_duration, notes,
                 created_by, created_at, updated_at)  -- UNIQUE(athlete_id, date)
setbacks(id, athlete_id, kind['soreness'|'cns'|'injury'], opened_on,
         resolved_on, resolved_by, detail, severity, created_at)
athletes.cns_threshold_pct  -- per-athlete CNS band; null = facility default
training_sessions(id, athlete_id, type['mound'|'pulldown'], date, notes,
                  throws jsonb, created_by, created_at, updated_at, level)
-- schema v14. birth_date, level and training_sessions.level are all nullable;
-- only Youth|High School|College|Pro are stored, 12U/14U are derived on read
-- (see ## Leaderboard). The profile columns first_name..coach_notes are added
-- by ALTER ... ADD COLUMN IF NOT EXISTS. first_name/last_name backfill once
-- from name, splitting on the LAST space, keyed WHERE first_name IS NULL.
-- weight_source is 'checkin' | 'entered'. See ## Athlete profile.
```

`throws` shape: `{ "p1": [primer, t1, t2, t3, t4], ... }` — index 0 is the **80% primer
(never scored)**; indices 1..4 are the 100% throws that feed every stat. `null` = blank.
**Sessions logged before the 4th box exist as length-4 arrays**, so every read walks the
array it is given rather than assuming a length, and validation accepts 4 or 5.

### Tracker config (`lib/velo.ts` → `TRACKERS`)

Both trackers run the same ladder: **5, 6, 7, 5, 4, 3 oz**.

- **Mound:** slots `m5,m6,m7,m5b,m4,m3`. `m5b` was added later, so mound sessions
  logged before that have no `m5b` key and still read correctly.
- **Pull-Down:** slots `p1,p2,p3,p4,p5,p6`.
- On both, the **two 5 oz sets fold into ONE combined 5 oz record** (Cole's explicit
  call) — one PR / avg / floor / chart line / history column. The expanded history
  detail still shows each set separately.
- Velocities display via `fmt()`: at most one decimal, no trailing `.0` (94.9, 87,
  84.3). Entry boxes cap typing at one decimal so stored always equals displayed.

---

## Wellness questionnaire & scoring (`lib/recovery.ts`)

The check-in is **defined as data** in `WELLNESS_SECTIONS` — a list of sections, each
carrying Cole's exact anchor wording. The modal renders whatever is in that array.
**Adding a section is: append it here + one column per new item + wire it through
`toRecovery`/`upsertRecovery` and the recovery route's validation.** Nothing in the UI
needs touching.

Items are a discriminated union on `kind`. `"rated"` renders a dropdown carrying the
full anchor text and feeds the score; `"numeric"` renders a typed input with a unit and
**never** feeds the score.

- **Section 1 — "How do you feel today?"**: Fatigue (stored as `energy`), Sleep
  duration, Sleep quality, General muscle soreness, Stress, Diet. All 1-5.
- **Section 3 — "Bodyweight"**: one numeric field, lb. Not scored — see below.
- **Section 2 — "Arm readiness"**: one question, **1-5** — 1 pain limiting movement,
  2 pain/soreness not limiting, 3 no pain very sore, 4 no pain a little sore, 5 no pain
  no soreness. Replaced the old three-button good/sore/pain question above the form.

**Every scale runs bad → good**, which is what lets them average into one score.

**Scales keep their native length.** Arm readiness shipped as 1-4 and widened to 1-5
before it ever reached production, so no stored value needed remapping. Had it not,
`normalizeRating(v, max)` maps any scale onto the shared 1-5 range at scoring time only
— the raw column always holds what the athlete actually picked. Sections 3-5 can use
whatever length their question wants.

### Sleep bands are pitched at athletes, not general adults

`SLEEP_BAND_ANCHORS` runs **<6 / 6-7 / 7-8 / 8-9 / 9+ hours**. Cole reset these in
Aug 2026 against athlete sleep research: 7-8h clears the general-adult guideline but is
the *bottom* of the useful range for someone throwing at max intent, 6-7h is the
habitual-deficit zone most players actually live in, and the top of the scale opens at
the 9h window sleep-extension studies push toward — open-ended, so an athlete who slept
eleven hours has somewhere honest to put it.

**Every band moved up one rung, so a 4 now means what a 5 used to.** The stored column
is still a 1-5 int, so this needed no migration — but it does mean the same night scores
about 3 points lower than it did, and any entry logged before the change is on the old
scale. There were only a handful of test rows in production when it changed, which is
why the values weren't remapped.

### Sleep is a band, not a number

The check-in used to open with a "Hours slept" box, and the band was derived from it.
Cole's call: **athletes don't know how long they slept.** Asking for a number invents
precision a seventeen-year-old doesn't have, so the band is now the answer — picked
straight from the dropdown, stored in its own `sleep_duration` column.

`sleepHours` is legacy. Entries logged before the box came out keep their typed number
and keep scoring through `sleepToRating` — the curve that peaks across Cole's 8-9h target
window — so **no historical score moved**. That path is guarded on `sleep_duration` being
absent, so an old entry that gets edited picks up a band without scoring sleep twice.

`entryBand(e)` is the one way to read sleep: the band if there is one, else `sleepBand()`
of the typed hours. A typed 7.5 genuinely *is* the "7-8 hours" band, so nothing is lost
converting. Everything downstream — the feed line, the correlation readout — goes through
it, which is why the insight now reads "9+ hours of sleep vs 6-7 hours" rather than
quoting decimal hours nobody actually measured.

Each item is a **dropdown carrying the full anchor text** ("3 — So-so quality, over or
under ate a bit") rather than 1-5 buttons — the anchors are sentences, and a bare "3"
tells an athlete nothing.

**Sleep quality is a separate question from both duration and fatigue**, and it is not
redundant with either: nine hours that were broken five times reads as duration 5,
quality 2, fatigue 2. Its anchors are **behavioural, not evaluative** — "20-30 min to
fall asleep, a couple of wake-ups, a bit groggy" rather than "slightly unsatisfactory",
because grading your own night against an unstated standard is not something a
seventeen-year-old can do consistently. Each anchor leads with its rating word so the
collapsed dropdown still reads cleanly once an answer is picked; the native popup shows
each option in full while choosing. Without it there is no way to tell an athlete who is tired because
he didn't really sleep from one who is tired because training beat him up — different
problems, different fixes. It is a live question again after being retired in the
questionnaire rebuild; moving an item between `RETIRED_FIELDS` and `WELLNESS_SECTIONS`
is score-neutral by construction, since both paths contribute the raw 1-5.

Note this makes **2 of the 7 scored components sleep** (duration + quality). That is a
deliberate weighting, not an oversight — sleep is the biggest recovery lever a teenager
has. Collapsing them into one averaged component is a small change to `recoveryScore`
if it ever reads too heavy.

Score = mean of every answered item (normalised to 1-5) + the sleep rating, ×20.
`recoveryScore` walks `ANSWERED_ITEMS` — derived from `WELLNESS_SECTIONS` — so a new
section starts counting the moment it is added, with no second list to update. Because
it averages only what's filled in, **old entries keep scoring off the fields they have**
while new ones use the current set, so changing the questionnaire never retroactively
rewrites history. `RETIRED_FIELDS` (`sleepQuality`, `mood`) exists for exactly that:
questions no longer asked, still scored on the entries that have them.

**Resting HR, HRV and bodyweight are stored but never scored** — personal baselines,
meaningless to average across athletes. For bodyweight there is a second reason: there
is no good or bad number to score, and grading a teenager's weight is not something this
app should do. `recoveryScore` reads `ANSWERED_ITEMS`, which filters to `kind: "rated"`,
so a numeric item cannot reach the score even by accident.

### Bodyweight is reported as a trend, not a number (`weightTrend`)

A single morning weigh-in is mostly noise — hydration, food and timing move it two or
three pounds day to day. So the headline is the **rolling 7-day mean**, with the
week-over-week move beside it (`avg7 − prev7`). A week needs `MIN_WEIGH_INS` (3) before
its average is claimed; below that the card shows the raw number and says how many
weigh-ins it has.

`acute` is today against that same week's mean. Past ±2 lb the card explains that a
same-day swing is fluid and food rather than muscle. That copy is the point of the
feature as much as the number is: an athlete watching a single morning reading bounce
three pounds will otherwise read it as having gained or lost three pounds.

`buildInsight` pairs each throwing day with that day's check-in and compares the top
third of days by velocity against the bottom third. Needs **6+ paired days**, and only
makes a claim when the gap clears a threshold (5 score points or 0.5h sleep). It says
"association, not proof" in the UI, because that's what it is.

The progress chart overlays recovery on **its own 0-100 scale**, unlabelled — the point
is shape against velocity, not shared units.

## Setback logic (`lib/setback.ts`)

Three branches off Cole's protocol. Pure functions — `evaluate`, `guidance`,
`sorenessRun`, `cnsCheck` — so the rules can be reasoned about without a database.

| Branch | Trigger | Clears |
|---|---|---|
| `soreness` | arm readiness **3 or 4**, graded — see below. A missing check-in breaks the run. | automatically, when the arm comes back clear |
| `cns` | latest session's best 5 oz lands ≥ threshold% under that athlete's own trailing 30-day average for the same tracker. Needs **3+ prior sessions**. | automatically, when velocity returns to band |
| `injury` | arm readiness **1 or 2** — any pain at all. | **never automatically** — a coach must PATCH `/api/setbacks/[id]` |

Serious injury is deliberately not modelled. That's medical, and the app should not
own a return timeline.

**Arm readiness is what separates branch 1 from branch 3** — without it there's no way
to tell "sore from throwing" from "something is wrong". Every branch reads it through
`armState()`, which returns `clear | sore-light | sore-heavy | pain | pain-limiting` and
**falls back to the retired `arm_status` column**. Legacy `"sore"` maps to `sore-heavy`,
because that is the prescription those entries were actually given — reading them as
merely a little sore would retroactively hand out more work than the athlete did.
Nothing else in the codebase touches either column directly.

### Soreness is graded, and the grades prescribe different days

Cole's call: **a little sore is not a reason to sit down.** Most athletes reporting it
simply have no reference for what post-throwing soreness feels like, so it buys a
**hybrid day** — plyos and catch play, no ladder — rather than a shutdown. Very sore
follows his original progression.

| Today | Day 1 | Day 2 | Escalates |
|---|---|---|---|
| **4** a little sore | hybrid day | hybrid day | **day 4** → recovery day |
| **3** very sore | recovery day | their call on intensity | **day 3** → full day off |
| **2** pain, not limiting | recovery day + injury flag | — | — |
| **1** pain, limiting | stop throwing | — | — |

Tunable as `LIGHT_ESCALATE_DAY` (4) and `HEAVY_ESCALATE_DAY` (3).

The run counts consecutive days of **either** severity; **today's** answer picks the
prescription. So very sore → very sore → a little sore is day 3 of a run, but earns a
hybrid day, because the arm is settling.

**Guidance severity lives on the flag, not on today's check-in.** `setbacks.severity`
records how bad an episode got at its worst and only ever escalates. An athlete who
reported pain limiting movement keeps reading "Stop throwing" until a coach clears the
flag, however good he says he feels two days later — feeling better is not the same as
having been looked at, and letting a milder answer soften the message would reward
exactly the under-reporting this question depends on not happening. This is the same
rule the soreness branch uses for `hadHeavy`; the injury branch originally missed it and
read `armState(latestEntry)` instead. Flags opened before the column existed are
backfilled from their `detail` line by the schema script, and any that don't match fall
back to the old reading.

**Level 2 is pain, and pain always reaches the coach.** The prescription is only a
recovery day, but it still opens an injury flag that never auto-clears — the guidance
holds at `caution` / "Recovery day" even on a later day the athlete reports a clean arm,
until a coach clears the flag. Softening what the athlete does is not the same as
softening what the coach is told.

**A little sore does not flag on its own** — it is the normal state of a kid in a
throwing program, and flagging it would bury the real ones. It surfaces only once it
escalates, **or if any day in the run was very sore**. That second condition is load-
bearing: without it, easing from 3 to 4 would make an open flag vanish, quietly
rewarding under-reporting on the one question that has to stay honest.

Flags are reconciled by `reconcileSetbacks(athleteId)` in `lib/data.ts`, called after
any session or check-in write. No cron: the inputs only change on those writes. An open
flag's `detail` is refreshed each pass, so a soreness flag opened on day 1 reads
"3 days running" by day 3.

CNS threshold: `CNS_DEFAULT_PCT` (5) unless `athletes.cns_threshold_pct` is set —
tunable per athlete from the guidance card. The athlete-facing explainer copy lives in
`EXPLAINER` in the same file, beside the logic it describes.

## Leaderboard (`lib/leaderboard.ts`)

A facility record board for throwing velocity, one board set per tracker and ladder
weight — the `?tracker=` and `?oz=` query params — broken out into level boards
beneath the facility board. Coaches and athletes both read it; it is the app's first
and only cross-athlete view. Pure functions in `lib/leaderboard.ts` (`ageOn`,
`bandForSession`, `buildBoards`), served by `GET /api/leaderboard`, rendered by
`components/Leaderboard.tsx` at `/leaderboard`.

### Which board a throw lands on

Two mechanisms decide it, each correct on its own terms.

1. A **level stamped on the session** — `High School`, `College`, `Pro`. These are
   program decisions, not facts that can be recomputed, so they are recorded on the
   session when the throw happens and never change afterwards.
2. Otherwise **`Youth` subdivides by age**, derived from the athlete's birth date
   against the **session date**, never today's. Bands are exclusive: **12U is age ≤ 12,
   14U is 13–14**. A Youth session with no birth date on file, or an athlete aged 15+
   still marked Youth, gets no age band and counts toward the facility board only.

A stamped level always beats an age band — that is the coach's override for, say, a
13-year-old who trains with the high schoolers and should be measured against them.

**12U and 14U are never stored.** Only the four levels are. The age bands are derived
every read, but from the **session date**, so each record keeps the band it was set
at: a mark thrown at 14 is a 14U record permanently, and the youth boards hold onto
their history as a roster ages up. The rejected alternative was to re-band every
record to the athlete's *current* age — that is what would have drained the youth
boards a birthday at a time, and losing a 12-year-old's best throw the day he turns 13
is not what a record board is for.

### Deriving age from the session date has a payoff

Because age is measured against the session date, **entering a birth date makes that
athlete's whole history correct at once**, with no backfill pass — every past session
re-bands itself on the next read, and every future read gives the same answer because
the session date never moves. Fixing a missing birth date is a one-field edit, not a
data migration.

### The stamp does need a backfill, and it has a limit

`stampUnleveledSessions(athleteId, level)` (in `lib/data.ts`, called after
`updateAthlete` and after an athlete redeems an invite) stamps only sessions whose
level is currently NULL. Already-stamped sessions are never rewritten, so moving an
athlete from Youth to High School leaves his old marks on the youth boards where they
belong. But the stamp cannot know a kid was Youth eighteen months ago and High School
since — a first-time fill puts his **entire** history at whatever level is set that
day. Correcting individual sessions after the fact is out of scope; there is no UI for
it and the column would have to be edited by hand.

### Computed on read, deliberately

`buildBoards` reads each session's velocity through the app's own `sBestG` and
`TRACKERS[...].groups`, the same helpers the athlete's PR tile uses. Those encode two
facility rules — throw box 0 is an 80% primer that never scores, and the two 5 oz
slots fold into one combined record. Reusing them is the whole point: a board number
can never disagree with the number on an athlete's own profile, because there is only
one code path that computes it. A materialized records table was rejected — it is a
second copy of the truth that can drift out of sync with the sessions, and this
codebase has already lost a week to exactly that failure mode (see the
`CREATE TABLE IF NOT EXISTS` gotcha below).

### What the leaderboard does and does not expose

`canSeeAthlete` is **untouched**. The rule that an athlete may open only their own
page still holds; the leaderboard is a separate, narrow read path, not a relaxation
of it. The response carries **name, band, hand, velocity and date** — and nothing
else. No athlete IDs, no birth dates, no invite emails, no session contents, no
recovery data. **Birth date never leaves the server** on this path; it is pulled only
so `bandForSession` can derive an age band, and is dropped before the response is
built. `coach` and `athlete` can read the board; `role: "none"` gets a 403.

### Ranking

- **One row per athlete** — their single best mark across all their sessions, not one
  row per session. Without this, one athlete having a big day takes four of the top
  five slots and it stops being a leaderboard.
- **Ties go to whoever set the mark first.**
- **Archived athletes keep their records and still rank.** A departing athlete should
  not wipe a facility record he set. This means the roster **Remove** button (a soft
  archive) does **not** take someone off the boards — their marks stay, ranked, under
  their name, visible to every athlete in the facility. Fully removing someone from the
  leaderboard requires a real hard delete of the athlete and their sessions.
- The **facility board shows 10**, level boards show 5. A board with no rows is
  omitted entirely.
- An athlete who ranks **below the visible rows still sees their own standing** printed
  beneath the board, so the page means something to everyone reading it and not only
  the top five.

## Athlete profile (`lib/profile.ts`, `lib/profileInput.ts`)

An intake profile per athlete — name, physical, school, contact, guardian, injury
history. The athlete edits his own on `/profile`; the coach edits it as a section of
the athlete's page. Both render `ProfileSummary`, which opens `ProfileModal` to edit.

### One config array is the source of truth

`PROFILE_FIELDS` is the whole schema of the form. The same array drives the rendered
form, the API's write-allowlist (`editableKeys`), per-field validation
(`lib/profileInput.ts` reads `kind`, `min`/`max`, `options`, `maxLength`, `decimals`
straight off it), the read filter that decides which fields an athlete is sent
(`visibleProfile`), and the roster's "N missing" count (`missingProfileFields`). These
can't disagree about which fields exist or who may see them, because there is one list
to disagree with. Adding a field later is a `PROFILE_FIELDS` entry, a matching
`PROFILE_COLUMNS` entry in `lib/data.ts` (the camelCase-to-column map the write loop
runs off — omit it and the field validates, reaches the patch, and is then silently
skipped on the way to the database), and one
`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`. No form, route, or validation edit.
A unit test (`lib/profileColumns.test.ts`) fails if the two lists drift apart.

### Three tiers of access, not two

`athleteCanSee` and `athleteCanEdit` are separate flags because access here has three
levels:

- **The athlete edits it** — most of the profile: his name, height, weight,
  throws/bats, school, grad years, phone, guardian and emergency contacts,
  injury history, and his own `level` and `status`. The last two were coach-only
  at first. That bought a little leaderboard integrity and cost a round of
  chasing per athlete, which is a bad trade at this facility's size — a
  mis-declared level is obvious on the boards within a day, and the coach can
  always overrule it. Both are still validated against their option lists, so
  he picks from Youth/High School/College/Pro, not free text.
- **He sees it but can't change it** — `inviteEmail` alone. It is his login, and a
  typo locks him out of his own account. It renders read-only on his form.

  Note what setting `level` costs him if he gets it wrong: a session is stamped
  with his level at the moment it is logged and **never re-stamped**, so a
  correction fixes future sessions and leaves the already-stamped ones where
  they were. See **## Leaderboard**.
- **He sets it once, then it's the coach's** — `birthDate`, flagged
  `athleteSetOnce`. He can fill it while it is blank, at signup or from his profile;
  once it holds a value he cannot change *or clear* it, and only a coach can. This
  gets the birthday without the coach chasing it, while stopping an athlete quietly
  moving himself between age bands on boards the whole facility reads. Clearing the
  loophole matters as much as the rule: without refusing the clear, set-once would be
  set-as-often-as-you-like. If a coach clears it, it becomes the athlete's to supply
  again.

  This is the one write rule that depends on a stored value rather than a role, which
  is why `editableKeys` and `parseProfilePatch` take the current row. Omit it and a
  set-once field reads as locked — failing closed, deliberately.
- **He never receives it at all** — `coachNotes`. `visibleProfile` *deletes* the key
  server-side rather than sending `null`, because a `null` in the payload still tells
  him the field exists. Both athlete-reachable read paths run every row through
  `visibleProfile` — `GET /api/athletes/[id]` *and* the list route `GET /api/athletes`
  (which serves an athlete his own row). Verified on the wire: neither response
  contains the key or the note's text. `lib/athleteWire.test.ts` fails if a route
  hands a raw athlete row to `json()`.

**No new cross-athlete visibility.** `canSeeAthlete` is untouched — an athlete opens
only his own profile. The leaderboard is still the only thing one athlete sees about
another.

### The name split

Schema v14 adds `first_name` / `last_name`, backfilled once from the existing `name`
by splitting on the **last** space ("Mary Jo Smith" → "Mary Jo" / "Smith"). `name`
stays the display string every existing view already uses — roster, leaderboard,
dashboard, CSV, invites — and none of them changed, because `name` is now only ever
written as `first + " " + last` from one function (`joinName`), off the columns the
profile edits.

A compound surname backfills wrong: "Juan de la Cruz" becomes "Juan de la" / "Cruz".
The coach corrects it on the roster, and that correction has to survive a re-run of
`/api/setup`. It does, because the backfill is `WHERE first_name IS NULL` — it runs
once per athlete, ever. That NULL is the "never been split" marker, which is why the
API **refuses** an explicit `null` or empty string for `firstName` / `lastName` with a
400: letting a name go back to NULL would let the next setup run silently re-split it
out of `name` and undo the fix.

### Three states per field, and the birth-date repair

A PATCH carries each field in one of three states, and an invalid value is none of
them:

- **absent** — leave the stored value alone.
- **a valid value** — set it.
- **an explicit `null`** (or `""` from an emptied form field) — clear it.
- **an invalid value** — a 400 that writes nothing.

That last rule repairs a real defect. Previously a mistyped birth date was coerced to
`null` and stored, which silently dropped that athlete off the 12U / 14U age boards
with nothing to announce it. Now a bad value can never overwrite — or clear — a good
one. Validation is **all-or-nothing**: a body with one valid field and one invalid
field writes neither.

### Weight has one meaning

`weight_lb` is set at signup or in the profile, and is **also refreshed every time a
check-in records a bodyweight**, with `weight_source` (`checkin` | `entered`) and
`weight_at` recording where the current number came from and when. So it never goes
stale, and it never becomes a second, competing answer to what an athlete weighs. A
date guard (`weight_at IS NULL OR weight_at <= <check-in date>`) stops a back-filled
older check-in from overwriting a newer weight; re-editing today's check-in still
updates, because the guard is `<=`. Clearing the weight clears `weight_source` and
`weight_at` with it — a source and date for a value that no longer exists is worse
than nothing.

The rolling 7-day average stays on the recovery card (**## Bodyweight is reported as a
trend**): that is the trend, this is the current single number, and the card says
which source the number has.

### The page

One component behind two doors: `/profile` for the athlete (nav: "My profile"), and
the same component as a section of `/athletes/[id]` for the coach, so the coach's view
of the profile is never the neglected one.

**At rest it is a summary, not a form** — `ProfileSummary` renders a two-column
label/value panel, with **age derived from the birth date** and the weight's
provenance beside it. Blank fields still show their label, so a gap is visible rather
than absent, and a blank *required* one carries a small "needed" marker. The two
free-text fields, `injuryNotes` and `coachNotes`, read as paragraphs rather than
label/value pairs, so they sit underneath and only when they hold something.

**Editing happens in `ProfileModal`**, on the same modal shell as the recovery
check-in — a second modal implementation would be a second way of doing what the app
already does one way. It mirrors `RecoveryPanel` / `RecoveryModal`, which is the house
pattern for exactly this split.

**The modal opens by itself for an athlete while any required field is blank**, and
its button reads "Complete". It never auto-opens for a coach: a popup every time he
opened a half-filled profile would be an interruption, not a prompt. Auto-open is
derived from `missingProfileFields` rather than a stored "dismissed" flag, so the
popup and the roster's "N missing" marker cannot disagree, and no column was needed.

Dismissal is component state, deliberately. "Not now" closes it for this visit and it
returns next sign-in — the nudge is the point. **The derivation is also why dismissal
has to exist at all:** without it the modal would reopen the instant it closed, since
the condition that opened it is still true. `/profile` follows the app's house pattern
— a server component gating on `auth()` only, with the athlete id resolved
client-side from `/api/me`. **No page in this app queries the database from a server
component** (PGlite throws inside an RSC — see gotchas); an early attempt to do it
here returned a 500, worth recording so the next person doesn't retry it.

### Roster completeness

Each roster row shows a quiet "N missing" count of required profile fields still
blank, computed server-side in `/api/athletes/overview` so the rule lives in one
place. Required: `firstName`, `lastName`, `birthDate`, `level`, `heightIn`,
`weightLb`, `school`, `phone` — plus `guardianName` and `guardianPhone` for anyone
under 18. Optional fields never count: if `bats` or a grad year did, every row would
be marked forever, which is the same as marking none of them.

## Emailing invites (`lib/email.ts`)

The default way an invite goes out. Resend over its plain HTTP API, no package.

**Needs `RESEND_API_KEY` and `EMAIL_FROM`** (an address on a domain verified in
Resend, currently `Velo Ladder <invites@powerpitcherpathway.com>`). With either
missing, `emailConfigured()` is false and everything behaves as before: the form
copies the link, no email option appears. Setting them flips it on with no code
change; Vercel env changes need a redeploy.

**The recipient is the athlete's stored `invite_email`, never anything in the
request.** `POST /api/athletes/[id]/invite` with `{ channel: "email" }` reads the
address off the athlete row, so the endpoint cannot be used to send mail from the
facility's domain to an address of someone's choosing. `lib/inviteEmailRoute.test.ts`
pins that, including a request that tries to supply its own.

**A failed send never costs the caller the link.** `sendInviteEmail` returns
failures as values (`not_configured`, `bad_address`, `send_failed` with Resend's own
wording, such as "domain is not verified"). The form then shows the reason and the
link; the roster action copies the link. `lib/inviteOutcome.ts` holds the wording.

Replies go to the first `COACH_EMAILS` address. `GET /api/email` exposes
`{ configured }` so the roster can show the action only when it will work.

The text path below is still in place and still reachable from the roster ("Text
invite"); it just is not the default any more.

## Password reset (`lib/passwordReset.ts`)

Self-service: **Forgot password?** on the login page, an email with a link, a new
password, signed straight in. Athletes only; coach sign-in is one shared
`COACH_PASSWORD` with nothing per person to reset.

**Schema v29** (needs one `/api/setup` run): `athletes.reset_token_hash`,
`reset_expires`, `reset_requested_at`, and a `password_reset_sends` log. The token
is stored as a SHA-256 hash, never raw, and is separate from the invite token so a
public reset request can never cancel a pending invite.

**What protects it.** One answer for every request, so the form cannot reveal who is
on the roster. The lookup and email run after the response (`after()` from
`next/server`), so timing does not either. Links last 60 minutes and work once (the
consume is one UPDATE). The confirm route looks the token up (`getResetTarget`, one
indexed query) before it spends it (`consumeReset`), so a junk token costs a lookup
and not a bcrypt hash. One email per athlete per 10 minutes, and no more than 30
reset emails per rolling 24 hours app-wide (`RESET_DAILY_CAP`), counted from
`password_reset_sends`, so abuse cannot use up Resend's free allowance and block real
invites. Completing a reset also clears any unused invite. The reset page is a
server component; `next.config.ts` sends real `Referrer-Policy: no-referrer` and
`Cache-Control: no-store` response headers for it (the page keeps its `<meta>` too).
In production the request route does nothing when `AUTH_URL` is unset, so the emailed
link can never be built from the request's Host header.

**A live link is cancelled by** the athlete's login email or password being changed
(`updateAthlete`) and by an invite being redeemed (`consumeInvite`), so a link mailed
to an old address cannot overwrite what was set since. An unrelated edit leaves it
alone, and the 10-minute cooldown stamp is kept either way.

**The daily cap is a bound, not a wall.** The count and the claim are separate
statements, so a burst of concurrent requests for different athletes can overshoot
the 30. Someone who knows K roster addresses can get about K emails through once;
after that the cap holds for 24 hours.

**Logs.** Vercel request logs record `/reset-password/<token>` paths, as they do for
`/join/<token>`. Acceptable because links are single-use and expire in 1 hour.

**Known limits, deliberate.** A reset does not sign other devices out (sessions are
stateless). Nothing limits wrong-password attempts at the sign-in box; that is a
separate gap. Needs email configured (`RESEND_API_KEY`, `EMAIL_FROM`); without it the
forgot page shows an unavailable notice that says to ask the coach for a new invite.

## Texting invites (`lib/sms.ts`)

Two send paths, because the automated one has a carrier gate in front of it.

**Handoff (no setup).** `smsHref()` builds an `sms:` URL and the coach's own
Messages app opens pre-written. Free, instant, and the text arrives from the
number families already have saved. The `?&body=` spelling is deliberate: iOS
historically wanted `&body=`, Android wants `?body=`, and `?&body=` is what both
have always accepted.

**Twilio (needs `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM`).**
The server sends it. US traffic also needs A2P 10DLC registration; without it
carriers filter the message and Twilio returns error 30034. That wording is
surfaced to the coach verbatim, and the UI falls back to the handoff - **a failed
text never costs the caller the invite link**, which is why `sendSms` returns
failures as values and never throws.

`smsConfigured()` is the single branch point; `GET /api/sms` exposes it as a
boolean so the roster can label its button before anyone clicks.

**The destination is checked against the athlete's own profile.** `POST
/api/athletes/[id]/invite` accepts `to`, but refuses anything that is not
`athletes.phone` or `athletes.guardian_phone` for that row (compared after
normalising, so spelling does not matter). Without that the endpoint is an open
SMS relay on the facility's Twilio account with one shared coach password in
front of it. `lib/inviteSmsRoute.test.ts` pins this down.

Invite copy is plain ASCII on purpose: one em dash or curly quote pushes the
message out of GSM-7 into UCS-2, cutting the segment from 160 characters to 70
and doubling the cost of every send.

`defaultRecipient()` preselects the guardian for a **Youth** athlete who has one
on file, and the athlete otherwise. The coach can always override.

## Progress reports (`lib/wins.ts`, `lib/progressData.ts`)

Spec: `docs/superpowers/specs/2026-12-14-progress-reports-design.md`.

- Wins are worked out from the data every time and never queued. `progress_marks`
  remembers only what the coach sent, marked Done or skipped.
- Only improvements dated on or after `progress_launch.launched_on` count. The first
  setup run after deploy writes it (schema v33), so run `/api/setup` once.
  For body weight, the week launch falls in also counts as before (unless launch was a Monday).
- A cleared screen test or inhibitor is offered again only after it has failed again since.
- The daily limit is checked after the send's row is written, so two presses cannot pass it.
- Nothing sends by itself. The coach sends from the homepage; 25 progress emails a day.
- "Celebrate weight gain" on the roster is coach-only and on by default. Off also leaves
  body weight off the monthly email and the "Since day one" page (stripped server-side).
- Group testing's "Save all" never saves a clean Pitching Inhibitors assessment, so
  clearing the last flaw shows only after that athlete's own Save.

## Homepage quick start and group tests

Two buttons on the coach Dashboard, **Track a new session** and **Track a new test**
(`components/QuickStart.tsx`). They are plain buttons on the page, always shown. They
are not a widget, so `CustomizeDashboard` cannot hide them. Cole asked for them so he
can run two athletes through the same test at once on one device (the OnBaseU app his
tests come from is one athlete per device).

- **One picker for both flows.** `AthletePicker` is a single presentational component.
  `QuickStart` feeds it from `/api/athletes/overview`, fetched only once a picker is
  wanted (the homepage costs nothing extra until a button is pressed). Picks are held
  by athlete id, and the ids come back in roster order, not click order.
- **A session** opens the existing `GroupSession` (see Key components). Nothing new
  there.
- **A test** opens `GroupTest`, for movement screens and Pitching Inhibitors only.
  Strength is excluded by Cole's choice. `GroupTest` mounts one `ScreenForm` or
  `DeliveryForm` per athlete, one tab each. A form that has been visited stays mounted
  and is hidden rather than unmounted, so flipping tabs loses nothing. It also mounts
  any athlete whose saved draft exists, so that athlete's tab shows its dot after a
  reload.
- **Tab labels** are first names, plus a last initial when two first names clash. The
  full name is the heading above the form and the tab's `aria-label`. A record that
  fails to load shows a Retry.
- **Drafts** (`lib/testDraft.ts`) live in localStorage under
  `veloladder:testdraft:<type>:<athleteId>` and survive a reload by Cole's choice. A
  draft exists only while there are answers. Only a non-empty string (a screen reading)
  or `true` (a delivery flaw) counts, and anything else in storage is dropped on load.
  Saving a draft with no answers removes it instead of writing an empty one. An entry
  with no answers always opens on today. One with answers keeps its date.
- **"Has answers" is the dirty signal.** The forms' `onDirty` means "has unsaved
  ANSWERS". A notes-only change does not count, so it never lights a tab dot and Save
  all never includes it.
- **Save all (N)** covers exactly the athletes with unsaved answers. It runs one
  athlete at a time and reports failures per athlete. A **clean** Pitching Inhibitors
  assessment (nothing flagged) is saved only by that athlete's own Save button, never
  by Save all.
- **No delete in group mode.** Delete stays on the athlete's own page.
  "Record a different date instead" is not offered in group mode either.
- **No API or schema change.** No `/api/setup` run is needed for this feature.
- **`ScreenModal` and `DeliveryModal` are thin frames** around `ScreenForm` and
  `DeliveryForm`. The form logic lives in the forms, and the single-athlete modal and
  `GroupTest` share it.

Rules to keep when changing this:

- **Drafts belong to the group test only.** The single-athlete modals never read or
  write them. The one exception: a successful save on an athlete's own page clears a
  stored draft for the SAME date as the screen just saved (a draft for another date is
  a different screen and stays). Without that, a leftover group draft came back over
  the complete record and Save all posted the partial answers over it. The clear is in
  `ScreenForm` and `DeliveryForm`, only when `persist` is false. With `persist` on, the
  persist effect clears the draft once the baseline moves, and clearing in the save
  closure would lose answers typed while the request is in flight.
- **Which record a form opens on.** An existing record on today's date, or on the
  draft's date when there is a draft, opens as an edit with the date locked. A draft
  whose date has no record is a new entry on that date.
- **Records load once.** `AthletePanel` waits for the athlete's records, works out the
  draft and `initial` once, and must never re-derive them on revalidation, or the form
  the coach is typing in would reset. `register` must be held in a ref by the parent,
  never in state, because the forms call it after every render.
- **Archived athletes are not offered** in the picker.
- **Refreshed data.** After saves and when a run is closed, `QuickStart` re-fetches
  `/api/dashboard`, `/api/screens/overview` and `/api/delivery/overview`
  (`REFRESH_KEYS`). A new consumer of test data must be added to that list.
- **Draft lifecycle.** A draft is cleared after a successful save. It is kept after a
  failed save and when the screen is closed, which is why a dot can reappear the next
  time the same athlete is picked for that test.

Known limits, all deliberate:

- A saved record whose every answer was cleared has no answers, so it is saved only
  by that athlete's own Save, and its tab shows no dot. For a movement screen that
  Save also needs a note left in place, because the server refuses a screen with no
  findings and no notes.
- The group screen has no delete.
- Save all is sequential. A failure stops nothing, it is listed against that athlete.

The velocity side has the same rule in `lib/draft.ts`: an entry with no numbers opens
on today, and one with numbers keeps its date (as does one editing an existing
session). Before that fix (commit 5a10c1c) pressing Save with nothing entered left an
empty draft behind that dated every later session on an old day.

## Confirmations on the velocity pop-ups

Two pop-ups enter velocity numbers: `SessionModal` (one athlete, opened from
`AthleteProfile`) and `GroupEntryModal` (several, opened by `GroupSession`). Both now ask
before anything irreversible-feeling happens. Nothing else does: the movement screen,
Pitching Inhibitors, recovery and lift pop-ups, and `GroupTest` are deliberately NOT
covered, and the API, routes and schema are untouched.

**Leave prompt** ("Leave this session?", Keep editing is the focused default). The X, a
click on the dimmed area and Escape open it, every time, even with an empty form.
`Leave` calls the modal's own `onClose`, so callers (`AthleteProfile`, `GroupSession`,
`QuickStart`) did not change. Exception: `SessionModal` on `step === "pick"` (only
choosing mound or pull-down, nothing entered) closes instantly; the back arrow never
prompts. `GroupEntryModal` has no such step, so it always prompts. The prompt lives inside
each modal (`leaving` state).

**Save prompt.** `EntryForm` is unchanged and still calls `onSave` / `onSaveAll`. The
callers split each into a request step (the old validation, then open the confirm, send
nothing) and the old save body, which only the confirm's button runs: `requestSaveOne` /
`requestSaveAll` / `confirmSave` in `GroupSession`, `requestSave` / `confirmSave` in
`AthleteProfile`. The wording and the "best 100% throw" and date logic are pure and live in
`lib/saveSummary.ts` (it asks `throwsFromDraft`, so it lists exactly who the post would
save). The confirm's buttons are disabled while a save is in flight and a ref guard stops a
fast double click; a failed save closes the confirm and shows the usual error in the pop-up.

**Two hazards, both tested.**
- Render `ConfirmDialog` as a SIBLING after the pop-up's `.modal-backdrop`, never inside it
  and not in a portal. React events bubble through the React tree, so a confirm inside the
  backdrop would hand its dimmed-area clicks to the backdrop's `onClick`, which is what opens
  the leave prompt. The caller's save confirm goes in through the modals' optional `overlay`
  prop for the same reason.
- The pop-up's document-level Escape listener must do nothing while any confirm is open
  (`confirmOpen = leaving || !!overlay`). Otherwise one Escape cancels the confirm AND opens
  the leave prompt, and the result depends on listener registration order.

Tests: `lib/saveSummary.test.ts`, `components/ConfirmDialog.test.tsx`,
`SessionModal.test.tsx`, `GroupEntryModal.test.tsx`, `GroupSession.confirm.test.tsx`,
`AthleteProfile.confirm.test.tsx` (stubs `ResizeObserver` and `matchMedia` for the chart).
The one edit to an older test: `QuickStart.test.tsx` "closing a session screen refreshes the
same three" now also clicks Leave, because the X no longer closes in one click.

**Save all and partial failure (GroupSession).** Save all posts the athletes one after
another. Each success is recorded the moment it happens: the athlete's tab is ticked and,
for the active athlete, the on-screen draft is cleared. If a later athlete fails, the
message says how many saved ("Saved 1, but not everyone. ..."), the roster is told, and
a retry lists only the athletes still unsaved. Without this, a retry re-wrote the active
athlete's on-screen numbers into storage and posted the same session a second time.
Known remaining limit: if a request reaches the server but its reply is lost, the app
cannot tell it was saved and a retry would post it again (the sessions API has no
idempotency key).

## Row level security (schema v30)

Supabase serves the `public` schema over its own web API. A table with row level
security off can be read and changed there by anyone holding the project address and
anon key, going around every login and role check in this app. It was off on every
table until 2026-11-30, when Cole turned it on by hand after Supabase's warning emails.

**The last block of `SCHEMA_SQL` now turns it on** for every table the connected
database user owns. **Keep it last:** a table created below it would arrive unlocked
(`lib/schema.test.ts` fails if one does).

- **No policies, on purpose.** No policies means the web API gets nothing. Supabase's
  assistant suggests adding some; do not. Its "RLS enabled, no policy" notes are expected.
- **The app is unaffected** because it connects directly as the tables' owner, and row
  level security does not apply to an owner. **Never `FORCE` it**: that would hide the
  app's own data from the app.
- **`/api/setup` reports `unlocked`**, the tables still open. It should be `[]`. Anything
  named belongs to a different database user and has to be locked by hand.

## Velocity ceiling (120 mph)

`MAX_VELO_MPH` in `lib/velo.ts`. A missed decimal turns 83.9 into 839, so anything over
120 is treated as a typo (120.0 is allowed).

- **While typing** the box is marked red with a message. Typing is never blocked on
  purpose: refusing the 9 in 839 would leave a believable 83 that saves unnoticed. The
  app suggests the decimal but never changes a number.
- **Saving** is stopped before the confirm box. Save all is held back entirely and names
  each athlete and number; saving one athlete checks only theirs.
- **The server rejects the whole session** with the same message. Before this it blanked
  anything over 130 and saved the rest, so a throw could vanish silently.
- **Stored sessions are read as before.** An older value between 121 and 130 still shows
  and still counts; editing that session asks for it to be fixed first.

## Full names in group sheets

Both group screens (velocity `GroupSession`, tests `GroupTest`) put the **full name** on
every tab, and show the active athlete's full name as a heading above the form
(`.group-test-name`). The velocity sheet's heading comes from `GroupEntryModal`, taken from
the active tab. "Save Jake Bell only" uses the full name too. Before this the tabs said
"Jake" (velocity) or "Jake B." (tests), so two athletes sharing a first name could be
mixed up. The tab strip wraps, so long names are fine.

## Email reminders

Two Vercel Cron jobs (`vercel.json`), each once a day. Hobby only promises the hour, so
each can fire anywhere within it, and Denver time shifts with daylight saving.

| Job | UTC | Denver |
|---|---|---|
| `/api/cron/reminders` (athletes) | 18:00 | noon-1 PM summer, 11-noon winter |
| `/api/cron/coach-digest` (coaches) | 21:00 | 3-4 PM summer, 2-3 PM winter |

- **`CRON_SECRET`** (16+ characters) guards both. Without it both answer 401 and nothing is
  ever sent. Vercel reads it at build time, so changing it needs a redeploy.
- **Daily reminder:** switch on (roster column), not opted out, not archived, account set up,
  has an email, no check-in dated today in Denver. Re-checked just before each send.
- **Unclaimed accounts:** days 3, 7 and 14 after the invite, keeping the same link and
  extending it 14 days. A new invite restarts the count.
- **Claims:** one `reminder_sends` row per athlete, kind and Denver day, so a run delivered
  twice emails nobody twice. Cap 70 a day, unclaimed first.
- **Coach list:** to every address in `COACH_EMAILS`, once a day (`coach_digests`), counts
  only in the subject. Nobody switched on means no email. Addresses are lowercased and
  de-duplicated; a failed or unsent list is logged as `[coach-digest]`, with no names or
  addresses.
- **Stop link:** sets `athletes.reminder_optout` and nothing else. The athlete gets no more
  daily emails but stays on the coach list, marked "(stopped emails)". Only **Turn emails
  back on** on the Athletes page lifts it; the switch does not. Unclaimed-account reminders
  are unaffected. The link is signed with `AUTH_SECRET`. **Changing `AUTH_SECRET` breaks every stop link
  already sent**, so rotate it before the first reminder or accept that.
- **A corrected email kills the old invite link** for an athlete who has not set up yet.
- **Homepage line** adds up the athlete runs of the latest run's Denver day, and warns after
  36 hours.
- **Schema v32** (needs one `/api/setup` run): `athletes.reminder_optout` and
  `coach_digests`, on top of v31's columns and tables. Run setup right after any deploy that
  adds a table or column here.

## Local development

Node is installed via **nvm** (`~/.nvm`, Node v24). If `node` isn't found, run:
`export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"` (or `. ~/.nvm/nvm.sh`).

```bash
cd ~/velo-ladder
npm install
cp .env.example .env.local          # USE_PGLITE=1 is set — no external DB needed
#   set AUTH_SECRET and COACH_PASSWORD in .env.local
npm run dev
# then hit once:  http://localhost:3000/api/setup?key=dev-setup-key&seed=1
# sign in with COACH_EMAILS + COACH_PASSWORD from .env.local
```

`npm run build` for a production build. The local DB file is `./.pglite-data/`
(gitignored) — `rm -rf .pglite-data` to reset.

### Production env vars (Vercel → Settings → Environment Variables)

| Name | Notes |
|---|---|
| `DATABASE_URL` | Supabase **Transaction pooler** URI, port 6543, password URL-encoded |
| `AUTH_SECRET` | random 40+ chars (`openssl rand -base64 33`) |
| `AUTH_URL` | `https://velo-ladder.vercel.app` |
| `COACH_EMAILS` | `cole@fastcolorado.com` (comma-separated for multiple coaches) |
| `COACH_PASSWORD` | shared coach password |
| `SETUP_KEY` | random string, used for `/api/setup` |
| `CRON_SECRET` | 16+ characters, guards the two scheduled email jobs |

---

## Gotchas learned (read before next session)

- **`CREATE TABLE IF NOT EXISTS` is not a migration.** It silently does nothing when
  the table exists, so changing `lib/schema.ts` does **not** change a database that
  was already set up. This bit hard: the magic-link schema had
  `created_by text REFERENCES users(id)`, the password rewrite dropped the `users`
  table from the file, and production kept the constraint — so *every* session insert
  failed with `23503 ... is not present in table "users"` while looking like a broken
  Save button. Any column/constraint change needs an explicit `ALTER ... IF EXISTS`
  statement added to `SCHEMA_SQL`, and `SCHEMA_VERSION` bumped.
- **Never write a migration that matches objects by name alone.** Supabase has its own
  managed `auth.users`; a cleanup loop keyed on `relname = 'users'` tried to alter
  `auth.identities` and failed with `must be owner of table identities`. Scope
  migrations to `nspname = 'public'` *and* an explicit list of our own tables, and wrap
  each DDL in a `BEGIN ... EXCEPTION WHEN OTHERS` so one failure can't abort setup.
- **`/api/setup` returns `schemaVersion`** — if it's missing from the response you are
  hitting a stale deployment, not a real failure. Errors name the failing statement
  (`statement 6/6 failed [...]`).
- **`execScript` splits on top-level `;` only** (`splitStatements` in `lib/db.ts`),
  respecting `$tag$ ... $tag$`, so `DO` blocks survive. Don't go back to `script.split(";")`.
- **Never let a save failure be a toast.** Errors from saving render inside the modal
  and persist (`form-error`); a 2.6 s toast behind a modal is invisible and makes a
  server error look like a dead button.

- **PGlite does not work inside React Server Components** — throws
  `The "path" argument must be of type string … Received an instance of URL`.
  All database access goes through **route handlers only**; pages call `auth()`
  (session/JWT, no DB) and everything else is client-fetched. Keep this pattern even
  though real Postgres in RSC would technically work.
- **Vercel env var changes require a redeploy** to take effect.
- **Supabase password resets** propagate to the pooler after ~2 min; the password in
  `DATABASE_URL` must exactly match what was set in Supabase. Letters+numbers only
  avoids URL-encoding pain.
- **Email login was abandoned** — Google Workspace (`fastcolorado.com`, which Cole
  doesn't administer) blocks app passwords, and Resend couldn't verify that domain.
  Password auth replaced it. Emailing *invites* is a different thing and is built
  on `powerpitcherpathway.com`, which Cole does control (see **Emailing invites**).
- **`next-auth` is on a beta** (`5.0.0-beta.32`). Credentials + JWT, no adapter.
- **In-progress entry is saved to `localStorage`** keyed
  `veloladder:draft:<athleteId>:<tracker>` — this is what makes tab-switching in the
  group modal lossless across reloads.

---

## Onboarding an athlete

Click **+ Invite athlete** (top right of the roster), enter a name and login email,
and it creates the athlete and emails them their invite in one step (or copies the
link, if email isn't set up). For someone already on the roster, **Email invite**
in their Access column re-sends it, and **Copy invite link** hands you the link. They set their own password and land on
their profile. Links are single-use and expire after `INVITE_TTL_DAYS` (14).
Re-issuing revokes the previous link, which is how you fix one sent to the wrong
person. The raw token is returned only from the POST that mints it and never
appears in any athlete listing.

Coaches are still env-based: add the address to `COACH_EMAILS` (comma-separated)
and redeploy; they sign in with the shared `COACH_PASSWORD`. If coaches ever need
individual passwords, that wants a `coaches` table rather than an env var.

## Next steps / open questions

Cole plans to **"add a whole bunch of other things" to the athlete profile page** —
scope undefined. Likely candidates, none confirmed:

- More views/metrics on the profile (the old TRAQ system had org / team / level /
  status columns on its athlete list, and a "Meaning: max 👁" per-weight metric
  toggle — Cole declined the toggle earlier; revisit if asked).
- Filters / columns on the Athletes roster table.
- `training_sessions.created_by` is recorded but never shown — could surface "logged
  by coach vs. self".
- No pull-down vs. mound cross-comparison view yet.
- No date-range filtering on the progress chart or history.
- Per-weight PR/Avg/Floor cards were deliberately **removed from the profile page**
  (Cole's call — chart + history only). They still appear inside the entry lanes while
  logging. Revisit if athletes ask for exact numbers at a glance.

**Resolved:** the 3-line chart (best = amber, average = blue, floor = green) reads
clearly in light theme on both desktop and mobile — verified.
