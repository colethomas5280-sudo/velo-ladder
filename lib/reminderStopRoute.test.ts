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
  const { sql } = await import("@/lib/db");
  await data.updateAthlete(a, { dailyReminder: true });
  await data.updateAthlete(b, { dailyReminder: true });
  await sql`UPDATE athletes SET reminder_optout = false`;
});

/** The whole stored row, to show that one column is all a stop can reach. */
const stored = async (id: string) => {
  const { sql } = await import("@/lib/db");
  return (await sql`SELECT * FROM athletes WHERE id = ${id}`)[0] as Record<string, unknown>;
};
const optedOut = async (id: string) => (await stored(id)).reminder_optout;
const url = (q = "") => `http://s.test/api/reminders/stop${q}`;

test("a token reads back to its athlete and nobody else's", () => {
  assert.equal(tok.readStopToken(tok.stopToken(a)), a);
  const forged = `${b}.${tok.stopToken(a).split(".")[1]}`;
  assert.equal(tok.readStopToken(forged), null, "A's signature on B's id");
  for (const bad of ["", "nope", `${a}.`, `.${"x".repeat(43)}`])
    assert.equal(tok.readStopToken(bad), null, bad);
});

test("the page button opts that athlete out, and changes nothing else anywhere", async () => {
  const before = [await stored(a), await stored(b)];
  const res = await route.POST(new Request(url(), { method: "POST", body: JSON.stringify({ token: tok.stopToken(a) }) }));
  assert.equal(res.status, 200);
  assert.deepEqual(await stored(a), { ...before[0], reminder_optout: true });
  assert.equal((await stored(a)).daily_reminder, true, "the coach's switch stays as it was");
  assert.deepEqual(await stored(b), before[1]);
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
  assert.equal(await optedOut(a), true);
  assert.equal((await stored(a)).daily_reminder, true);
});

test("an altered token changes nothing", async () => {
  const res = await route.POST(new Request(url(), { method: "POST", body: JSON.stringify({ token: `${b}.wrong` }) }));
  assert.equal(res.status, 400);
  assert.equal(await optedOut(b), false);
});

test("opening the link changes nothing and goes to the confirm page", async () => {
  const t = tok.stopToken(a);
  const res = await route.GET(new Request(url(`?token=${t}`)));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), `http://s.test/reminders/stop/${t}`);
  assert.equal(await optedOut(a), false);
  assert.equal((await route.GET(new Request(url()))).status, 400);
});
