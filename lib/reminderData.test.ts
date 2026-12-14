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
