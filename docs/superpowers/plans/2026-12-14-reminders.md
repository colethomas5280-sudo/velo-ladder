# Email Reminders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Email athletes a daily recovery check-in reminder and a day 3/7/14 "set up your account" reminder, automatically.

**Architecture:** A once-a-day Vercel Cron calls a secret-protected route. `lib/reminders.ts` picks who is due, claims a row per athlete per Denver day (so nothing sends twice), sends through the existing Resend code and records the run. Pure date rules live in `lib/reminderRules.ts`.

**Tech Stack:** Next.js 16.3 App Router, React 19, TypeScript, Postgres (`pg` in production, PGlite locally and in tests), Resend over HTTP, Node's test runner.

**Spec:** `docs/superpowers/specs/2026-12-14-reminders-design.md`

## Global Constraints

- Read the relevant guide in `node_modules/next/dist/docs/` before writing Next code (`AGENTS.md`).
- Daily cap: `70`. Unclaimed days: `3, 7, 14`. Cron: `0 18 * * *`. Time zone: `America/Denver`.
- "Today" for reminders is always the Denver date, never `todayISO()` on the server.
- Email copy is verbatim from the spec. Sign-off is `Coach Cole` / `FAST Performance, Denver`.
- The recipient is always the athlete's stored `invite_email`, never anything from a request.
- Never modify `canSeeAthlete`. Only a coach may set `dailyReminder`.
- The row-level-security block stays **last** in `SCHEMA_SQL`.
- The repo is public: no real athlete names or secrets. Do not read `.env.local`.
- Client components may import only **types** from server modules (`lib/clientSafe.test.ts`).
- One test file: `node --import tsx --test --test-reporter=spec --experimental-test-module-mocks <file>`
- Full gate: `rm -rf .next/static .next/server && npm run verify`
- Every commit message ends with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Commit on local `main`; Cole pushes.
- Each commit step stages that task's **Files** and nothing else.
- Back a file up with `cp` before a mutation check; never `git checkout` a file with uncommitted work.

---

### Task 1: Schema v31, the coach's switch, and the invite clock

**Files:**
- Modify: `lib/schema.ts` (`SCHEMA_VERSION`, new block above `-- v30:`), `db/schema.sql` (generated)
- Modify: `lib/types.ts` (`Athlete`), `lib/data.ts` (`toAthlete`, `AthletePatch`, `updateAthlete`, `createInvite`, export `randomToken`)
- Modify: `app/api/athletes/[id]/route.ts` (PATCH)
- Test: `lib/schema.test.ts` (append), Create: `lib/reminderData.test.ts`

**Interfaces:**
- Produces: columns `athletes.daily_reminder`, `athletes.invite_sent_at`, `athletes.invite_reminders`; tables `reminder_sends`, `reminder_runs`; `Athlete.dailyReminder: boolean`; `AthletePatch.dailyReminder?: boolean`; `export function randomToken(): string` from `lib/data`.

- [ ] **Step 1: Write the failing upgrade test** (append to `lib/schema.test.ts`)

```ts
test("v31 upgrades a v30 database: pending invites start their count once, and nothing else moves", async () => {
  const marker = SCHEMA_SQL.indexOf("-- v31:");
  assert.ok(marker > -1, "could not find the v31 block");
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL.slice(0, marker));
  assert.ok(!(await columnsOf(db, "athletes")).includes("daily_reminder"), "the stand-in is pre-v31");
  await db.query(`
    INSERT INTO athletes (id, name, invite_email, password_hash, invite_token, invite_expires, archived) VALUES
      ('pending', 'Pending', 'p@x.test', NULL,   'tok-p', now() - interval '20 days', false),
      ('claimed', 'Claimed', 'c@x.test', 'hash', NULL,    NULL,  false),
      ('never',   'Never',   'n@x.test', NULL,   NULL,    NULL,  false),
      ('gone',    'Gone',    'g@x.test', NULL,   'tok-g', now(), true)
  `);

  await applyAsProduction(db, SCHEMA_SQL);
  const read = async () =>
    (await db.query(
      "SELECT id, daily_reminder, invite_sent_at, invite_reminders, invite_token FROM athletes ORDER BY id",
    )).rows;
  const first = await read();
  const by = (id: string) => first.find((r) => r.id === id)!;
  assert.ok(by("pending").invite_sent_at !== null, "the pending invite starts its count");
  assert.equal(by("claimed").invite_sent_at, null);
  assert.equal(by("never").invite_sent_at, null, "never invited, never reminded");
  assert.equal(by("gone").invite_sent_at, null);
  assert.equal(by("pending").invite_token, "tok-p", "the link itself is untouched");
  assert.ok(first.every((r) => r.daily_reminder === false && r.invite_reminders === 0));

  await applyAsProduction(db, SCHEMA_SQL);
  assert.deepEqual(await read(), first, "a second setup does not restart anyone's count");
  assert.deepEqual(await unlockedIn(db), [], "the new tables are locked");
});
```

- [ ] **Step 2: Write the failing data and route tests** (`lib/reminderData.test.ts`)

```ts
import { test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* The coach's switch and the invite clock, against a real (PGlite) database. */

process.env.USE_PGLITE = "1";
process.env.DATABASE_URL = "";
const DB_DIR = mkdtempSync(join(tmpdir(), "velo-reminder-data-"));
process.env.PGLITE_DIR = DB_DIR;
process.env.COACH_EMAILS = "coach@r.test";
after(async () => {
  const { closeDb } = await import("@/lib/db");
  await closeDb();
  rmSync(DB_DIR, { recursive: true, force: true });
});

let signedInAs: string | null = "coach@r.test";
mock.module("@/lib/auth", {
  exports: { auth: async () => (signedInAs ? { user: { email: signedInAs } } : null) },
} as Parameters<typeof mock.module>[1]);

let data: typeof import("@/lib/data");
let sql: typeof import("@/lib/db").sql;
let route: typeof import("../app/api/athletes/[id]/route");
let id = "";

before(async () => {
  const db = await import("@/lib/db");
  sql = db.sql;
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await db.execScript(SCHEMA_SQL);
  data = await import("@/lib/data");
  id = (await data.createAthlete({ name: "Sam One", inviteEmail: "sam@r.test" })).id;
  route = await import("../app/api/athletes/[id]/route");
});

const patch = (body: unknown) =>
  route.PATCH(
    new Request("http://r.test/api", { method: "PATCH", body: JSON.stringify(body) }),
    { params: Promise.resolve({ id }) },
  );

test("the switch starts off and a coach can flip it both ways", async () => {
  signedInAs = "coach@r.test";
  assert.equal((await data.getAthlete(id))!.dailyReminder, false);
  assert.equal((await patch({ dailyReminder: true })).status, 200);
  assert.equal((await data.getAthlete(id))!.dailyReminder, true);
  await patch({ dailyReminder: false });
  assert.equal((await data.getAthlete(id))!.dailyReminder, false);
});

test("an athlete cannot flip their own switch through the app", async () => {
  signedInAs = "sam@r.test";
  const res = await patch({ dailyReminder: true });
  assert.equal(res.status, 200, "ignored, like any field they cannot edit");
  assert.equal((await data.getAthlete(id))!.dailyReminder, false);
  signedInAs = "coach@r.test";
});

test("making an invite starts the clock and clears the count, every time", async () => {
  await sql`UPDATE athletes SET invite_sent_at = now() - interval '30 days', invite_reminders = 3 WHERE id = ${id}`;
  await data.createInvite(id);
  const [r] = (await sql`
    SELECT invite_reminders, extract(epoch FROM (now() - invite_sent_at)) AS age FROM athletes WHERE id = ${id}
  `) as { invite_reminders: number; age: string }[];
  assert.equal(r.invite_reminders, 0);
  assert.ok(Number(r.age) < 60, "stamped now");
});
```

- [ ] **Step 3: Run both, confirm they fail**

Run: `node --import tsx --test --test-reporter=spec --experimental-test-module-mocks lib/schema.test.ts lib/reminderData.test.ts`
Expected: FAIL, "could not find the v31 block" and `dailyReminder` undefined.

- [ ] **Step 4: Add the schema block** in `lib/schema.ts`, directly **above** the `-- v30:` comment, and set `SCHEMA_VERSION = 31`

```sql
-- v31: email reminders.
--
-- daily_reminder is the coach's per-athlete switch, off until ticked.
-- invite_sent_at starts the 3, 7 and 14 day count for an unclaimed account,
-- and invite_reminders is how many of those three are done.
ALTER TABLE athletes ADD COLUMN IF NOT EXISTS daily_reminder boolean NOT NULL DEFAULT false;
ALTER TABLE athletes ADD COLUMN IF NOT EXISTS invite_sent_at timestamptz;
ALTER TABLE athletes ADD COLUMN IF NOT EXISTS invite_reminders int NOT NULL DEFAULT 0;

-- Athletes already waiting on an invite when this arrives start their count
-- now. createInvite sets invite_sent_at from this version on, so a repeat run
-- finds nothing to change.
UPDATE athletes SET invite_sent_at = now()
WHERE invite_sent_at IS NULL AND invite_token IS NOT NULL
  AND password_hash IS NULL AND archived = false;

-- One row per reminder per athlete per Denver day. The unique key is what stops
-- a job that runs twice from emailing twice.
CREATE TABLE IF NOT EXISTS reminder_sends (
  id         bigserial PRIMARY KEY,
  athlete_id text NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('daily','unclaimed')),
  sent_on    date NOT NULL,
  status     text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed','sent','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (athlete_id, kind, sent_on)
);
CREATE INDEX IF NOT EXISTS reminder_sends_sent_on_idx ON reminder_sends(sent_on);

-- What each run did, for the line on the coach's homepage.
CREATE TABLE IF NOT EXISTS reminder_runs (
  id           bigserial PRIMARY KEY,
  ran_at       timestamptz NOT NULL DEFAULT now(),
  sent         int NOT NULL DEFAULT 0,
  failed       int NOT NULL DEFAULT 0,
  skipped      int NOT NULL DEFAULT 0,
  failed_names jsonb NOT NULL DEFAULT '[]'::jsonb,
  note         text NOT NULL DEFAULT ''
);
```

- [ ] **Step 5: Wire the data layer**

`lib/types.ts`, in `Athlete` after `hasInvite`:

```ts
  /** The coach's switch for the daily recovery check-in email. */
  dailyReminder: boolean;
```

`lib/data.ts`: in `toAthlete` add `dailyReminder: !!r.daily_reminder,`; add `dailyReminder?: boolean;` to `AthletePatch`; in `updateAthlete`, beside the `cnsThresholdPct` line:

```ts
  if (patch.dailyReminder !== undefined)
    set("daily_reminder", patch.dailyReminder);
```

In `createInvite` the UPDATE becomes:

```ts
  await sql`
    UPDATE athletes
    SET invite_token = ${token},
        invite_expires = now() + ${`${INVITE_TTL_DAYS} days`}::interval,
        invite_sent_at = now(),
        invite_reminders = 0
    WHERE id = ${id}
  `;
```

and `function randomToken` becomes `export function randomToken`.

`app/api/athletes/[id]/route.ts`, in PATCH: widen `extra` to `{ cnsThresholdPct?: number | null; dailyReminder?: boolean }` and add:

```ts
  if (isCoach && typeof body.dailyReminder === "boolean")
    extra.dailyReminder = body.dailyReminder;
```

- [ ] **Step 6: Regenerate the schema file and run the tests**

Run: `npx tsx scripts/schema-sql.ts`
Run: `node --import tsx --test --test-reporter=spec --experimental-test-module-mocks lib/schema.test.ts lib/schemaFile.test.ts lib/reminderData.test.ts lib/setupRoute.test.ts lib/athleteWire.test.ts`
Expected: PASS. Then `npx tsc --noEmit` and fix any fixture that needs `dailyReminder`.

- [ ] **Step 7: Commit** — `git add -A lib db app && git commit -m "Schema v31: reminder switch, invite clock and reminder tables"`

---

### Task 2: The date rules

**Files:**
- Create: `lib/reminderRules.ts`, `lib/reminderRules.test.ts`

**Interfaces:**
- Consumes: `daysBetween(a: string, b: string): number` from `lib/velo` (b minus a, in days).
- Produces: `UNCLAIMED_DAYS`, `DAILY_CAP`, `SEND_GAP_MS`, `denverDate(at: Date): string`, `unclaimedStage(invitedAt: Date, now: Date): number`. Client-safe: imports only `lib/velo`.

- [ ] **Step 1: Write the failing test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { denverDate, unclaimedStage } from "@/lib/reminderRules";

test("the Denver date holds until Denver's midnight, in summer and in winter", () => {
  assert.equal(denverDate(new Date("2026-07-02T05:30:00Z")), "2026-07-01");
  assert.equal(denverDate(new Date("2026-07-02T06:30:00Z")), "2026-07-02");
  assert.equal(denverDate(new Date("2026-12-15T06:30:00Z")), "2026-12-14");
  assert.equal(denverDate(new Date("2026-12-15T07:30:00Z")), "2026-12-15");
});

test("a stage is reached on days 3, 7 and 14 after the invite", () => {
  const invited = new Date("2026-12-01T19:00:00Z");
  const after = (days: number) => new Date(invited.getTime() + days * 86_400_000);
  assert.deepEqual(
    [0, 2, 3, 6, 7, 13, 14, 60].map((d) => unclaimedStage(invited, after(d))),
    [0, 0, 1, 1, 2, 2, 3, 3],
  );
});

test("days are Denver calendar days, not 24-hour blocks", () => {
  // Invited 11:30 PM Dec 1 in Denver; noon Dec 4 is day 3 though under 72 hours.
  assert.equal(
    unclaimedStage(new Date("2026-12-02T06:30:00Z"), new Date("2026-12-04T19:00:00Z")),
    1,
  );
});
```

- [ ] **Step 2: Run it, confirm it fails** (module not found)

- [ ] **Step 3: Implement**

```ts
import { daysBetween } from "@/lib/velo";

/*
 * When a reminder is due. Pure, so both the sending job and the homepage line
 * can use it. The server clock is UTC, so every "today" here is Denver's.
 */

export const UNCLAIMED_DAYS = [3, 7, 14] as const;
/** Reminder emails a day. Resend allows 100, and invites and resets share them. */
export const DAILY_CAP = 70;
/** Gap between sends. Resend allows 10 requests a second. */
export const SEND_GAP_MS = 150;

const DENVER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function denverDate(at: Date): string {
  const p = Object.fromEntries(DENVER.formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** How many of the unclaimed reminder days have arrived: 0 to 3. */
export function unclaimedStage(invitedAt: Date, now: Date): number {
  const days = daysBetween(denverDate(invitedAt), denverDate(now));
  return UNCLAIMED_DAYS.filter((d) => days >= d).length;
}
```

- [ ] **Step 4: Run it, confirm it passes**
- [ ] **Step 5: Commit** — `git commit -m "Reminder date rules: Denver days, 3/7/14"`

---

### Task 3: The two emails

**Files:**
- Modify: `lib/email.ts`, `lib/email.test.ts` (append)

**Interfaces:**
- Produces:
  - `sendCheckinReminder(to: string, name: string, links: { checkinUrl: string; stopUrl: string; oneClickUrl: string }): Promise<EmailResult>`
  - `sendUnclaimedReminder(to: string, name: string, url: string): Promise<EmailResult>`

- [ ] **Step 1: Write the failing tests** (append; add both names to the import)

```ts
const LINKS = {
  checkinUrl: "https://velo.test/checkin?a=a1",
  stopUrl: "https://velo.test/reminders/stop/a1.sig",
  oneClickUrl: "https://velo.test/api/reminders/stop?token=a1.sig",
};

test("the check-in reminder greets by first name, links the form and the way out", async () => {
  const r = await sendCheckinReminder("kid@x.test", "Jake Bell", LINKS);
  assert.equal(r.sent, true);
  const body = calls[0].body as { subject: string; text: string; html: string; to: string[]; headers: Record<string, string> };
  assert.deepEqual(body.to, ["kid@x.test"]);
  assert.equal(body.subject, "Log your recovery check-in");
  assert.ok(body.text.startsWith("Hi Jake,\n\nQuick one: log today's recovery check-in. It takes under a minute."));
  assert.ok(body.text.includes(LINKS.checkinUrl));
  assert.ok(body.text.includes(`Don't want these? Stop them here: ${LINKS.stopUrl}`));
  assert.ok(body.html.includes(`href="${LINKS.checkinUrl}"`));
  assert.ok(body.html.includes(`href="${LINKS.stopUrl}"`));
  assert.deepEqual(body.headers, {
    "List-Unsubscribe": `<${LINKS.oneClickUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
});

test("the unclaimed reminder carries the sign-up link and no unsubscribe headers", async () => {
  await sendUnclaimedReminder("kid@x.test", "Jake Bell", "https://velo.test/join/abc");
  const body = calls[0].body as { subject: string; text: string; headers?: unknown };
  assert.equal(body.subject, "Your Velo Ladder login is waiting");
  assert.ok(body.text.includes("Your Velo Ladder account is ready but not set up yet."));
  assert.ok(body.text.includes("https://velo.test/join/abc"));
  assert.ok(body.text.includes("The link works once and expires in 14 days."));
  assert.equal("headers" in body, false);
});

test("a name with markup in it cannot become markup in a reminder", async () => {
  await sendCheckinReminder("kid@x.test", "<b>Jake</b> Bell", LINKS);
  assert.ok(!(calls[0].body.html as string).includes("<b>"));
});
```

- [ ] **Step 2: Run, confirm they fail** (`sendCheckinReminder` is not a function)

- [ ] **Step 3: Implement** in `lib/email.ts`

`deliver` gains a third parameter and passes it on:

```ts
async function deliver(
  to: string,
  content: { subject: string; text: string; html: string },
  headers?: Record<string, string>,
): Promise<EmailResult> {
```

and inside the JSON body, after the `reply_to` spread: `...(headers ? { headers } : {}),`

Then add:

```ts
const firstName = (name: string) => name.trim().split(/\s+/)[0] || "there";
const signoffHtml = `<p>${SIGNATURE.map(esc).join("<br>")}</p>`;
const link = (url: string) => `<p><a href="${esc(url)}">${esc(url)}</a></p>`;

export function checkinReminderContent(name: string, checkinUrl: string, stopUrl: string) {
  const first = firstName(name);
  const text =
    `Hi ${first},\n\n` +
    `Quick one: log today's recovery check-in. It takes under a minute.\n\n` +
    `${checkinUrl}\n\n` +
    `${SIGNATURE.join("\n")}\n\n` +
    `Don't want these? Stop them here: ${stopUrl}`;
  const html =
    `<p>Hi ${esc(first)},</p>` +
    `<p>Quick one: log today&rsquo;s recovery check-in. It takes under a minute.</p>` +
    link(checkinUrl) +
    signoffHtml +
    `<p style="font-size:12px;color:#666">Don&rsquo;t want these? ` +
    `<a href="${esc(stopUrl)}">Stop them here</a>.</p>`;
  return { subject: "Log your recovery check-in", text, html };
}

export function unclaimedReminderContent(name: string, url: string) {
  const first = firstName(name);
  const text =
    `Hi ${first},\n\n` +
    `Coach Cole here. Your Velo Ladder account is ready but not set up yet. ` +
    `It's where we track your velocity and recovery.\n\n` +
    `Set your password here:\n\n${url}\n\n` +
    `The link works once and expires in 14 days. If you weren't expecting this, ` +
    `you can ignore it, or reply and let me know.\n\n` +
    SIGNATURE.join("\n");
  const html =
    `<p>Hi ${esc(first)},</p>` +
    `<p>Coach Cole here. Your Velo Ladder account is ready but not set up yet. ` +
    `It&rsquo;s where we track your velocity and recovery.</p>` +
    `<p>Set your password here:</p>` +
    link(url) +
    `<p>The link works once and expires in 14 days. If you weren&rsquo;t expecting ` +
    `this, you can ignore it, or reply and let me know.</p>` +
    signoffHtml;
  return { subject: "Your Velo Ladder login is waiting", text, html };
}

export function sendCheckinReminder(
  to: string,
  name: string,
  links: { checkinUrl: string; stopUrl: string; oneClickUrl: string },
): Promise<EmailResult> {
  return deliver(to, checkinReminderContent(name, links.checkinUrl, links.stopUrl), {
    "List-Unsubscribe": `<${links.oneClickUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
}

export function sendUnclaimedReminder(to: string, name: string, url: string): Promise<EmailResult> {
  return deliver(to, unclaimedReminderContent(name, url));
}
```

- [ ] **Step 4: Run, confirm the whole file passes**
- [ ] **Step 5: Commit** — `git commit -m "The two reminder emails"`

---

### Task 4: The stop link

**Files:**
- Create: `lib/reminderToken.ts`, `app/api/reminders/stop/route.ts`, `app/reminders/stop/[token]/page.tsx`, `components/StopReminderForm.tsx`
- Test: `lib/reminderStopRoute.test.ts`, `components/StopReminderForm.test.tsx`

**Interfaces:**
- Produces: `stopToken(athleteId: string): string`, `readStopToken(token: string): string | null`; `POST /api/reminders/stop` with the token in `?token=` or JSON `{ token }`.

- [ ] **Step 1: Write the failing route test** (`lib/reminderStopRoute.test.ts`)

```ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.USE_PGLITE = "1";
process.env.DATABASE_URL = "";
process.env.AUTH_SECRET = "test-secret-for-stop-links";
const DB_DIR = mkdtempSync(join(tmpdir(), "velo-stop-"));
process.env.PGLITE_DIR = DB_DIR;
after(async () => {
  const { closeDb } = await import("@/lib/db");
  await closeDb();
  rmSync(DB_DIR, { recursive: true, force: true });
});

let route: typeof import("../app/api/reminders/stop/route");
let tok: typeof import("@/lib/reminderToken");
let data: typeof import("@/lib/data");
let a = "";
let b = "";

before(async () => {
  const db = await import("@/lib/db");
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await db.execScript(SCHEMA_SQL);
  data = await import("@/lib/data");
  tok = await import("@/lib/reminderToken");
  a = (await data.createAthlete({ name: "Sam One", inviteEmail: "a@s.test" })).id;
  b = (await data.createAthlete({ name: "Pat Two", inviteEmail: "b@s.test" })).id;
  route = await import("../app/api/reminders/stop/route");
});
beforeEach(async () => {
  await data.updateAthlete(a, { dailyReminder: true });
  await data.updateAthlete(b, { dailyReminder: true });
});

const isOn = async (id: string) => (await data.getAthlete(id))!.dailyReminder;
const url = (q = "") => `http://s.test/api/reminders/stop${q}`;

test("a token reads back to its athlete and nobody else's", () => {
  assert.equal(tok.readStopToken(tok.stopToken(a)), a);
  const forged = `${b}.${tok.stopToken(a).split(".")[1]}`;
  assert.equal(tok.readStopToken(forged), null, "A's signature on B's id");
  for (const bad of ["", "nope", `${a}.`, `.${"x".repeat(43)}`])
    assert.equal(tok.readStopToken(bad), null, bad);
});

test("the page button turns off that athlete's switch only", async () => {
  const res = await route.POST(new Request(url(), { method: "POST", body: JSON.stringify({ token: tok.stopToken(a) }) }));
  assert.equal(res.status, 200);
  assert.equal(await isOn(a), false);
  assert.equal(await isOn(b), true);
});

test("Gmail's one-click POST works: token in the address, a form body", async () => {
  const res = await route.POST(
    new Request(url(`?token=${tok.stopToken(a)}`), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(await isOn(a), false);
});

test("an altered token changes nothing", async () => {
  const res = await route.POST(new Request(url(), { method: "POST", body: JSON.stringify({ token: `${b}.wrong` }) }));
  assert.equal(res.status, 400);
  assert.equal(await isOn(b), true);
});

test("opening the link changes nothing and goes to the confirm page", async () => {
  const t = tok.stopToken(a);
  const res = await route.GET(new Request(url(`?token=${t}`)));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), `http://s.test/reminders/stop/${t}`);
  assert.equal(await isOn(a), true);
  assert.equal((await route.GET(new Request(url()))).status, 400);
});
```

- [ ] **Step 2: Write the failing component test** (`components/StopReminderForm.test.tsx`)

```tsx
import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import StopReminderForm from "./StopReminderForm";

beforeEach(() => cleanup());

function mockFetch(status: number) {
  const calls: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: "That link isn't valid" }), { status });
  }) as typeof fetch;
  return calls;
}
const press = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Stop the daily reminder" }));
    await new Promise((r) => setTimeout(r, 20));
  });

test("nothing is sent until the button is pressed, then it confirms", async () => {
  const calls = mockFetch(200);
  render(<StopReminderForm token="a1.sig" />);
  assert.equal(calls.length, 0);
  await press();
  assert.deepEqual(calls, [{ url: "/api/reminders/stop", body: { token: "a1.sig" } }]);
  assert.ok(screen.queryByText(/won't get the daily reminder/i) !== null);
});

test("a failure is said out loud and the button stays", async () => {
  mockFetch(400);
  render(<StopReminderForm token="a1.sig" />);
  await press();
  assert.ok(screen.queryByRole("alert") !== null);
  assert.ok(screen.queryByRole("button", { name: "Stop the daily reminder" }) !== null);
});
```

- [ ] **Step 3: Run both, confirm they fail**

- [ ] **Step 4: Implement**

`lib/reminderToken.ts`:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * The "stop these reminders" link. It is the athlete's id plus a signature, so
 * it needs no database column, cannot be guessed or moved to another athlete,
 * and can do exactly one thing. It does not expire: an unsubscribe link in an
 * old email has to keep working.
 */
function sign(athleteId: string): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  return createHmac("sha256", secret).update(`stop-daily-reminder:${athleteId}`).digest("base64url");
}

export const stopToken = (athleteId: string) => `${athleteId}.${sign(athleteId)}`;

export function readStopToken(token: string): string | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const want = Buffer.from(sign(id));
  return given.length === want.length && timingSafeEqual(given, want) ? id : null;
}
```

`app/api/reminders/stop/route.ts`:

```ts
import { sql } from "@/lib/db";
import { readStopToken } from "@/lib/reminderToken";
import { json, badRequest } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BAD = "That link isn't valid";

/** Public. Turns one athlete's daily reminder off, and can do nothing else. */
export async function POST(request: Request) {
  let token = new URL(request.url).searchParams.get("token") ?? "";
  if (!token) {
    const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
    if (typeof body?.token === "string") token = body.token;
  }
  const id = readStopToken(token);
  if (!id) return badRequest(BAD);
  await sql`UPDATE athletes SET daily_reminder = false WHERE id = ${id}`;
  return json({ ok: true });
}

/** A mail app that opens the address gets the confirm page. Opening changes nothing. */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!readStopToken(token)) return badRequest(BAD);
  return Response.redirect(new URL(`/reminders/stop/${token}`, request.url), 302);
}
```

`components/StopReminderForm.tsx`:

```tsx
"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/fetcher";

export default function StopReminderForm({ token }: { token: string }) {
  const [state, setState] = useState<"ask" | "busy" | "done">("ask");
  const [err, setErr] = useState<string | null>(null);

  async function stop() {
    setState("busy");
    setErr(null);
    try {
      await api("/api/reminders/stop", "POST", { token });
      setState("done");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't do that. Check your connection and try again.");
      setState("ask");
    }
  }

  if (state === "done")
    return (
      <div className="card pad login-card">
        <h3>Done</h3>
        <p>You won&apos;t get the daily reminder any more. Your coach can turn it back on.</p>
      </div>
    );

  return (
    <div className="card pad login-card">
      <h3>Stop the daily check-in reminder?</h3>
      {err && (
        <p className="form-error" role="alert">
          {err}
        </p>
      )}
      <button className="btn primary" onClick={stop} disabled={state === "busy"}>
        Stop the daily reminder
      </button>
    </div>
  );
}
```

`app/reminders/stop/[token]/page.tsx`:

```tsx
import { readStopToken } from "@/lib/reminderToken";
import StopReminderForm from "@/components/StopReminderForm";

export const dynamic = "force-dynamic";

export default async function StopReminderPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return (
    <div className="wrap">
      <div className="appbar">
        <span className="mark">
          <span className="dot" />
          Velo Ladder
        </span>
      </div>
      {readStopToken(token) ? (
        <StopReminderForm token={token} />
      ) : (
        <div className="card pad login-card">
          <h3>This link isn&rsquo;t valid</h3>
          <p>Reply to the reminder email and your coach will turn it off.</p>
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 5: Run both tests plus `lib/athleteWire.test.ts` and `lib/clientSafe.test.ts`, confirm they pass**
- [ ] **Step 6: Commit** — `git commit -m "Stop link for the daily reminder"`

---

### Task 5: The sending job

**Files:**
- Create: `lib/reminders.ts`, `lib/reminders.test.ts`

**Interfaces:**
- Consumes: Task 1 columns and `randomToken`, `INVITE_TTL_DAYS`; Task 2 rules; Task 3 senders; Task 4 `stopToken`.
- Produces:
  - `type RunSummary = { sent: number; failed: number; skipped: number; failedNames: string[]; note: string }`
  - `type ReminderStatus = RunSummary & { ranAt: string }`
  - `runReminders(opts: { origin: string; now?: Date; cap?: number; gapMs?: number }): Promise<RunSummary>`
  - `lastReminderRun(): Promise<ReminderStatus | null>`

- [ ] **Step 1: Write the failing tests** (`lib/reminders.test.ts`)

```ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* The whole job against a real (PGlite) database, with only Resend stubbed. */

process.env.USE_PGLITE = "1";
process.env.DATABASE_URL = "";
process.env.AUTH_SECRET = "test-secret-for-reminders";
const DB_DIR = mkdtempSync(join(tmpdir(), "velo-reminders-"));
process.env.PGLITE_DIR = DB_DIR;
after(async () => {
  const { closeDb } = await import("@/lib/db");
  await closeDb();
  rmSync(DB_DIR, { recursive: true, force: true });
});

const NOW = new Date("2026-12-14T18:10:00Z"); // 11:10 AM in Denver
const TODAY = "2026-12-14";
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

type Sent = { to: string[]; subject: string; text: string };
let sent: Sent[] = [];
let failFor = "";

let r: typeof import("@/lib/reminders");
let sql: typeof import("@/lib/db").sql;

before(async () => {
  const db = await import("@/lib/db");
  sql = db.sql;
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await db.execScript(SCHEMA_SQL);
  r = await import("@/lib/reminders");
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Sent;
    if (body.to[0] === failFor)
      return new Response(JSON.stringify({ message: "rejected" }), { status: 422 });
    sent.push(body);
    return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
  }) as typeof fetch;
});

beforeEach(async () => {
  await sql`DELETE FROM athletes`;
  await sql`DELETE FROM reminder_runs`;
  sent = [];
  failFor = "";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_FROM = "Velo Ladder <invites@example.test>";
});

let n = 0;
type Over = Partial<{
  email: string | null; claimed: boolean; on: boolean; archived: boolean;
  token: string | null; invited: Date | null; expired: boolean; reminded: number;
}>;
async function athlete(o: Over = {}) {
  n += 1;
  const id = `a${n}`;
  const email = o.email === undefined ? `${id}@r.test` : o.email;
  const token = o.token ?? null;
  const expires = token ? new Date(Date.now() + (o.expired ? -DAY : 3 * DAY)).toISOString() : null;
  await sql`
    INSERT INTO athletes (id, name, invite_email, password_hash, daily_reminder, archived,
                          invite_token, invite_expires, invite_sent_at, invite_reminders)
    VALUES (${id}, ${`Kid ${n}`}, ${email}, ${o.claimed ? "hash" : null}, ${o.on ?? false},
            ${o.archived ?? false}, ${token}, ${expires},
            ${o.invited ? o.invited.toISOString() : null}, ${o.reminded ?? 0})
  `;
  return { id, email: email ?? "" };
}
const switchedOn = (o: Over = {}) => athlete({ claimed: true, on: true, ...o });
const pending = (days: number, o: Over = {}) =>
  athlete({ token: `tok-${n + 1}`, invited: daysAgo(days), ...o });
const checkIn = (id: string, date: string) =>
  sql`INSERT INTO recovery_entries (id, athlete_id, date) VALUES (${`r-${id}-${date}`}, ${id}, ${date})`;
const run = (over: { cap?: number; now?: Date } = {}) =>
  r.runReminders({ origin: "https://velo.test", now: NOW, gapMs: 0, ...over });
const recipients = () => sent.map((s) => s.to[0]).sort();

test("a switched-on athlete with no check-in today gets one, with working links", async () => {
  const a = await switchedOn();
  const out = await run();
  assert.equal(out.sent, 1);
  assert.deepEqual(recipients(), [a.email]);
  assert.ok(sent[0].text.includes(`https://velo.test/checkin?a=${a.id}`));
  assert.ok(sent[0].text.includes(`https://velo.test/reminders/stop/${a.id}.`));
});

test("each condition on its own stops the daily reminder", async () => {
  await switchedOn({ on: false });
  await switchedOn({ claimed: false });
  await switchedOn({ email: null });
  await switchedOn({ archived: true });
  const logged = await switchedOn();
  await checkIn(logged.id, TODAY);
  assert.equal((await run()).sent, 0);
});

test("yesterday's check-in does not count for today", async () => {
  const a = await switchedOn();
  await checkIn(a.id, "2026-12-13");
  assert.equal((await run()).sent, 1);
});

test("running twice, or twice at once, sends once", async () => {
  await switchedOn();
  await run();
  await run();
  assert.equal(sent.length, 1);
  await sql`DELETE FROM reminder_sends`;
  sent = [];
  await Promise.all([run(), run()]);
  assert.equal(sent.length, 1);
});

test("unclaimed: nothing on day 2, one on day 3 with the same link kept alive", async () => {
  const early = await pending(2);
  const due = await pending(3);
  await run();
  assert.deepEqual(recipients(), [due.email]);
  assert.ok(!recipients().includes(early.email));
  const [row] = (await sql`
    SELECT invite_token, invite_reminders,
           extract(epoch FROM (invite_expires - now())) / 86400 AS days
    FROM athletes WHERE id = ${due.id}
  `) as { invite_token: string; invite_reminders: number; days: string }[];
  assert.ok(sent[0].text.includes(`https://velo.test/join/${row.invite_token}`));
  assert.ok(row.invite_token.startsWith("tok-"), "the earlier email or text still works");
  assert.ok(Number(row.days) > 13.9, "expiry pushed out 14 days");
  assert.equal(row.invite_reminders, 1);
});

test("unclaimed: an expired link is replaced", async () => {
  const a = await pending(7, { expired: true });
  await run();
  const [row] = (await sql`SELECT invite_token FROM athletes WHERE id = ${a.id}`) as { invite_token: string }[];
  assert.ok(!row.invite_token.startsWith("tok-"));
  assert.ok(sent[0].text.includes(`/join/${row.invite_token}`));
});

test("unclaimed: missed days give one reminder, not a burst", async () => {
  await pending(20);
  await run();
  await run({ now: new Date(NOW.getTime() + DAY) });
  assert.equal(sent.length, 1);
});

test("unclaimed: never invited, claimed, archived and no-email athletes get nothing", async () => {
  await athlete({ invited: daysAgo(5) });
  await pending(5, { claimed: true });
  await pending(5, { archived: true });
  await pending(5, { email: null });
  assert.equal((await run()).sent, 0);
});

test("unclaimed: a new invite restarts the count", async () => {
  const a = await pending(14, { reminded: 3 });
  assert.equal((await run()).sent, 0);
  const data = await import("@/lib/data");
  await data.createInvite(a.id);
  await sql`UPDATE athletes SET invite_sent_at = ${daysAgo(3).toISOString()} WHERE id = ${a.id}`;
  assert.equal((await run()).sent, 1);
});

test("the cap holds across runs, unclaimed first, and counts who was left out", async () => {
  const d = await switchedOn();
  await switchedOn();
  const u = await pending(3);
  const out = await run({ cap: 2 });
  assert.equal(out.sent, 2);
  assert.equal(out.skipped, 1);
  assert.deepEqual(recipients(), [d.email, u.email].sort());
  assert.equal((await run({ cap: 2 })).sent, 0, "the day's allowance is used up");
});

test("whoever was reminded least recently goes first", async () => {
  const first = await switchedOn();
  const second = await switchedOn();
  await run({ cap: 1 });
  assert.deepEqual(recipients(), [first.email]);
  sent = [];
  await run({ cap: 1, now: new Date(NOW.getTime() + DAY) });
  assert.deepEqual(recipients(), [second.email]);
});

test("one failure is named, does not stop the rest, and an unclaimed one is retried", async () => {
  const bad = await pending(3);
  await switchedOn();
  failFor = bad.email;
  const out = await run();
  assert.equal(out.sent, 1);
  assert.equal(out.failed, 1);
  assert.equal(out.failedNames.length, 1);
  failFor = "";
  sent = [];
  await run({ now: new Date(NOW.getTime() + DAY) });
  assert.ok(recipients().includes(bad.email), "tried again the next day");
});

test("with email not set up nothing is sent, and the run says why", async () => {
  await switchedOn();
  delete process.env.RESEND_API_KEY;
  const out = await run();
  assert.equal(out.sent, 0);
  assert.match(out.note, /isn't set up/);
  assert.equal((await r.lastReminderRun())!.note, out.note);
});

test("the last run is what the homepage reads", async () => {
  assert.equal(await r.lastReminderRun(), null);
  await switchedOn();
  await run();
  const last = (await r.lastReminderRun())!;
  assert.equal(last.ranAt, NOW.toISOString());
  assert.deepEqual([last.sent, last.failed, last.skipped, last.failedNames], [1, 0, 0, []]);
});
```

- [ ] **Step 2: Run, confirm it fails** (module not found)

- [ ] **Step 3: Implement** `lib/reminders.ts`

```ts
import { sql } from "@/lib/db";
import { randomToken, INVITE_TTL_DAYS } from "@/lib/data";
import {
  emailConfigured,
  sendCheckinReminder,
  sendUnclaimedReminder,
  type EmailResult,
} from "@/lib/email";
import { DAILY_CAP, SEND_GAP_MS, denverDate, unclaimedStage } from "@/lib/reminderRules";
import { stopToken } from "@/lib/reminderToken";
import { shiftDate } from "@/lib/velo";

/*
 * The daily reminder job. No HTTP lives here.
 *
 * Every send is claimed first as one row per athlete, kind and Denver day. The
 * scheduler can deliver the same run twice, and the unique key is what keeps
 * that from emailing anyone twice.
 */

export type RunSummary = {
  sent: number;
  failed: number;
  skipped: number;
  failedNames: string[];
  note: string;
};
export type ReminderStatus = RunSummary & { ranAt: string };

const KEEP_DAYS = 60;

type Job = {
  athleteId: string;
  name: string;
  kind: "daily" | "unclaimed";
  /** Null when there turned out to be nothing to send. */
  send: (origin: string) => Promise<EmailResult | null>;
};

async function unclaimedDue(now: Date, today: string): Promise<Job[]> {
  const rows = (await sql`
    SELECT a.id, a.name, a.invite_email, a.invite_sent_at, a.invite_reminders
    FROM athletes a
    WHERE a.archived = false AND a.password_hash IS NULL
      AND coalesce(a.invite_email, '') <> ''
      AND a.invite_token IS NOT NULL AND a.invite_sent_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM reminder_sends s
        WHERE s.athlete_id = a.id AND s.kind = 'unclaimed' AND s.sent_on = ${today}::date)
    ORDER BY a.invite_sent_at, a.id
  `) as { id: string; name: string; invite_email: string; invite_sent_at: string | Date; invite_reminders: number }[];

  return rows.flatMap((a): Job[] => {
    const stage = unclaimedStage(new Date(a.invite_sent_at), now);
    if (stage <= a.invite_reminders) return [];
    return [{
      athleteId: a.id,
      name: a.name,
      kind: "unclaimed",
      send: async (origin) => {
        // Keep the link they already have alive; make a new one only if it died.
        const [link] = (await sql`
          UPDATE athletes
          SET invite_token = CASE WHEN invite_expires > now() THEN invite_token ELSE ${randomToken()} END,
              invite_expires = now() + ${`${INVITE_TTL_DAYS} days`}::interval
          WHERE id = ${a.id} AND archived = false AND password_hash IS NULL AND invite_token IS NOT NULL
          RETURNING invite_token
        `) as { invite_token: string }[];
        if (!link) return null;
        const res = await sendUnclaimedReminder(a.invite_email, a.name, `${origin}/join/${link.invite_token}`);
        // Keyed on the token so a new invite made meanwhile is not overwritten.
        if (res.sent)
          await sql`UPDATE athletes SET invite_reminders = ${stage}
                    WHERE id = ${a.id} AND invite_token = ${link.invite_token}`;
        return res;
      },
    }];
  });
}

async function dailyDue(today: string): Promise<Job[]> {
  const rows = (await sql`
    SELECT a.id, a.name, a.invite_email FROM athletes a
    WHERE a.archived = false AND a.daily_reminder
      AND a.password_hash IS NOT NULL AND coalesce(a.invite_email, '') <> ''
      AND NOT EXISTS (SELECT 1 FROM recovery_entries r
        WHERE r.athlete_id = a.id AND r.date = ${today}::date)
      AND NOT EXISTS (SELECT 1 FROM reminder_sends s
        WHERE s.athlete_id = a.id AND s.kind = 'daily' AND s.sent_on = ${today}::date)
    ORDER BY (SELECT max(s.sent_on) FROM reminder_sends s
              WHERE s.athlete_id = a.id AND s.kind = 'daily') ASC NULLS FIRST,
             a.created_at, a.id
  `) as { id: string; name: string; invite_email: string }[];

  return rows.map((a) => ({
    athleteId: a.id,
    name: a.name,
    kind: "daily",
    send: (origin) => {
      const token = stopToken(a.id);
      return sendCheckinReminder(a.invite_email, a.name, {
        checkinUrl: `${origin}/checkin?a=${a.id}`,
        stopUrl: `${origin}/reminders/stop/${token}`,
        oneClickUrl: `${origin}/api/reminders/stop?token=${token}`,
      });
    },
  }));
}

async function usedOn(today: string): Promise<number> {
  const [{ n }] = (await sql`
    SELECT count(*)::int AS n FROM reminder_sends WHERE sent_on = ${today}::date
  `) as { n: number }[];
  return n;
}

async function claim(athleteId: string, kind: Job["kind"], today: string): Promise<string | null> {
  const [row] = (await sql`
    INSERT INTO reminder_sends (athlete_id, kind, sent_on)
    VALUES (${athleteId}, ${kind}, ${today}::date)
    ON CONFLICT (athlete_id, kind, sent_on) DO NOTHING
    RETURNING id
  `) as { id: string | number }[];
  return row ? String(row.id) : null;
}

async function record(out: RunSummary, now: Date) {
  await sql`
    INSERT INTO reminder_runs (ran_at, sent, failed, skipped, failed_names, note)
    VALUES (${now.toISOString()}, ${out.sent}, ${out.failed}, ${out.skipped},
            ${JSON.stringify(out.failedNames)}::jsonb, ${out.note})
  `;
}

export async function runReminders({
  origin,
  now = new Date(),
  cap = DAILY_CAP,
  gapMs = SEND_GAP_MS,
}: {
  origin: string;
  now?: Date;
  cap?: number;
  gapMs?: number;
}): Promise<RunSummary> {
  const today = denverDate(now);
  const out: RunSummary = { sent: 0, failed: 0, skipped: 0, failedNames: [], note: "" };

  await sql`DELETE FROM reminder_sends WHERE sent_on < ${shiftDate(today, -KEEP_DAYS)}::date`;
  await sql`DELETE FROM reminder_runs
            WHERE ran_at < ${new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString()}`;

  if (!emailConfigured()) {
    out.note = "Email isn't set up, so nothing was sent.";
    await record(out, now);
    return out;
  }

  const jobs = [...(await unclaimedDue(now, today)), ...(await dailyDue(today))];
  for (const job of jobs) {
    try {
      if ((await usedOn(today)) >= cap) {
        out.skipped++;
        continue;
      }
      const claimId = await claim(job.athleteId, job.kind, today);
      if (claimId === null) continue;
      const res = await job.send(origin);
      if (res === null) {
        await sql`DELETE FROM reminder_sends WHERE id = ${claimId}`;
        continue;
      }
      await sql`UPDATE reminder_sends SET status = ${res.sent ? "sent" : "failed"} WHERE id = ${claimId}`;
      if (res.sent) out.sent++;
      else {
        out.failed++;
        out.failedNames.push(job.name);
      }
      if (gapMs) await new Promise((r) => setTimeout(r, gapMs));
    } catch (e) {
      // No address or link in the log line.
      console.error("[reminders] send failed", job.kind, e instanceof Error ? e.message : e);
      out.failed++;
      out.failedNames.push(job.name);
    }
  }
  await record(out, now);
  return out;
}

/** Null when it has never run, or before setup has created the table. */
export async function lastReminderRun(): Promise<ReminderStatus | null> {
  try {
    const [r] = (await sql`
      SELECT ran_at, sent, failed, skipped, failed_names, note
      FROM reminder_runs ORDER BY ran_at DESC, id DESC LIMIT 1
    `) as Record<string, unknown>[];
    if (!r) return null;
    return {
      ranAt: new Date(r.ran_at as string).toISOString(),
      sent: Number(r.sent),
      failed: Number(r.failed),
      skipped: Number(r.skipped),
      failedNames: (r.failed_names as string[]) ?? [],
      note: String(r.note ?? ""),
    };
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: Run, confirm all pass**
- [ ] **Step 5: Mutation check.** With a `cp` backup, remove `ON CONFLICT ... DO NOTHING`'s uniqueness effect by deleting the `if (claimId === null) continue;` line; the "twice at once" test must fail. Then delete the `NOT EXISTS (... recovery_entries ...)` condition; the conditions test must fail. Restore with `cp` and re-run.
- [ ] **Step 6: Commit** — `git commit -m "The reminder job: who is due, claim, send, record"`

---

### Task 6: The cron route

**Files:**
- Create: `app/api/cron/reminders/route.ts`, `vercel.json`, `lib/cronReminderRoute.test.ts`

**Interfaces:**
- Consumes: `runReminders`, `appOrigin`.
- Produces: `GET /api/cron/reminders`.

- [ ] **Step 1: Write the failing test**

```ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.USE_PGLITE = "1";
process.env.DATABASE_URL = "";
const DB_DIR = mkdtempSync(join(tmpdir(), "velo-cron-"));
process.env.PGLITE_DIR = DB_DIR;
delete process.env.RESEND_API_KEY;
after(async () => {
  const { closeDb } = await import("@/lib/db");
  await closeDb();
  rmSync(DB_DIR, { recursive: true, force: true });
});

let route: typeof import("../app/api/cron/reminders/route");
before(async () => {
  const db = await import("@/lib/db");
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await db.execScript(SCHEMA_SQL);
  route = await import("../app/api/cron/reminders/route");
});

const call = (auth?: string) =>
  route.GET(new Request("https://velo.test/api/cron/reminders", auth ? { headers: { authorization: auth } } : {}));
const runs = async () => {
  const { sql } = await import("@/lib/db");
  const [r] = (await sql`SELECT count(*)::int AS n FROM reminder_runs`) as { n: number }[];
  return r.n;
};

test("without a secret configured, nothing gets in", async () => {
  delete process.env.CRON_SECRET;
  assert.equal((await call()).status, 401);
  assert.equal((await call("Bearer ")).status, 401);
  assert.equal((await call("Bearer undefined")).status, 401);
  assert.equal(await runs(), 0);
});

test("a wrong secret gets nothing, the right one runs the job", async () => {
  process.env.CRON_SECRET = "a-long-test-secret-value";
  assert.equal((await call("Bearer nope")).status, 401);
  assert.equal(await runs(), 0);
  const res = await call("Bearer a-long-test-secret-value");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { sent: 0, failed: 0, skipped: 0 });
  assert.equal(await runs(), 1);
});

test("vercel.json schedules this route once a day", () => {
  const { crons } = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
  assert.deepEqual(crons, [{ path: "/api/cron/reminders", schedule: "0 18 * * *" }]);
  assert.ok(existsSync(join(process.cwd(), "app", "api", "cron", "reminders", "route.ts")));
});
```

- [ ] **Step 2: Run, confirm it fails**
- [ ] **Step 3: Implement**

`app/api/cron/reminders/route.ts`:

```ts
import { runReminders } from "@/lib/reminders";
import { appOrigin } from "@/lib/origin";
import { json, unauthorized } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Called once a day by Vercel Cron, which sends CRON_SECRET as a bearer token.
 * With no secret set, nothing gets in. Only counts go back, never names.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`)
    return unauthorized();
  const { sent, failed, skipped } = await runReminders({ origin: appOrigin(request) });
  return json({ sent, failed, skipped });
}
```

`vercel.json`:

```json
{
  "crons": [{ "path": "/api/cron/reminders", "schedule": "0 18 * * *" }]
}
```

- [ ] **Step 4: Run this file and `lib/athleteWire.test.ts`, confirm they pass**
- [ ] **Step 5: Commit** — `git commit -m "Run the reminders once a day from Vercel Cron"`

---

### Task 7: The check-in link and the return after sign-in

**Files:**
- Create: `lib/checkin.ts`, `lib/checkin.test.ts`, `app/checkin/page.tsx`
- Modify: `app/login/page.tsx`, `components/LoginForm.tsx`

**Interfaces:**
- Produces: `safeNext(v: unknown): string`, `checkinDestination(scope: Scope | null, athleteId?: string): string`; `LoginForm` prop `next?: string` (default `"/"`). `/checkin?a={id}` sends a signed-in athlete to `/athletes/{id}?checkin=1`.

- [ ] **Step 1: Write the failing test** (`lib/checkin.test.ts`)

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { safeNext, checkinDestination } from "@/lib/checkin";
import type { Scope } from "@/lib/types";

test("only the check-in address survives a sign-in; everything else goes home", () => {
  assert.equal(safeNext("/checkin"), "/checkin");
  assert.equal(safeNext("/checkin?a=1f2e-99"), "/checkin?a=1f2e-99");
  for (const bad of [
    undefined, "", "/", "/athletes/x", "https://evil.test", "//evil.test", "/checkin/../x",
    "/checkin?a=1&next=//evil.test", "/checkin?a=//evil.test", ["/checkin"],
  ])
    assert.equal(safeNext(bad), "/", String(bad));
});

const athlete: Scope = { role: "athlete", email: "p@x.test", athleteIds: ["kid-1", "kid-2"] };

test("signed out goes to sign in and comes back", () => {
  assert.equal(checkinDestination(null, "kid-2"), "/login?next=%2Fcheckin%3Fa%3Dkid-2");
  assert.equal(checkinDestination(null), "/login?next=%2Fcheckin");
});

test("an athlete lands on the check-in the email was about", () => {
  assert.equal(checkinDestination(athlete, "kid-2"), "/athletes/kid-2?checkin=1");
  assert.equal(checkinDestination(athlete), "/athletes/kid-1?checkin=1");
  assert.equal(checkinDestination(athlete, "someone-else"), "/athletes/kid-1?checkin=1", "never another family's athlete");
});

test("a coach or an unknown account goes home", () => {
  assert.equal(checkinDestination({ role: "coach", email: "c@x.test", athleteIds: [] }, "kid-1"), "/");
  assert.equal(checkinDestination({ role: "none", email: "n@x.test", athleteIds: [] }), "/");
});
```

- [ ] **Step 2: Run it, confirm it fails**
- [ ] **Step 3: Implement**

`lib/checkin.ts`:

```ts
import type { Scope } from "@/lib/types";

/*
 * Where to go after signing in. Only the check-in link is honoured, matched
 * whole, so the login page can never be used to send someone to another site.
 */
export function safeNext(v: unknown): string {
  return typeof v === "string" && /^\/checkin(\?a=[A-Za-z0-9-]+)?$/.test(v) ? v : "/";
}

/** Where the link in the daily reminder leads, for whoever opened it. */
export function checkinDestination(scope: Scope | null, athleteId?: string): string {
  if (!scope)
    return `/login?next=${encodeURIComponent(athleteId ? `/checkin?a=${athleteId}` : "/checkin")}`;
  if (scope.role !== "athlete" || !scope.athleteIds.length) return "/";
  // Siblings can share a parent's address: the link says which one.
  const id = athleteId && scope.athleteIds.includes(athleteId) ? athleteId : scope.athleteIds[0];
  return `/athletes/${id}?checkin=1`;
}
```

`app/checkin/page.tsx`:

```tsx
import { redirect } from "next/navigation";
import { getScope } from "@/lib/scope";
import { checkinDestination } from "@/lib/checkin";

export const dynamic = "force-dynamic";

export default async function CheckinPage({
  searchParams,
}: {
  searchParams: Promise<{ a?: string }>;
}) {
  const { a } = await searchParams;
  redirect(checkinDestination(await getScope(), a));
}
```

`app/login/page.tsx`:

```tsx
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import LoginForm from "@/components/LoginForm";
import { safeNext } from "@/lib/checkin";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const next = safeNext((await searchParams).next);
  const session = await auth();
  if (session?.user) redirect(next);
  return (
    <div className="login-wrap">
      <LoginForm next={next} />
    </div>
  );
}
```

`components/LoginForm.tsx`: the signature becomes `export default function LoginForm({ next = "/" }: { next?: string })`, and `router.push("/")` becomes `router.push(next)`.

- [ ] **Step 4: Run the test and `lib/clientSafe.test.ts`, confirm they pass**
- [ ] **Step 5: Commit** — `git commit -m "Check-in link that survives signing in"`

---

### Task 8: The link opens the check-in form

**Files:**
- Modify: `app/athletes/[id]/page.tsx`, `components/AthleteProfile.tsx`
- Create: `components/AthleteProfile.checkin.test.tsx`

**Interfaces:**
- Produces: `AthleteProfile` prop `openCheckin?: boolean`.

- [ ] **Step 1: Write the failing test**

```tsx
import "./testDom";
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, act } from "@testing-library/react";
import type { Athlete } from "@/lib/types";
import { withSwr } from "./testSwr";
import AthleteProfile from "./AthleteProfile";

(globalThis as Record<string, unknown>).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
window.matchMedia ??= (() => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof window.matchMedia;

const ATHLETE = {
  id: "a1", name: "Jake Bell", hand: "R", inviteEmail: null,
  hasPassword: true, hasInvite: false, birthDate: null, dailyReminder: true,
} as unknown as Athlete;
const ENTRY = {
  id: "r1", athleteId: "a1", date: "2026-10-16", sleepDuration: null, sleepQuality: null,
  soreness: 4, energy: null, stress: null, mood: null, diet: null, restingHr: null,
  hrv: null, armReadiness: null, bodyWeight: null, notes: "",
};

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-16T12:00:00Z") });
});
afterEach(() => {
  cleanup();
  mock.timers.reset();
});

async function show(openCheckin: boolean, recovery: unknown[]) {
  render(
    withSwr(
      {
        "/api/me": { role: "athlete", athleteId: "a1" },
        "/api/athletes/a1": ATHLETE,
        "/api/athletes/a1/sessions": [],
        "/api/athletes/a1/recovery": recovery,
        "/api/athletes/a1/status": null,
      },
      <AthleteProfile athleteId="a1" openCheckin={openCheckin} />,
    ),
  );
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
}
const form = () => screen.queryByRole("dialog");

test("arriving from the email opens today's check-in", async () => {
  await show(true, []);
  assert.ok(form() !== null);
  assert.ok(form()!.textContent!.includes("Recovery check-in"));
});

test("already logged today: the Recovery tab, no form", async () => {
  await show(true, [ENTRY]);
  assert.ok(form() === null);
  assert.ok(screen.queryByRole("heading", { name: "Recovery" }) !== null);
});

test("a normal visit opens nothing", async () => {
  await show(false, []);
  assert.ok(form() === null);
  assert.ok(screen.queryByRole("heading", { name: "Recovery" }) === null);
});
```

- [ ] **Step 2: Run, confirm the first two fail**
- [ ] **Step 3: Implement**

`components/AthleteProfile.tsx`: the signature becomes

```tsx
export default function AthleteProfile({
  athleteId,
  openCheckin = false,
}: {
  athleteId: string;
  /** Came from the reminder email: show Recovery and open today's form. */
  openCheckin?: boolean;
}) {
```

The section state becomes `useState<SectionId>(openCheckin ? "recovery" : "progress")`. After the `recoveryModal` state (above every early return):

```tsx
  // Once, and only after the check-ins have loaded, so a day already logged
  // is not opened as a blank new one.
  const openedCheckin = useRef(false);
  useEffect(() => {
    if (!openCheckin || openedCheckin.current || !recoveryData) return;
    openedCheckin.current = true;
    if (!recoveryData.some((e) => e.date === todayISO()))
      // eslint-disable-next-line react-hooks/set-state-in-effect -- opens once, on arrival
      setRecoveryModal("new");
  }, [openCheckin, recoveryData]);
```

`app/athletes/[id]/page.tsx`: add `searchParams: Promise<{ checkin?: string }>` to the props, read `const { checkin } = await searchParams;` and render `<AthleteProfile athleteId={id} openCheckin={checkin === "1"} />`.

- [ ] **Step 4: Run it and `components/AthleteProfile.confirm.test.tsx`, confirm they pass**
- [ ] **Step 5: Commit** — `git commit -m "The reminder link opens today's check-in"`

---

### Task 9: The switch on the Athletes page

**Files:**
- Modify: `components/AthletesTable.tsx`, `app/globals.css`
- Create: `components/AthletesTable.reminder.test.tsx`

**Interfaces:**
- Consumes: `Athlete.dailyReminder`, PATCH `{ dailyReminder }`.

- [ ] **Step 1: Write the failing test**

```tsx
import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { withSwr } from "./testSwr";
import AthletesTable from "./AthletesTable";

const row = (over: Record<string, unknown>) => ({
  hand: "R", level: null, birthDate: null, phone: null, guardianPhone: null,
  mound: 0, pulldown: 0, lastDate: null, missing: 0, hasInvite: false, dailyReminder: false, ...over,
});
const ROWS = [
  row({ id: "a", name: "Sam One", inviteEmail: "a@x.test", hasPassword: true }),
  row({ id: "b", name: "Pat Two", inviteEmail: "b@x.test", hasPassword: false }),
  row({ id: "c", name: "Lee Three", inviteEmail: null, hasPassword: false }),
];

beforeEach(() => cleanup());

function show() {
  const calls: { url: string; body: unknown }[] = [];
  let rows = ROWS;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      calls.push({ url: String(input), body });
      rows = rows.map((r) => (String(input).endsWith(`/${r.id}`) ? { ...r, ...body } : r));
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(rows), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  render(
    withSwr(
      { "/api/athletes/overview": ROWS, "/api/sms": { configured: false }, "/api/email": { configured: true } },
      <AthletesTable />,
    ),
  );
  return calls;
}
const box = (name: string) =>
  screen.getByRole("checkbox", { name: `${name} daily reminder` }) as HTMLInputElement;

test("ticking the box saves the switch and stays ticked", async () => {
  const calls = show();
  assert.equal(box("Sam One").checked, false);
  await act(async () => {
    fireEvent.click(box("Sam One"));
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.deepEqual(calls, [{ url: "/api/athletes/a", body: { dailyReminder: true } }]);
  assert.equal(box("Sam One").checked, true);
});

test("it says when nothing can send yet", () => {
  show();
  const cell = (name: string) => box(name).closest("td")!.textContent!;
  assert.equal(cell("Sam One"), "");
  assert.ok(cell("Pat Two").includes("after sign-up"));
  assert.ok(cell("Lee Three").includes("no email"));
});
```

- [ ] **Step 2: Run, confirm it fails**
- [ ] **Step 3: Implement** in `components/AthletesTable.tsx`

After `patch`:

```tsx
  // Shown at once, then re-read: a failed save puts the box back.
  const setReminder = async (a: AthleteOverview, on: boolean) => {
    mutate(
      rows.map((r) => (r.id === a.id ? { ...r, dailyReminder: on } : r)),
      { revalidate: false },
    );
    await patch(a.id, { dailyReminder: on });
    await mutate();
  };
```

Add `<th>Daily reminder</th>` after `<th>Access</th>`, change the loading row's `colSpan={9}` to `10`, and after the Access cell:

```tsx
                  <td className="cell-reminder">
                    <input
                      type="checkbox"
                      checked={a.dailyReminder}
                      onChange={(e) => setReminder(a, e.target.checked)}
                      aria-label={`${a.name} daily reminder`}
                    />
                    {!a.inviteEmail ? (
                      <span className="reminder-note">no email</span>
                    ) : !a.hasPassword ? (
                      <span className="reminder-note">after sign-up</span>
                    ) : null}
                  </td>
```

`app/globals.css`, near the `.roster-table` rules:

```css
.reminder-note {
  margin-left: 6px;
  font-size: 11.5px;
  color: var(--ink-dim);
}
```

- [ ] **Step 4: Run, confirm it passes**
- [ ] **Step 5: Commit** — `git commit -m "Daily reminder switch on the Athletes page"`

---

### Task 10: The homepage line

**Files:**
- Create: `components/ReminderStatusLine.tsx`, `components/ReminderStatusLine.test.tsx`
- Modify: `lib/dashboard.ts`, `components/Dashboard.tsx`, `components/Dashboard.test.tsx` (`EMPTY`), `app/globals.css`

**Interfaces:**
- Consumes: `ReminderStatus`, `lastReminderRun`, `denverDate`, `daysBetween`.
- Produces: `DashboardData.reminders: ReminderStatus | null`; `<ReminderStatusLine status now? />`.

- [ ] **Step 1: Write the failing test**

```tsx
import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, cleanup } from "@testing-library/react";
import ReminderStatusLine from "./ReminderStatusLine";

const NOW = new Date("2026-12-14T22:00:00Z"); // 3 PM Denver
const status = (over = {}) => ({
  ranAt: "2026-12-14T19:14:00Z", sent: 12, failed: 0, skipped: 0, failedNames: [], note: "", ...over,
});
beforeEach(() => cleanup());
const text = (s: ReturnType<typeof status> | null) => {
  cleanup();
  render(<ReminderStatusLine status={s} now={NOW} />);
  return document.body.textContent!.replace(/\s/g, " ");
};

test("today's run, in Denver time", () => {
  assert.equal(text(status()), "Reminders last ran today at 12:14 PM · 12 sent · 0 failed");
});

test("names who failed and says when the limit left people out", () => {
  const t = text(status({ failed: 2, failedNames: ["Sam One", "Pat Two"], skipped: 3 }));
  assert.ok(t.includes("2 failed (Sam One, Pat Two)"), t);
  assert.ok(t.includes("3 left out by the daily limit"), t);
});

test("a note replaces the counts", () => {
  assert.ok(text(status({ note: "Email isn't set up, so nothing was sent." })).includes("isn't set up"));
});

test("never run, and gone quiet", () => {
  assert.equal(text(null), "Reminders haven’t run yet.");
  const t = text(status({ ranAt: "2026-12-12T19:14:00Z" }));
  assert.ok(t.startsWith("Reminders haven’t run since Dec 12 at 12:14 PM."), t);
  assert.ok(document.querySelector("[role=alert]") !== null);
});
```

- [ ] **Step 2: Run, confirm it fails**
- [ ] **Step 3: Implement**

`components/ReminderStatusLine.tsx`:

```tsx
import type { ReminderStatus } from "@/lib/reminders";
import { denverDate } from "@/lib/reminderRules";
import { daysBetween } from "@/lib/velo";

const zone = { timeZone: "America/Denver" } as const;
const TIME = new Intl.DateTimeFormat("en-US", { ...zone, hour: "numeric", minute: "2-digit" });
const DATE = new Intl.DateTimeFormat("en-US", { ...zone, month: "short", day: "numeric" });
/** The job is daily, so this long without one means it has stopped. */
const QUIET_MS = 36 * 3_600_000;

/** What the reminder job last did, so it cannot fail without anyone noticing. */
export default function ReminderStatusLine({
  status,
  now = new Date(),
}: {
  status: ReminderStatus | null;
  now?: Date;
}) {
  if (!status) return <p className="reminder-status">Reminders haven’t run yet.</p>;
  const ran = new Date(status.ranAt);
  const days = daysBetween(denverDate(ran), denverDate(now));
  const day = days === 0 ? "today" : days === 1 ? "yesterday" : DATE.format(ran);
  const when = `${day} at ${TIME.format(ran)}`;

  if (now.getTime() - ran.getTime() > QUIET_MS)
    return (
      <p className="reminder-status warn" role="alert">
        {`Reminders haven’t run since ${when}. Check the cron job in Vercel.`}
      </p>
    );

  const parts = [`Reminders last ran ${when}`];
  if (status.note) parts.push(status.note);
  else {
    const who = status.failedNames.length ? ` (${status.failedNames.join(", ")})` : "";
    parts.push(`${status.sent} sent`, `${status.failed} failed${who}`);
    if (status.skipped) parts.push(`${status.skipped} left out by the daily limit`);
  }
  return (
    <p className={`reminder-status${status.failed || status.note ? " warn" : ""}`}>
      {parts.join(" · ")}
    </p>
  );
}
```

`lib/dashboard.ts`: import `{ lastReminderRun, type ReminderStatus } from "@/lib/reminders"`; add `reminders: ReminderStatus | null;` to `DashboardData`; in the returned object add `reminders: await lastReminderRun(),`.

`components/Dashboard.tsx`: import `ReminderStatusLine` and put `<ReminderStatusLine status={data.reminders} />` first inside the `{data && (<>` block.

`components/Dashboard.test.tsx`: add `reminders: null,` to `EMPTY`.

`app/globals.css`:

```css
.reminder-status {
  margin: 0 2px 12px;
  font-size: 13px;
  color: var(--ink-dim);
}
.reminder-status.warn {
  color: var(--bad);
}
```

- [ ] **Step 4: Run the new test, `components/Dashboard.test.tsx` and `lib/clientSafe.test.ts`, confirm they pass**
- [ ] **Step 5: Commit** — `git commit -m "Show on the homepage what the reminders last did"`

---

### Task 12: The coach's afternoon list

Runs after Task 10 and before Task 11.

**Files:**
- Modify: `lib/schema.ts` (inside the v31 block), `db/schema.sql` (generated), `lib/schema.test.ts` (table list), `lib/email.ts`, `lib/email.test.ts`, `vercel.json`, `lib/cronReminderRoute.test.ts`
- Create: `lib/coachDigest.ts`, `lib/coachDigest.test.ts`, `app/api/cron/coach-digest/route.ts`

**Interfaces:**
- Consumes: `denverDate` (`lib/reminderRules`), `emailConfigured`, `isEmailAddress`, the private `deliver` in `lib/email.ts`, `appOrigin`, `json`/`unauthorized` (`lib/http`).
- Produces: `coachDigestContent(d: CoachDigest)`, `sendCoachDigest(to: string, d: CoachDigest): Promise<EmailResult>`, `runCoachDigest(opts: { origin: string; now?: Date }): Promise<DigestSummary>`, `GET /api/cron/coach-digest`.

- [ ] **Step 1: Write the failing tests**

Append to `lib/email.test.ts` (add `coachDigestContent` to the import):

```ts
const DIGEST = { date: "2026-12-14", missing: ["Sam One", "Pat Two"], notSetUp: ["Lee <b>"], signedUp: 4, url: "https://velo.test/athletes" };

test("the coach's list names who is missing, and keeps names out of the subject", () => {
  const c = coachDigestContent(DIGEST);
  assert.equal(c.subject, "Recovery check-ins: 2 still to log");
  assert.ok(c.text.includes("Mon, Dec 14"));
  assert.ok(c.text.includes("Not logged yet today:\n- Sam One\n- Pat Two"));
  assert.ok(c.text.includes("Haven't set up their account:\n- Lee <b>"));
  assert.ok(c.text.includes("https://velo.test/athletes"));
  assert.ok(c.html.includes("Lee &lt;b&gt;") && !c.html.includes("Lee <b>"));
});

test("the coach's list on a good day, and when nobody has signed up", () => {
  const all = coachDigestContent({ ...DIGEST, missing: [], notSetUp: [] });
  assert.equal(all.subject, "Recovery check-ins: everyone has logged");
  assert.ok(all.text.includes("Everyone has logged today."));
  const some = coachDigestContent({ ...DIGEST, missing: [] });
  assert.equal(some.subject, "Recovery check-ins: everyone signed up has logged");
  assert.ok(some.text.includes("Everyone signed up has logged today."));
  const none = coachDigestContent({ ...DIGEST, missing: [], signedUp: 0 });
  assert.equal(none.subject, "Recovery check-ins: 1 still to set up");
  assert.ok(!none.text.includes("has logged"));
});
```

`lib/coachDigest.test.ts`:

```ts
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.USE_PGLITE = "1";
process.env.DATABASE_URL = "";
const DB_DIR = mkdtempSync(join(tmpdir(), "velo-digest-"));
process.env.PGLITE_DIR = DB_DIR;
after(async () => {
  const { closeDb } = await import("@/lib/db");
  await closeDb();
  rmSync(DB_DIR, { recursive: true, force: true });
});

const NOW = new Date("2026-12-14T21:10:00Z"); // 2:10 PM in Denver
type Sent = { to: string[]; subject: string; text: string };
let sent: Sent[] = [];
let resendOk = true;

let d: typeof import("@/lib/coachDigest");
let route: typeof import("../app/api/cron/coach-digest/route");
let sql: typeof import("@/lib/db").sql;

before(async () => {
  const db = await import("@/lib/db");
  sql = db.sql;
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await db.execScript(SCHEMA_SQL);
  d = await import("@/lib/coachDigest");
  route = await import("../app/api/cron/coach-digest/route");
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (!resendOk) return new Response(JSON.stringify({ message: "no" }), { status: 422 });
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
  }) as typeof fetch;
});

beforeEach(async () => {
  await sql`DELETE FROM athletes`;
  await sql`DELETE FROM coach_digests`;
  sent = [];
  resendOk = true;
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_FROM = "Velo Ladder <invites@example.test>";
  process.env.COACH_EMAILS = "coach@d.test, second@d.test";
});

let n = 0;
async function athlete(name: string, o: { claimed?: boolean; on?: boolean; archived?: boolean; logged?: string } = {}) {
  n += 1;
  const id = `d${n}`;
  await sql`
    INSERT INTO athletes (id, name, invite_email, password_hash, daily_reminder, archived)
    VALUES (${id}, ${name}, ${`${id}@d.test`}, ${o.claimed === false ? null : "hash"},
            ${o.on ?? true}, ${o.archived ?? false})
  `;
  if (o.logged)
    await sql`INSERT INTO recovery_entries (id, athlete_id, date) VALUES (${`r${n}`}, ${id}, ${o.logged})`;
}
const run = (now = NOW) => d.runCoachDigest({ origin: "https://velo.test", now });

test("every coach gets the same list of switched-on athletes who have not logged", async () => {
  await athlete("Zed Missing");
  await athlete("Amy Missing", { logged: "2026-12-13" });
  await athlete("Done Today", { logged: "2026-12-14" });
  await athlete("Off Switch", { on: false });
  await athlete("Gone Away", { archived: true });
  await athlete("New Kid", { claimed: false });
  const out = await run();
  assert.deepEqual([out.sent, out.missing, out.notSetUp], [2, 2, 1]);
  assert.deepEqual(sent.map((s) => s.to[0]).sort(), ["coach@d.test", "second@d.test"]);
  assert.ok(sent[0].text.includes("- Amy Missing\n- Zed Missing"), "alphabetical");
  assert.ok(sent[0].text.includes("Haven't set up their account:\n- New Kid"));
  for (const name of ["Done Today", "Off Switch", "Gone Away"])
    assert.ok(!sent[0].text.includes(name), name);
  assert.ok(sent[0].text.includes("https://velo.test/athletes"));
});

test("once a day, even when the job is delivered twice", async () => {
  await athlete("Sam One");
  await Promise.all([run(), run()]);
  await run();
  assert.equal(sent.length, 2, "one per coach");
  await run(new Date(NOW.getTime() + 86_400_000));
  assert.equal(sent.length, 4);
});

test("if nothing got through, a second run can try again", async () => {
  await athlete("Sam One");
  resendOk = false;
  assert.equal((await run()).failed, 2);
  resendOk = true;
  assert.equal((await run()).sent, 2);
});

test("says so when everyone has logged, and stays quiet with nobody switched on", async () => {
  await athlete("Off Switch", { on: false });
  assert.match((await run()).note, /switched on/);
  assert.equal(sent.length, 0);
  await athlete("Done Today", { logged: "2026-12-14" });
  await run();
  assert.equal(sent[0].subject, "Recovery check-ins: everyone has logged");
});

test("without email or a coach address nothing is claimed", async () => {
  await athlete("Sam One");
  delete process.env.RESEND_API_KEY;
  assert.match((await run()).note, /isn't set up/);
  process.env.RESEND_API_KEY = "re_test";
  process.env.COACH_EMAILS = "";
  assert.match((await run()).note, /coach email/);
  process.env.COACH_EMAILS = "coach@d.test";
  assert.equal((await run()).sent, 1);
});

test("the route needs the secret, and answers with counts only", async () => {
  await athlete("Sam One");
  const call = (auth?: string) =>
    route.GET(new Request("https://velo.test/api/cron/coach-digest", auth ? { headers: { authorization: auth } } : {}));
  delete process.env.CRON_SECRET;
  assert.equal((await call("Bearer undefined")).status, 401);
  process.env.CRON_SECRET = "a-long-test-secret-value";
  assert.equal((await call("Bearer nope")).status, 401);
  assert.equal(sent.length, 0);
  const res = await call("Bearer a-long-test-secret-value");
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(await res.json()).sort(), ["failed", "missing", "notSetUp", "sent"]);
});
```

In `lib/cronReminderRoute.test.ts`, the `vercel.json` test becomes:

```ts
test("vercel.json schedules both jobs once a day", () => {
  const { crons } = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
  assert.deepEqual(crons, [
    { path: "/api/cron/reminders", schedule: "0 18 * * *" },
    { path: "/api/cron/coach-digest", schedule: "0 21 * * *" },
  ]);
  for (const dir of ["reminders", "coach-digest"])
    assert.ok(existsSync(join(process.cwd(), "app", "api", "cron", dir, "route.ts")), dir);
});
```

- [ ] **Step 2: Run them, confirm they fail**

- [ ] **Step 3: Implement**

`lib/schema.ts`, at the end of the v31 block (still above `-- v30:`), then `npx tsx scripts/schema-sql.ts`; add `coach_digests` to the hand-typed table list in `lib/schema.test.ts`:

```sql
-- One row per day the coach's afternoon list went out.
CREATE TABLE IF NOT EXISTS coach_digests (
  sent_on    date PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

`lib/email.ts`:

```ts
export type CoachDigest = {
  date: string;
  missing: string[];
  notSetUp: string[];
  /** Switched-on athletes who have an account, logged or not. */
  signedUp: number;
  url: string;
};

/** The afternoon list. Names go in the body only, so a lock screen shows counts. */
export function coachDigestContent(d: CoachDigest) {
  const subject = d.missing.length
    ? `Recovery check-ins: ${d.missing.length} still to log`
    : !d.signedUp
      ? `Recovery check-ins: ${d.notSetUp.length} still to set up`
      : d.notSetUp.length
        ? "Recovery check-ins: everyone signed up has logged"
        : "Recovery check-ins: everyone has logged";
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC", weekday: "short", month: "short", day: "numeric",
  }).format(new Date(`${d.date}T12:00:00Z`));
  const lists: [string, string[]][] = [
    ["Not logged yet today", d.missing],
    ["Haven't set up their account", d.notSetUp],
  ];
  const good =
    d.missing.length || !d.signedUp
      ? ""
      : d.notSetUp.length
        ? "Everyone signed up has logged today."
        : "Everyone has logged today.";
  const shown = lists.filter(([, names]) => names.length);
  const text = [
    day,
    good,
    ...shown.map(([title, names]) => `${title}:\n${names.map((x) => `- ${x}`).join("\n")}`),
    d.url,
  ]
    .filter(Boolean)
    .join("\n\n");
  const html =
    `<p>${esc(day)}</p>` +
    (good ? `<p>${esc(good)}</p>` : "") +
    shown
      .map(([title, names]) => `<p>${esc(title)}:</p><ul>${names.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`)
      .join("") +
    `<p><a href="${esc(d.url)}">${esc(d.url)}</a></p>`;
  return { subject, text, html };
}

export function sendCoachDigest(to: string, d: CoachDigest): Promise<EmailResult> {
  return deliver(to, coachDigestContent(d));
}
```

`lib/coachDigest.ts`:

```ts
import { sql } from "@/lib/db";
import { emailConfigured, isEmailAddress, sendCoachDigest } from "@/lib/email";
import { denverDate } from "@/lib/reminderRules";

/*
 * The coach's afternoon list: who is switched on and has not logged, so they
 * can be told in person. No HTTP lives here.
 */

export type DigestSummary = {
  sent: number;
  failed: number;
  missing: number;
  notSetUp: number;
  note: string;
};

export async function runCoachDigest({
  origin,
  now = new Date(),
}: {
  origin: string;
  now?: Date;
}): Promise<DigestSummary> {
  const today = denverDate(now);
  const out: DigestSummary = { sent: 0, failed: 0, missing: 0, notSetUp: 0, note: "" };
  const rows = (await sql`
    SELECT a.name, a.password_hash IS NOT NULL AS claimed,
      EXISTS (SELECT 1 FROM recovery_entries r
              WHERE r.athlete_id = a.id AND r.date = ${today}::date) AS logged
    FROM athletes a
    WHERE a.archived = false AND a.daily_reminder
    ORDER BY lower(a.name)
  `) as { name: string; claimed: boolean; logged: boolean }[];
  if (!rows.length) return { ...out, note: "Nobody has the daily reminder switched on." };

  const missing = rows.filter((r) => r.claimed && !r.logged).map((r) => r.name);
  const notSetUp = rows.filter((r) => !r.claimed).map((r) => r.name);
  out.missing = missing.length;
  out.notSetUp = notSetUp.length;

  if (!emailConfigured()) return { ...out, note: "Email isn't set up, so nothing was sent." };
  const coaches = (process.env.COACH_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(isEmailAddress);
  if (!coaches.length) return { ...out, note: "No coach email is set." };

  // Claimed first: the scheduler can deliver the same run twice.
  const claimed = await sql`
    INSERT INTO coach_digests (sent_on) VALUES (${today}::date)
    ON CONFLICT (sent_on) DO NOTHING RETURNING sent_on
  `;
  if (!claimed.length) return { ...out, note: "Already sent today." };

  for (const to of coaches) {
    const res = await sendCoachDigest(to, {
      date: today,
      missing,
      notSetUp,
      signedUp: rows.length - notSetUp.length,
      url: `${origin}/athletes`,
    });
    if (res.sent) out.sent++;
    else out.failed++;
  }
  if (!out.sent) await sql`DELETE FROM coach_digests WHERE sent_on = ${today}::date`;
  return out;
}
```

`app/api/cron/coach-digest/route.ts`:

```ts
import { runCoachDigest } from "@/lib/coachDigest";
import { appOrigin } from "@/lib/origin";
import { json, unauthorized } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Vercel Cron, once a day. Same secret as the reminders; only counts go back. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`)
    return unauthorized();
  const { sent, failed, missing, notSetUp } = await runCoachDigest({ origin: appOrigin(request) });
  return json({ sent, failed, missing, notSetUp });
}
```

`vercel.json`:

```json
{
  "crons": [
    { "path": "/api/cron/reminders", "schedule": "0 18 * * *" },
    { "path": "/api/cron/coach-digest", "schedule": "0 21 * * *" }
  ]
}
```

- [ ] **Step 4: Run** `lib/coachDigest.test.ts`, `lib/email.test.ts`, `lib/cronReminderRoute.test.ts`, `lib/schema.test.ts`, `lib/schemaFile.test.ts`, `lib/athleteWire.test.ts`, and `npx tsc --noEmit`. All pass.
- [ ] **Step 5: Commit** — `git commit -m "The coach's afternoon list of who has not logged"`

---

### Task 11: Notes, gate and a signed-out browser check

**Files:**
- Modify: `HANDOFF.md`, `.env.example`, `docs/superpowers/specs/2026-12-14-reminders-design.md`

- [ ] **Step 1: HANDOFF.** Add an "Email reminders" section before "Local development": the cron and its hour-wide window, `CRON_SECRET` (captured at build, so changing it needs a redeploy), who gets what, the claim table, the cap, the stop link (signed with `AUTH_SECRET`, so changing that secret breaks old stop links), and that setup must run right after deploy. Add `CRON_SECRET` to the production env var table, and `CRON_SECRET=` with a one-line comment to `.env.example` (edit that file only; never open `.env.local`).
- [ ] **Step 2: Spec.** Set status to `implemented`.
- [ ] **Step 3: Full gate.** `rm -rf .next/static .next/server && npm run verify`. Expected: lint 0 errors, `tsc` clean, build succeeds, all tests pass.
- [ ] **Step 4: Browser check, signed out only.** Start the dev server with `preview_start` and confirm: `/checkin?a=x` lands on `/login?next=...`; `/reminders/stop/x.bad` says the link isn't valid; `/api/cron/reminders` returns 401. Signed-in screens are covered by the component tests; say so in the report.
- [ ] **Step 5: Commit** — `git commit -m "Reminders: notes and env"`

## Cole's launch steps (after the build)

1. On the homepage, check the pending-invite list and remove test or old athletes on the Athletes page. Everyone left with an email will be emailed on day 3.
2. In Vercel, add `CRON_SECRET` (at least 16 characters, type Secret) **before** pushing.
3. Push from GitHub Desktop, wait for the deploy, then run setup at once. Expect `schemaVersion: 32`, `coach_digests: true`, `unlocked: []`.
4. Tick **Daily reminder** for a test athlete on your second email address first.
5. In Vercel's Cron Jobs settings, press **Run** if the button is there. Otherwise wait until around noon and read the homepage line.
