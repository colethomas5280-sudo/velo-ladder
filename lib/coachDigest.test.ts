import { test, before, after, beforeEach, mock } from "node:test";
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
type Sent = { to: string[]; subject: string; text: string; html: string };
let sent: Sent[] = [];
let resendOk = true;
/** One address Resend refuses while the others get through. */
let failFor = "";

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
    const body = JSON.parse(String(init?.body)) as Sent;
    if (!resendOk || body.to[0] === failFor)
      return new Response(JSON.stringify({ message: `no ${body.to[0]}` }), { status: 422 });
    sent.push(body);
    return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
  }) as typeof fetch;
});

beforeEach(async () => {
  await sql`DELETE FROM athletes`;
  await sql`DELETE FROM coach_digests`;
  sent = [];
  resendOk = true;
  failFor = "";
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

test("an address listed twice, in any case, gets one copy", async () => {
  await athlete("Sam One");
  process.env.COACH_EMAILS = "Coach@D.test, coach@d.test ,SECOND@d.test,second@d.test";
  assert.equal((await run()).sent, 2);
  assert.deepEqual(sent.map((s) => s.to[0]).sort(), ["coach@d.test", "second@d.test"]);
});

/** Everything console.error was given while `what` ran. */
async function logged(what: () => Promise<unknown>): Promise<string[]> {
  const spy = mock.method(console, "error", () => {});
  try {
    await what();
    return spy.mock.calls.map((c) => c.arguments.map(String).join(" "));
  } finally {
    spy.mock.restore();
  }
}

/** One line, with no athlete name and no address in it. */
function oneCleanLine(lines: string[]) {
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0], /\[coach-digest\]/);
  assert.doesNotMatch(lines[0], /@|Sam|One/);
}

test("a digest that could not go out is logged, without names or addresses", async () => {
  await athlete("Sam One");
  delete process.env.RESEND_API_KEY;
  oneCleanLine(await logged(run));
  process.env.RESEND_API_KEY = "re_test";
  process.env.COACH_EMAILS = "";
  oneCleanLine(await logged(run));
  process.env.COACH_EMAILS = "coach@d.test, second@d.test";
  resendOk = false;
  oneCleanLine(await logged(run));
  resendOk = true;
  failFor = "second@d.test";
  oneCleanLine(await logged(run));
});

test("an ordinary day logs nothing", async () => {
  assert.deepEqual(await logged(run), [], "nobody switched on");
  await athlete("Sam One");
  assert.deepEqual(await logged(run), [], "sent");
  assert.deepEqual(await logged(run), [], "already sent");
});

test("when only some coaches got it, the day stays claimed so nobody gets it twice", async () => {
  await athlete("Sam One");
  failFor = "second@d.test";
  const spy = mock.method(console, "error", () => {});
  const first = await run();
  assert.deepEqual([first.sent, first.failed], [1, 1]);
  failFor = "";
  const again = await run();
  spy.mock.restore();
  assert.deepEqual([again.sent, again.failed], [0, 0]);
  assert.match(again.note, /Already sent/);
  assert.deepEqual(sent.map((s) => s.to[0]), ["coach@d.test"]);
});

test("late in the evening it is still today in Denver, not tomorrow as in UTC", async () => {
  await athlete("Done Today", { logged: "2026-12-14" });
  await athlete("Sam One");
  const out = await run(new Date("2026-12-15T03:00:00Z")); // 8 PM, 14 December
  assert.equal(out.missing, 1);
  assert.ok(!sent[0].text.includes("Done Today"));
  const days = (await sql`SELECT sent_on::text AS day FROM coach_digests`) as { day: string }[];
  assert.deepEqual(days.map((x) => x.day), ["2026-12-14"]);
});

test("an empty CRON_SECRET is refused", async () => {
  await athlete("Sam One");
  process.env.CRON_SECRET = "";
  // A stand-in, because a real Headers trims the trailing space that would match.
  const res = await route.GET({
    url: "https://velo.test/api/cron/coach-digest",
    headers: { get: (name: string) => (name === "authorization" ? "Bearer " : null) },
  } as unknown as Request);
  assert.equal(res.status, 401);
  assert.equal(sent.length, 0);
});

test("only those who stopped the emails are marked, set up or not, and the subject stays counts only", async () => {
  await athlete("Amy Stopped");
  await athlete("Ben Plain");
  await athlete("Cal Waiting", { claimed: false });
  await sql`UPDATE athletes SET reminder_optout = true WHERE name IN ('Amy Stopped', 'Cal Waiting')`;
  await run();
  assert.ok(sent[0].text.includes("- Amy Stopped (stopped emails)\n- Ben Plain\n"), sent[0].text);
  assert.ok(sent[0].text.includes("- Cal Waiting (stopped emails)"), sent[0].text);
  assert.ok(sent[0].html.includes("<li>Amy Stopped (stopped emails)</li><li>Ben Plain</li>"), sent[0].html);
  assert.ok(sent[0].html.includes("<li>Cal Waiting (stopped emails)</li>"), sent[0].html);
  assert.equal(sent[0].subject, "Recovery check-ins: 2 still to log");
});
