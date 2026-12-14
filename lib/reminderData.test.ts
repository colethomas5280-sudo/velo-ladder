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

test("celebrate weight gain starts on, and only a coach can change it", async () => {
  signedInAs = "coach@r.test";
  assert.equal((await data.getAthlete(id))!.celebrateWeightGain, true);
  await patch({ celebrateWeightGain: false });
  assert.equal((await data.getAthlete(id))!.celebrateWeightGain, false);

  signedInAs = "sam@r.test";
  const res = await patch({ celebrateWeightGain: true });
  assert.equal(res.status, 200, "ignored, like any field they cannot edit");
  assert.equal((await data.getAthlete(id))!.celebrateWeightGain, false);
  assert.equal("celebrateWeightGain" in (await res.json()), false, "not sent back to them");

  signedInAs = "coach@r.test";
  await patch({ celebrateWeightGain: true });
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

/*
 * A sign-up link sets the account's password, so the one that went to a wrong
 * address has to die when the address is corrected.
 */

let kids = 0;
async function invited(email: string | null = `kid${++kids}@r.test`) {
  const a = await data.createAthlete({ name: "Pat Pending", inviteEmail: email });
  const token = (await data.createInvite(a.id))!;
  await sql`UPDATE athletes SET invite_sent_at = now() - interval '5 days', invite_reminders = 1 WHERE id = ${a.id}`;
  return { id: a.id, email, token };
}
const invite = async (athleteId: string) =>
  (
    await sql`
      SELECT invite_token, invite_expires::text AS expires, invite_sent_at::text AS sent_at, invite_reminders
      FROM athletes WHERE id = ${athleteId}
    `
  )[0] as { invite_token: string | null; expires: string; sent_at: string; invite_reminders: number };

test("a corrected address kills the old link and keeps the clock", async () => {
  const a = await invited();
  const before = await invite(a.id);
  const res = await route.PATCH(
    new Request("http://r.test/api", { method: "PATCH", body: JSON.stringify({ inviteEmail: "fixed@r.test" }) }),
    { params: Promise.resolve({ id: a.id }) },
  );
  assert.equal(res.status, 200);
  const after = await invite(a.id);
  assert.notEqual(after.invite_token, a.token);
  assert.match(after.invite_token!, /^[0-9a-f]{48}$/);
  assert.equal(await data.getInvite(a.token), null);
  assert.deepEqual({ ...after, invite_token: a.token }, before, "nothing else about the invite moved");
});

test("a cleared address kills the old link", async () => {
  const a = await invited();
  await data.updateAthlete(a.id, { inviteEmail: null });
  assert.equal(await data.getInvite(a.token), null);
});

test("an unchanged address keeps the link, however it is typed", async () => {
  const a = await invited();
  await data.updateAthlete(a.id, { inviteEmail: a.email });
  await data.updateAthlete(a.id, { inviteEmail: `  ${a.email!.toUpperCase()} ` });
  assert.equal((await invite(a.id)).invite_token, a.token);
  // A row stored before addresses were lowercased is still the same address.
  await sql`UPDATE athletes SET invite_email = ' Old.Style@R.test ' WHERE id = ${a.id}`;
  await data.updateAthlete(a.id, { inviteEmail: "old.style@r.test" });
  assert.equal((await invite(a.id)).invite_token, a.token);
});

test("an edit that leaves the email out keeps the link", async () => {
  const a = await invited();
  await data.updateAthlete(a.id, { name: "Pat Renamed" });
  assert.equal((await invite(a.id)).invite_token, a.token);
});

test("the first address added keeps the link, so a texted one survives", async () => {
  const none = await invited(null);
  await data.updateAthlete(none.id, { inviteEmail: "first@r.test" });
  assert.equal((await invite(none.id)).invite_token, none.token);
  const blank = await invited(null);
  await sql`UPDATE athletes SET invite_email = '' WHERE id = ${blank.id}`;
  await data.updateAthlete(blank.id, { inviteEmail: "second@r.test" });
  assert.equal((await invite(blank.id)).invite_token, blank.token);
});

test("a claimed athlete's token is left alone", async () => {
  const a = await invited();
  await sql`UPDATE athletes SET password_hash = 'hash' WHERE id = ${a.id}`;
  await data.updateAthlete(a.id, { inviteEmail: "claimed@r.test" });
  assert.equal((await invite(a.id)).invite_token, a.token);
});

test("an athlete with no invite does not gain one", async () => {
  const a = await data.createAthlete({ name: "Never Asked", inviteEmail: "never@r.test" });
  await data.updateAthlete(a.id, { inviteEmail: "moved@r.test" });
  assert.equal((await invite(a.id)).invite_token, null);
});

test("a new address saved together with a password still kills the old link", async () => {
  const a = await invited();
  await data.updateAthlete(a.id, { inviteEmail: "both@r.test", password: "coach-chose-this-pw" });
  assert.equal(await data.getInvite(a.token), null);
});

/* The athlete's own opt-out, set by the stop link; the coach can only lift it. */

const optedOut = async () => (await data.getAthlete(id))!.reminderOptOut;
const optOut = () => sql`UPDATE athletes SET reminder_optout = true WHERE id = ${id}`;

test("nobody is opted out to begin with, and only a coach's false lifts an opt-out", async () => {
  signedInAs = "coach@r.test";
  assert.equal(await optedOut(), false);
  await optOut();
  assert.equal(await optedOut(), true);
  for (const ignored of ["false", 0, null, ""]) {
    await patch({ reminderOptOut: ignored });
    assert.equal(await optedOut(), true, `ignored: ${JSON.stringify(ignored)}`);
  }
  assert.equal((await patch({ reminderOptOut: false })).status, 200);
  assert.equal(await optedOut(), false);
  await patch({ reminderOptOut: true });
  assert.equal(await optedOut(), false, "only the stop link opts someone out");
});

test("an athlete cannot lift their own opt-out through the app", async () => {
  await optOut();
  signedInAs = "sam@r.test";
  assert.equal((await patch({ reminderOptOut: false })).status, 200);
  assert.equal(await optedOut(), true);
  signedInAs = "coach@r.test";
});

test("unticking and ticking the switch again leaves the opt-out in place", async () => {
  await optOut();
  await patch({ dailyReminder: false });
  await patch({ dailyReminder: true });
  assert.equal(await optedOut(), true);
});
