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

test("vercel.json schedules both jobs once a day", () => {
  const { crons } = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
  assert.deepEqual(crons, [
    { path: "/api/cron/reminders", schedule: "0 18 * * *" },
    { path: "/api/cron/coach-digest", schedule: "0 21 * * *" },
  ]);
  for (const dir of ["reminders", "coach-digest"])
    assert.ok(existsSync(join(process.cwd(), "app", "api", "cron", dir, "route.ts")), dir);
});
