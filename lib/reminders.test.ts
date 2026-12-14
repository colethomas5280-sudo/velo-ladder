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

type Sent = { to: string[]; subject: string; text: string; html: string };
let sent: Sent[] = [];
let failFor = "";
/** Runs once, while the next email is on its way: something changing mid-run. */
let during: null | ((to: string) => Promise<unknown>) = null;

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
    const change = during;
    during = null;
    await change?.(body.to[0]);
    return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
  }) as typeof fetch;
});

beforeEach(async () => {
  await sql`DELETE FROM athletes`;
  await sql`DELETE FROM reminder_runs`;
  sent = [];
  failFor = "";
  during = null;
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
const optOut = (id: string) => sql`UPDATE athletes SET reminder_optout = true WHERE id = ${id}`;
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

test("only people who are due are counted as left out by the cap", async () => {
  await switchedOn({ on: false });
  await switchedOn({ claimed: false });
  await switchedOn({ email: null });
  await switchedOn({ archived: true });
  const logged = await switchedOn();
  await checkIn(logged.id, TODAY);
  await switchedOn();
  assert.equal((await run({ cap: 0 })).skipped, 1);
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

/* What changes while the run is under way. */

type Who = { id: string; email: string };

/** Two due athletes; `change` hits whichever is not being mailed first. */
async function midRun(make: () => Promise<Who>, change: (other: Who) => Promise<unknown>) {
  const pair = [await make(), await make()];
  let first!: Who;
  let other!: Who;
  during = async (to) => {
    first = pair.find((p) => p.email === to)!;
    other = pair.find((p) => p.email !== to)!;
    await change(other);
  };
  const out = await run();
  const claims = await sql`SELECT 1 FROM reminder_sends WHERE athlete_id = ${other.id}`;
  return { out, first, other, claims: claims.length };
}

const moveEmail = (a: Who, to: string | null) =>
  sql`UPDATE athletes SET invite_email = ${to} WHERE id = ${a.id}`;

test("unclaimed: an address corrected mid-run is the one that gets the link", async () => {
  const { first } = await midRun(() => pending(3), (o) => moveEmail(o, "right@r.test"));
  assert.deepEqual(recipients(), [first.email, "right@r.test"].sort());
});

test("unclaimed: an address cleared mid-run gets nothing", async () => {
  for (const gone of [null, ""]) {
    await sql`DELETE FROM athletes`;
    sent = [];
    const { out, first, claims } = await midRun(() => pending(3), (o) => moveEmail(o, gone));
    assert.deepEqual(recipients(), [first.email]);
    assert.deepEqual([out.sent, out.failed, claims], [1, 0, 0]);
  }
});

const DROPS_OUT: [string, (a: Who) => Promise<unknown>][] = [
  ["archived", (a) => sql`UPDATE athletes SET archived = true WHERE id = ${a.id}`],
  ["switched off", (a) => sql`UPDATE athletes SET daily_reminder = false WHERE id = ${a.id}`],
  ["opted out by the stop link", (a) => optOut(a.id)],
  ["no longer claimed", (a) => sql`UPDATE athletes SET password_hash = NULL WHERE id = ${a.id}`],
  ["checked in", (a) => checkIn(a.id, TODAY)],
  ["left with no email", (a) => moveEmail(a, null)],
  ["left with an empty email", (a) => moveEmail(a, "")],
];
for (const [what, change] of DROPS_OUT) {
  test(`daily: an athlete ${what} mid-run is not emailed, and the claim is released`, async () => {
    const { out, first, claims } = await midRun(() => switchedOn(), change);
    assert.deepEqual(recipients(), [first.email]);
    assert.deepEqual([out.sent, out.failed, out.skipped, claims], [1, 0, 0, 0]);
  });
}

test("daily: an address corrected mid-run is the one that gets it", async () => {
  const { first } = await midRun(() => switchedOn(), (o) => moveEmail(o, "right@r.test"));
  assert.deepEqual(recipients(), [first.email, "right@r.test"].sort());
});

test("unclaimed: after a correction the new address gets a new link, not the old one", async () => {
  const a = await pending(3);
  const [before] = (await sql`SELECT invite_token FROM athletes WHERE id = ${a.id}`) as { invite_token: string }[];
  const data = await import("@/lib/data");
  await data.updateAthlete(a.id, { inviteEmail: "right@r.test" });
  await run();
  assert.deepEqual(recipients(), ["right@r.test"]);
  assert.ok(!sent[0].text.includes(before.invite_token));
  assert.equal(await data.getInvite(before.invite_token), null, "the old link is dead");
});

/* A new invite made while the run is under way starts its own count. */

const inviteState = async (id: string) =>
  (
    await sql`
      SELECT invite_token, invite_expires::text AS expires, invite_reminders
      FROM athletes WHERE id = ${id}
    `
  )[0] as { invite_token: string; expires: string; invite_reminders: number };

test("unclaimed: a new invite made mid-run gets no reminder and keeps its count", async () => {
  const data = await import("@/lib/data");
  let token: string | null = null;
  let fresh: Awaited<ReturnType<typeof inviteState>> | undefined;
  const { out, first, other, claims } = await midRun(() => pending(3), async (o) => {
    token = await data.createInvite(o.id);
    fresh = await inviteState(o.id);
  });
  assert.deepEqual(recipients(), [first.email]);
  assert.deepEqual([out.sent, out.failed, out.skipped, claims], [1, 0, 0, 0]);
  assert.equal(fresh!.invite_token, token);
  assert.deepEqual(await inviteState(other.id), fresh, "link, expiry and count untouched");
});

test("unclaimed: a new invite made while its reminder is on the way keeps its count", async () => {
  const data = await import("@/lib/data");
  const a = await pending(3);
  during = () => data.createInvite(a.id);
  assert.equal((await run()).sent, 1);
  assert.equal((await inviteState(a.id)).invite_reminders, 0);
});

test("unclaimed: an invite time with microseconds still sends and is counted", async () => {
  const a = await pending(3);
  await sql`UPDATE athletes SET invite_sent_at = '2026-12-11T18:10:00.123456Z' WHERE id = ${a.id}`;
  const [stored] = (await sql`SELECT invite_sent_at::text AS at FROM athletes WHERE id = ${a.id}`) as { at: string }[];
  assert.match(stored.at, /\.123456/, "the database kept all six places");
  assert.equal((await run()).sent, 1);
  assert.equal((await inviteState(a.id)).invite_reminders, 1);
});

/* The homepage line covers the whole Denver day of the latest run. */

const ran = (
  at: string,
  o: { sent?: number; failed?: number; skipped?: number; names?: string[]; note?: string } = {},
) => sql`
  INSERT INTO reminder_runs (ran_at, sent, failed, skipped, failed_names, note)
  VALUES (${at}, ${o.sent ?? 0}, ${o.failed ?? 0}, ${o.skipped ?? 0},
          ${JSON.stringify(o.names ?? [])}::jsonb, ${o.note ?? ""})
`;

test("a second run the same day does not hide the first one's result", async () => {
  const bad = await pending(3);
  await switchedOn();
  failFor = bad.email;
  await run();
  const later = new Date(NOW.getTime() + 3_600_000);
  const second = await run({ now: later });
  assert.deepEqual([second.sent, second.failed], [0, 0], "nothing was left to do");
  const last = (await r.lastReminderRun())!;
  assert.equal(last.ranAt, later.toISOString());
  assert.deepEqual([last.sent, last.failed, last.failedNames.length], [1, 1, 1]);
});

test("the day adds up sent and failed, names each failure once, and takes the rest from the latest run", async () => {
  await ran("2026-12-14T18:10:00Z", { sent: 2, failed: 2, skipped: 5, names: ["Kid A", "Kid B"], note: "earlier" });
  // 8 PM in Denver: already tomorrow in UTC, still the same day.
  await ran("2026-12-15T03:00:00Z", { sent: 1, failed: 2, skipped: 3, names: ["Kid B", "Kid C"] });
  assert.deepEqual(await r.lastReminderRun(), {
    ranAt: "2026-12-15T03:00:00.000Z",
    sent: 3,
    failed: 4,
    skipped: 3,
    failedNames: ["Kid A", "Kid B", "Kid C"],
    note: "",
  });
});

test("people the cap leaves out are not counted again by a second run", async () => {
  await switchedOn();
  await switchedOn();
  await run({ cap: 1 });
  await run({ cap: 1, now: new Date(NOW.getTime() + 3_600_000) });
  const last = (await r.lastReminderRun())!;
  assert.deepEqual([last.sent, last.skipped], [1, 1]);
});

test("a new Denver day starts fresh", async () => {
  // 11 PM and then 1 AM in Denver, both on 15 December in UTC.
  await ran("2026-12-15T06:00:00Z", { sent: 4, failed: 1, names: ["Kid A"] });
  await ran("2026-12-15T08:00:00Z", { sent: 1 });
  const last = (await r.lastReminderRun())!;
  assert.deepEqual([last.sent, last.failed, last.failedNames], [1, 0, []]);
});

/* The athlete's own stop link. */

test("an athlete who opted out gets no daily email but stays on the coach's list, marked", async () => {
  const a = await switchedOn();
  await optOut(a.id);
  const out = await run({ cap: 0 });
  assert.equal(out.skipped, 0, "not due, so not counted as left out by the cap");
  assert.equal((await run()).sent, 0);
  assert.equal(sent.length, 0);

  process.env.COACH_EMAILS = "coach@r.test";
  const digest = await import("@/lib/coachDigest");
  await sql`DELETE FROM coach_digests`;
  const list = await digest.runCoachDigest({ origin: "https://velo.test", now: NOW });
  delete process.env.COACH_EMAILS;
  assert.deepEqual([list.sent, list.missing], [1, 1]);
  assert.match(sent[0].text, /- Kid \d+ \(stopped emails\)/);
  assert.match(sent[0].html, /<li>Kid \d+ \(stopped emails\)<\/li>/);
});

test("a stop click does not touch the sign-up reminders", async () => {
  const a = await pending(3);
  await optOut(a.id);
  assert.equal((await run()).sent, 1);
});
