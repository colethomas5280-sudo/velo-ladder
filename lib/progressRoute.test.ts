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
  assert.equal((await monthly.POST(post({ action: "send", athleteIds: [mine] }))).status, 409);
});

test("send all has to say which summaries were on screen", async () => {
  assert.equal((await monthly.POST(post({ action: "send" }))).status, 400);
  assert.equal((await monthly.POST(post({ action: "send", athleteIds: [] }))).status, 400);
});
