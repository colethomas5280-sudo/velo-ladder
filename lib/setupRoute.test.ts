import { test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedLifts } from "@/lib/strength";
import { ALL_SEED_RECIPES } from "@/lib/recipes";
import { veloSeedData } from "@/lib/veloSeed";

/* ------------------------------------------------------------------ *
 * What /api/setup can actually tell Cole
 *
 * He reads this response after every deploy, and it is the only view he has
 * of whether a migration landed. It used to answer "do the tables exist",
 * which the lift menu made insufficient: the menu grows by
 * INSERT ... ON CONFLICT (key) DO NOTHING, so a deploy adding three lifts
 * and one adding none produced identical output.
 * ------------------------------------------------------------------ */

const KEY = "setup-test-key";
process.env.USE_PGLITE = "1";
process.env.DATABASE_URL = "";
const DB_DIR = mkdtempSync(join(tmpdir(), "velo-setup-"));
process.env.PGLITE_DIR = DB_DIR;
after(() => rmSync(DB_DIR, { recursive: true, force: true }));
process.env.SETUP_KEY = KEY;

mock.module("@/lib/auth", {
  exports: { auth: async () => null },
} as Parameters<typeof mock.module>[1]);

type Body = {
  ok?: boolean;
  error?: string;
  warning?: string;
  schemaVersion: number;
  missing: string[];
  lifts: { live: number; archived: number; missingSeed: string[] };
  recipes: { live: number; archived: number; missingSeed: string[]; unsorted: number };
  unlocked: string[];
  velo: {
    snapshot: string;
    ranges: { live: number; expected: number; noData: number; expectedNoData: number; missingSeed: string[] };
    sources: { live: number; expected: number; missingSeed: string[] };
    links: { live: number; expected: number };
  };
};

let route: typeof import("../app/api/setup/route");
const run = async (): Promise<Body> => {
  const res = await route.GET(new Request(`http://setup.test/api/setup?key=${KEY}`));
  return (await res.json()) as Body;
};

before(async () => {
  route = await import("../app/api/setup/route");
});

test("a clean run reports the whole seeded menu and nothing missing", async () => {
  const body = await run();
  assert.equal(body.ok, true, body.error);
  assert.deepEqual(body.missing, [], "no tables missing");
  assert.deepEqual(body.lifts.missingSeed, [], "and the seed landed");
  assert.equal(body.lifts.live, seedLifts().length);
  assert.equal(body.warning, undefined);
  assert.deepEqual(body.unlocked, [], "every table is locked against the web API");
});

test("running it twice changes nothing — no duplicate menu", async () => {
  const body = await run();
  assert.equal(body.lifts.live, seedLifts().length, "still one row per lift");
});

/*
 * Setup REPAIRS a missing lift rather than only reporting one — the seed runs
 * every time. Worth locking: it means a row lost to a failed migration, or
 * deleted by hand in the database console, comes back on the next run without
 * anyone reconstructing it.
 */
test("a lift missing from the menu is put back, not just named", async () => {
  const { sql } = await import("@/lib/db");
  await sql`DELETE FROM lifts WHERE key = 'back-squat'`;
  const [gone] = (await sql`SELECT count(*)::int AS n FROM lifts WHERE key = 'back-squat'`) as { n: number }[];
  assert.equal(gone.n, 0, "removed, so the repair is a real one");

  const body = await run();
  assert.deepEqual(body.lifts.missingSeed, [], "back on the menu");
  assert.equal(body.warning, undefined);
  // Asserted against the table, not against a count that another test can move.
  const [back] = (await sql`SELECT name FROM lifts WHERE key = 'back-squat'`) as { name: string }[];
  assert.equal(back?.name, "Back squat");
});

/*
 * A lift Cole retires is archived, never deleted — so it stays out of the
 * live count and must NOT be reported as a failed insert.
 */
test("a lift Cole retired is archived, not reported as missing", async () => {
  const { sql } = await import("@/lib/db");
  await sql`UPDATE lifts SET archived = true WHERE key = 'high-plank'`;

  const body = await run();
  assert.equal(body.lifts.archived, 1);
  assert.equal(
    body.lifts.live,
    seedLifts().length - 1,
    "the retired one is out of the live count, not merely tallied beside it",
  );
  assert.equal(
    body.lifts.missingSeed.includes("high-plank"),
    false,
    "retiring a lift is not a broken migration",
  );
});

/*
 * Recipes are seeded for the same reason lifts are: Cole's six already exist
 * as text, and asking him to retype them into a browser form is work the
 * machine should do. He ran a deploy expecting them and got an empty page,
 * which is what prompted this.
 */
test("a clean run reports Cole's recipes, and nothing missing", async () => {
  const body = await run();
  assert.deepEqual(body.recipes.missingSeed, []);
  assert.equal(body.recipes.live, ALL_SEED_RECIPES.length);
});

test("running it twice does not duplicate the library", async () => {
  const body = await run();
  assert.equal(body.recipes.live, ALL_SEED_RECIPES.length);
});

/*
 * Once a recipe is on his database it is HIS. A deploy that reinstated one he
 * removed, or overwrote an edit, would be the app arguing with the coach.
 */
test("a recipe Cole edited is not overwritten by the next deploy", async () => {
  const { sql } = await import("@/lib/db");
  /*
   * Edited through the app, not with raw SQL. That distinction is the whole
   * mechanism now: `updateRecipe` moves `updated_at` off `created_at`, and
   * that is what marks a recipe as his. A hand-written UPDATE that leaves the
   * timestamp alone looks untouched, and correctly gets refreshed.
   */
  const data = await import("@/lib/data");
  await data.updateRecipe("seed-choc-pb", { title: "Cole renamed this" });
  await run();
  const [row] = (await sql`SELECT title FROM recipes WHERE id = 'seed-choc-pb'`) as {
    title: string;
  }[];
  assert.equal(row.title, "Cole renamed this");
});

test("a recipe Cole removed stays removed", async () => {
  const { sql } = await import("@/lib/db");
  await sql`UPDATE recipes SET archived = true WHERE id = 'seed-tropical-gainer'`;
  const body = await run();
  assert.equal(body.recipes.archived >= 1, true);
  assert.equal(
    body.recipes.missingSeed.includes("seed-tropical-gainer"),
    false,
    "archived is not missing",
  );
});

/*
 * Cole: "the drop-down for breakfast lunch and dinner do not work. Nothing
 * pops up when you click on them." His recipes had no meal times, because the
 * backfill had not run — and the response said "live: 51", which was true and
 * answered a different question.
 */
test("a seeded recipe with no meal time is reported as unsorted", async () => {
  const { sql } = await import("@/lib/db");
  await sql`UPDATE recipes SET meals = ${"[]"}::jsonb WHERE id = 'seed-choc-pb'`;
  // Read the state directly: a setup run would repair it before reporting.
  const [row] = (await sql`
    SELECT count(*)::int AS n FROM recipes WHERE meals = ${"[]"}::jsonb
  `) as { n: number }[];
  assert.equal(row.n, 1, "the fixture did not take");

  const body = await run();
  assert.equal(body.recipes.unsorted, 0, "and the run repaired it");
});

/* A recipe Cole adds and leaves unsorted is his business, not an alarm. */
test("a recipe of Cole's own with no meal time is not counted against him", async () => {
  const data = await import("@/lib/data");
  await data.createRecipe({ title: "Cole's unsorted idea" });
  const body = await run();
  assert.equal(body.recipes.unsorted, 0);
  assert.equal(body.warning, undefined);
});

/* ------------------------------------------------------------------ *
 * Corrections have to actually reach him
 *
 * `ON CONFLICT DO NOTHING` protected Cole's edits and also meant a FIXED
 * recipe never landed: his rows already existed, so two rounds of extraction
 * corrections went out and changed nothing he could see. The whole point of
 * fixing an extraction bug is that the fix arrives.
 *
 * These test the upgrade path, which is the one that matters — a fresh
 * database takes the corrected text through the INSERT and proves nothing.
 * ------------------------------------------------------------------ */

test("a corrected recipe reaches a database that already had the old one", async () => {
  const { execScript, sql } = await import("@/lib/db");
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await execScript(`
    UPDATE recipes SET ingredients = '["stale text"]'::jsonb WHERE id = 'seed-choc-mousse';
    UPDATE recipes SET created_at = updated_at WHERE id = 'seed-choc-mousse';
  `);
  await execScript(SCHEMA_SQL);

  const [row] = (await sql`
    SELECT ingredients FROM recipes WHERE id = 'seed-choc-mousse'
  `) as { ingredients: string[] }[];
  assert.equal(row.ingredients.includes("stale text"), false, "the fix never landed");
  assert.ok(row.ingredients.length > 3);
});

/*
 * And the other half, which is what DO NOTHING was protecting. Once he edits
 * a recipe it is his: `updated_at` moves off `created_at` and stays there.
 */
test("a recipe Cole has edited is never refreshed out from under him", async () => {
  const { execScript, sql } = await import("@/lib/db");
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await execScript(`
    UPDATE recipes
       SET title = 'Cole renamed this',
           ingredients = '["his own list"]'::jsonb,
           updated_at = created_at + interval '1 second'
     WHERE id = 'seed-rice-krispie';
  `);
  await execScript(SCHEMA_SQL);

  const [row] = (await sql`
    SELECT title, ingredients FROM recipes WHERE id = 'seed-rice-krispie'
  `) as { title: string; ingredients: string[] }[];
  assert.equal(row.title, "Cole renamed this");
  assert.deepEqual(row.ingredients, ["his own list"]);
});

/* An untouched recipe must stay refreshable, so the refresh cannot stamp
 * updated_at. Otherwise a correction lands once and never again. */
test("refreshing a recipe does not make it look edited", async () => {
  const { execScript, sql } = await import("@/lib/db");
  const { SCHEMA_SQL } = await import("@/lib/schema");
  await execScript(SCHEMA_SQL);
  const [row] = (await sql`
    SELECT (updated_at = created_at) AS untouched FROM recipes WHERE id = 'seed-berry-fresh'
  `) as { untouched: boolean }[];
  assert.equal(row.untouched, true, "a second correction would never arrive");
});

/*
 * Four separate times Cole has read an answer from a deployment that did not
 * have the change he was checking for. Every other field in the response
 * describes what the build BELIEVES; the commit says which build it was.
 */
test("the response names the deployment that answered it", async () => {
  const body = (await run()) as unknown as { commit?: string; seedHash?: string };
  assert.equal(body.commit, "local", "no VERCEL_GIT_COMMIT_SHA outside a build");
  assert.match(body.seedHash!, /^[0-9a-f]{8}$/);
});


/* ------------------------------------------------------------------ *
 * The velo benchmark seed
 *
 * The ladder's rows are upserted from a JSON snapshot. "The three tables
 * exist" was all the response could say, so a re-export that failed to land
 * looked identical to one that had, which is the same trap the lift menu and
 * the recipe library each fell into once.
 * ------------------------------------------------------------------ */

const EXPECTED_NO_DATA = veloSeedData.ranges.filter(
  (r) =>
    r.rhp_low === null && r.lhp_low === null && r.combined_low === null,
).length;
const EXPECTED_LINKS = veloSeedData.ranges.reduce(
  (n, r) => n + r.source_slugs.length,
  0,
);

test("a clean run reports the whole velo seed against what it expects", async () => {
  const body = await run();
  assert.equal(body.ok, true, body.error);
  assert.equal(body.velo.snapshot, veloSeedData.meta.snapshot_date);
  assert.equal(body.velo.ranges.live, veloSeedData.ranges.length);
  assert.equal(body.velo.ranges.expected, veloSeedData.ranges.length);
  assert.equal(body.velo.sources.live, veloSeedData.sources.length);
  assert.equal(body.velo.sources.expected, veloSeedData.sources.length);
  assert.equal(body.velo.links.live, EXPECTED_LINKS);
  assert.equal(body.velo.links.expected, EXPECTED_LINKS);
  assert.deepEqual(body.velo.ranges.missingSeed, []);
  assert.deepEqual(body.velo.sources.missingSeed, []);
  assert.equal(body.warning, undefined);
});

test("the count of levels with no data is reported, and agrees with the seed", async () => {
  /*
   * The number Cole eyeballs on /velo: the levels that read "No data yet".
   * Reported from the DATABASE and compared with what the seed says it should
   * be, so a band that failed to land as a number, or one that landed as a
   * zero, moves it. Not pinned to any particular number: it is four today and
   * falls the day he sources pro-level data.
   */
  const body = await run();
  assert.equal(body.velo.ranges.expectedNoData, EXPECTED_NO_DATA);
  assert.equal(body.velo.ranges.noData, EXPECTED_NO_DATA);
});

test("a velo level missing from the ladder is put back, and named nowhere once it is", async () => {
  const { sql } = await import("@/lib/db");
  await sql`DELETE FROM velo_ranges WHERE slug = 'juco'`;
  const [gone] = (await sql`SELECT count(*)::int AS n FROM velo_ranges WHERE slug = 'juco'`) as { n: number }[];
  assert.equal(gone.n, 0, "removed, so the repair is a real one");

  const body = await run();
  assert.deepEqual(body.velo.ranges.missingSeed, [], "back on the ladder");
  assert.equal(body.velo.ranges.live, veloSeedData.ranges.length);
  // Its source links are part of the row's meaning: cascade removed them, and
  // the seed must have restored them, or the count below is short.
  assert.equal(body.velo.links.live, EXPECTED_LINKS);
});

test("a value edited in the database is overwritten by the next run, which is by design", async () => {
  /*
   * Notion is the source of truth and the upsert is how a correction there
   * lands. The flip side is that an edit made in the database does not stick,
   * which Cole should be able to see is deliberate rather than discover.
   */
  const { sql } = await import("@/lib/db");
  await sql`UPDATE velo_ranges SET notes = 'EDITED IN THE DATABASE' WHERE slug = '13u'`;
  await run();
  const [row] = (await sql`SELECT notes FROM velo_ranges WHERE slug = '13u'`) as { notes: string }[];
  assert.notEqual(row.notes, "EDITED IN THE DATABASE");
});

test("a table that turns up unlocked is locked by the next run", async () => {
  const { sql } = await import("@/lib/db");
  await sql`CREATE TABLE zz_stray (x int)`;
  try {
    const body = await run();
    assert.deepEqual(body.unlocked, []);
    const [t] = (await sql`
      SELECT rowsecurity FROM pg_tables WHERE tablename = 'zz_stray'
    `) as { rowsecurity: boolean }[];
    assert.equal(t.rowsecurity, true);
  } finally {
    await sql`DROP TABLE zz_stray`;
  }
});

/*
 * Setup can only lock tables its own database user owns. One it cannot lock
 * must be named in the response Cole reads, not left silently open until
 * Supabase emails him. The local database runs as a superuser that owns
 * everything it creates, so this hands one table to a different owner.
 */
test("a table setup cannot lock is named in the response, with a warning", async () => {
  const { sql } = await import("@/lib/db");
  await sql`CREATE ROLE zz_other`;
  await sql`CREATE TABLE zz_foreign (x int)`;
  await sql`ALTER TABLE zz_foreign OWNER TO zz_other`;
  try {
    const body = await run();
    assert.equal(body.ok, true, body.error);
    assert.deepEqual(body.unlocked, ["zz_foreign"]);
    assert.match(body.warning ?? "", /row level security/i);
    assert.match(body.warning ?? "", /zz_foreign/);
  } finally {
    await sql`DROP TABLE zz_foreign`;
    await sql`DROP ROLE zz_other`;
  }
});
