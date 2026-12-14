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

test("body weight is left off the page once the switch is off", async () => {
  const a = await athlete();
  for (const date of ["2027-01-04", "2027-01-05", "2027-01-06"])
    await data.upsertRecovery(a.id, { date, bodyWeight: 150, notes: "" }, "coach@r.test");
  assert.equal((await p.athleteProgress(a.id, NOW))!.weight!.start, 150);
  await data.updateAthlete(a.id, { celebrateWeightGain: false });
  const off = (await p.athleteProgress(a.id, NOW))!;
  assert.ok(!("weight" in off), "not sent to the browser at all");
  assert.equal(off.checkins, 3);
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

/* ---------------- found in review ---------------- */

test("two sends at once cannot pass the daily limit", async () => {
  const a = await winner();
  const b = await winner();
  const [idsA, idsB] = [await idsOf(a.id), await idsOf(b.id)];
  const out = await Promise.all([send(a.id, { ids: idsA, cap: 1 }), send(b.id, { ids: idsB, cap: 1 })]);
  const through = out.filter((o) => o.ok).length;
  assert.ok(through <= 1, `${through} got past a limit of 1`);
  assert.equal(sent.length, through);
  assert.equal((await pending()).length, 2 - through, "anything refused is still waiting");
});

test("send all goes only to the summaries the coach was shown", async () => {
  const a = await winner();
  const shown = (await monthly()).items.map((i) => i.athleteId);
  const late = await winner();
  assert.deepEqual(
    await p.sendMonthly({ origin: ORIGIN, now: FEB, gapMs: 0, athleteIds: shown }),
    { configured: true, sent: 1, failed: 0, waiting: 0 },
  );
  assert.deepEqual(sent.map((s) => s.to[0]), [a.email]);
  assert.deepEqual((await monthly()).items.map((i) => i.athleteId), [late.id]);
});

test("the athlete's page works before setup has made the new tables", async () => {
  const a = await winner();
  await sql`ALTER TABLE progress_marks RENAME TO progress_marks_away`;
  try {
    assert.equal((await p.athleteProgress(a.id, NOW))!.velocity.length, 1);
  } finally {
    await sql`ALTER TABLE progress_marks_away RENAME TO progress_marks`;
  }
});
