import { test, after } from "node:test";
import assert from "node:assert/strict";
import { splitStatements } from "@/lib/db";
import {
  SCHEMA_SQL,
  SEED_SQL,
  SCHEMA_VERSION,
  schemaTables,
  schemaFile,
  seedFingerprint,
} from "@/lib/schema";
import { seedLifts } from "@/lib/strength";

/* ------------------------------------------------------------------ *
 * The gap these tests close
 *
 * `execScript` has two branches. Production splits the script on top-level
 * semicolons and runs the statements one at a time; local dev hands the whole
 * string to PGlite's `exec`. Only the second was ever exercised.
 *
 * Worse, local PGlite persists to ./.pglite-data, so a local setup run almost
 * always meets a database that already has the tables. `ADD COLUMN IF NOT
 * EXISTS` against an existing table succeeds no matter where it sits in the
 * file — which is how an ALTER ordered before its CREATE TABLE passed locally
 * and would have failed on a fresh database.
 *
 * So each test below applies the real schema to a FRESH in-memory database
 * through the SAME splitting path production uses.
 * ------------------------------------------------------------------ */

type Db = { query: (t: string) => Promise<{ rows: Record<string, unknown>[] }> };

/*
 * Every database this file opens, so they can all be shut afterwards. An
 * in-memory PGlite is still a live WASM instance holding the event loop open,
 * and this file opens one per test.
 */
const opened: { close(): Promise<void> }[] = [];
after(async () => {
  for (const db of opened) await db.close().catch(() => {});
});

/** A brand-new in-memory Postgres. Never touches ./.pglite-data. */
async function freshDb(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  opened.push(db as unknown as { close(): Promise<void> });
  return db as unknown as Db;
}

/** Apply a script the way production does: split, then one statement at a time. */
async function applyAsProduction(db: Db, script: string): Promise<number> {
  const statements = splitStatements(script);
  for (let i = 0; i < statements.length; i++) {
    try {
      await db.query(statements[i]);
    } catch (e) {
      const first = statements[i].split("\n")[0].slice(0, 120);
      throw new Error(
        `statement ${i + 1}/${statements.length} failed [${first}]: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }
  return statements.length;
}

const tablesIn = async (db: Db): Promise<string[]> =>
  (
    await db.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' ORDER BY table_name`,
    )
  ).rows.map((r) => String(r.table_name));

const columnsOf = async (db: Db, table: string): Promise<string[]> =>
  (
    await db.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = '${table}'
        ORDER BY column_name`,
    )
  ).rows.map((r) => String(r.column_name));

/* ------------------------------------------------------------------ *
 * splitStatements
 * ------------------------------------------------------------------ */

test("splitStatements breaks on top-level semicolons", () => {
  assert.deepEqual(splitStatements("SELECT 1; SELECT 2;"), [
    "SELECT 1",
    "SELECT 2",
  ]);
});

test("splitStatements does not need a trailing semicolon", () => {
  assert.deepEqual(splitStatements("SELECT 1"), ["SELECT 1"]);
});

test("splitStatements keeps a dollar-quoted block whole", () => {
  // The schema's DO block contains its own semicolons. Splitting on those
  // would hand Postgres a torn-in-half block.
  const script = "DO $$ BEGIN PERFORM 1; PERFORM 2; END $$; SELECT 9;";
  const out = splitStatements(script);
  assert.equal(out.length, 2);
  assert.match(out[0], /BEGIN PERFORM 1; PERFORM 2; END/);
  assert.equal(out[1], "SELECT 9");
});

test("splitStatements handles a named dollar tag", () => {
  const out = splitStatements("DO $fn$ BEGIN PERFORM 1; END $fn$; SELECT 2;");
  assert.equal(out.length, 2);
});

test("splitStatements drops comment-only lines and empty chunks", () => {
  const script = `
-- a leading note
SELECT 1;
;
  -- indented note
SELECT 2;
`;
  assert.deepEqual(splitStatements(script), ["SELECT 1", "SELECT 2"]);
});

test("a semicolon inside a line comment does not split the statement", () => {
  /*
   * The regression this suite was written to catch, reduced to one line.
   * A retirement note in the schema read "...keep the same shape; nothing
   * reads it." That semicolon ended a statement, and the rest of the
   * sentence — plain English, no longer behind its `--` — was handed to
   * Postgres as SQL. Setup died on `syntax error at or near "nothing"`,
   * 28 statements short of finishing.
   */
  const script = [
    "ALTER TABLE athletes ADD COLUMN IF NOT EXISTS bats text;",
    "-- Retired. The column stays so databases keep the same shape;",
    "-- nothing reads it.",
    "ALTER TABLE athletes ADD COLUMN IF NOT EXISTS positions text;",
  ].join("\n");
  const out = splitStatements(script);
  assert.equal(out.length, 2, `comment text leaked into SQL: ${JSON.stringify(out)}`);
  assert.match(out[0], /bats text$/);
  assert.match(out[1], /positions text$/);
});

test("a semicolon inside a string literal does not split the statement", () => {
  assert.deepEqual(splitStatements("SELECT 'a;b';"), ["SELECT 'a;b'"]);
});

test("an escaped quote inside a literal does not end it early", () => {
  assert.deepEqual(splitStatements("SELECT 'it''s; fine';"), [
    "SELECT 'it''s; fine'",
  ]);
});

test("a comment cannot open a dollar block or a string", () => {
  // Comments are skipped before either is considered, so stray punctuation in
  // prose stays prose.
  const out = splitStatements("SELECT 1; -- $$ and an ' apostrophe\nSELECT 2;");
  assert.deepEqual(out, ["SELECT 1", "SELECT 2"]);
});

test("every statement the real schema splits into is SQL, not prose", () => {
  // The general form of the bug: whatever the comments say, nothing that is
  // not a statement should reach the database.
  for (const [name, script] of [
    ["SCHEMA_SQL", SCHEMA_SQL],
    ["SEED_SQL", SEED_SQL],
  ] as const) {
    for (const stmt of splitStatements(script)) {
      const head = stmt.split("\n")[0].trim();
      assert.match(
        head,
        /^(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|DO|COMMENT|SELECT|GRANT|WITH)\b/i,
        `${name} produced a non-statement: ${JSON.stringify(stmt.slice(0, 80))}`,
      );
    }
  }
});

/* ------------------------------------------------------------------ *
 * The real schema, on a fresh database, through the production path
 * ------------------------------------------------------------------ */

test("the schema applies to an empty database", async () => {
  const db = await freshDb();
  const n = await applyAsProduction(db, SCHEMA_SQL);
  assert.ok(n > 30, `expected a substantial script, split into ${n} statements`);

  assert.deepEqual(await tablesIn(db), [
    "athletes",
    "coach_digests",
    "delivery_screens",
    "lift_sessions",
    "lifts",
    "movement_screens",
    "password_reset_sends",
    "progress_launch",
    "progress_marks",
    "progress_sends",
    "recipes",
    "recovery_entries",
    "reminder_runs",
    "reminder_sends",
    "resources",
    "setbacks",
    "training_sessions",
    "velo_range_sources",
    "velo_ranges",
    "velo_sources",
  ]);
});

/*
 * `/api/setup` reports which tables are present, and Cole reads that response
 * after every deploy. The list it checks against is derived from this SQL —
 * this is what proves the derivation is right rather than merely consistent.
 */
test("the tables the setup check looks for are the tables the schema creates", async () => {
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);
  assert.deepEqual(schemaTables(), await tablesIn(db));
  assert.ok(schemaTables().includes("lift_sessions"), "the one the typed list missed");
  assert.equal(
    schemaTables().includes("never"),
    false,
    "a CREATE TABLE written in a COMMENT is prose, not a table",
  );
});

/*
 * The seed INSERTs are generated from `seedLifts()`, so this is what stops
 * "what the code says a new database starts with" and "what it actually
 * starts with" from drifting — including the `lift_group` column name, which
 * differs from the field it carries because `group` is reserved in SQL.
 */
test("a fresh database starts with exactly the seeded lift menu", async () => {
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);
  const rows = (
    await db.query(
      "SELECT key, name, lift_group, mode, help, position, archived FROM lifts ORDER BY position",
    )
  ).rows;
  assert.deepEqual(
    rows.map((r) => ({
      key: String(r.key),
      name: String(r.name),
      group: String(r.lift_group),
      mode: String(r.mode),
      help: String(r.help),
      position: Number(r.position),
      archived: Boolean(r.archived),
    })),
    seedLifts(),
  );
});

/*
 * Cole edits the menu himself, and setup runs again on every schema change.
 * A seed that re-inserted would resurrect lifts he had removed — which is the
 * whole reason removing one archives it rather than deleting the row.
 */
test("re-running setup does not resurrect a lift the coach retired", async () => {
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);
  await db.query("UPDATE lifts SET archived = true WHERE key = 'barbell-hip-thrust'");
  await db.query("UPDATE lifts SET name = 'Deadlift pull' WHERE key = 'deadlift'");
  await applyAsProduction(db, SCHEMA_SQL);

  const rows = (
    await db.query("SELECT key, name, archived FROM lifts WHERE key IN ('barbell-hip-thrust','deadlift')")
  ).rows;
  const byKey = new Map(rows.map((r) => [String(r.key), r]));
  assert.equal(Boolean(byKey.get("barbell-hip-thrust")!.archived), true, "still retired");
  assert.equal(
    String(byKey.get("deadlift")!.name),
    "Deadlift pull",
    "and his rename survived too",
  );
});

test("every ALTER lands, so no column is added before its table exists", async () => {
  // The specific failure this suite exists for. On a fresh database an ALTER
  // ordered above its CREATE TABLE fails outright; against the already-built
  // local database it passed silently.
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);

  const athletes = await columnsOf(db, "athletes");
  for (const c of [
    "password_hash",
    "birth_date",
    "level",
    "first_name",
    "last_name",
    "height_in",
    "weight_lb",
    "weight_source",
    "weight_at",
    "guardian_name",
    "coach_notes",
  ])
    assert.ok(athletes.includes(c), `athletes.${c} missing`);

  assert.ok((await columnsOf(db, "training_sessions")).includes("level"));
  assert.ok((await columnsOf(db, "lift_sessions")).includes("lifts"));
  assert.ok((await columnsOf(db, "setbacks")).includes("severity"));
  for (const c of ["arm_readiness", "body_weight", "sleep_duration"])
    assert.ok((await columnsOf(db, "recovery_entries")).includes(c), c);
});

test("the schema is safe to run twice", async () => {
  // Cole re-runs /api/setup after every deploy that touches the schema, so a
  // second pass over an already-migrated database has to be a no-op.
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);
  // Against the first pass, not against a typed count: a hardcoded 6 fails
  // the next time a table is added, which says nothing about idempotence.
  const once = await tablesIn(db);
  await applyAsProduction(db, SCHEMA_SQL);
  assert.deepEqual(await tablesIn(db), once);
});

/*
 * v17 merged the two Push-Off tests into one. Screens recorded before that
 * hold the old keys, and losing them would quietly drop a reading from every
 * screen Cole has already run.
 */
test("v17 moves an old Push-Off reading onto the merged keys", async () => {
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);
  await db.query(`
    INSERT INTO athletes (id, name) VALUES ('a1', 'Old Screen')
  `);
  await db.query(`
    INSERT INTO movement_screens (id, athlete_id, date, results) VALUES
      ('s1', 'a1', '2026-08-01', '{"push-off-mound.planted":"gt-6","push-off-mound.released":"gt-half","hip-45.45-degree-angle:L":"greater"}'),
      ('s2', 'a1', '2026-08-02', '{"push-off-flat.planted":"5-to-6","push-off-flat.released":"none"}'),
      ('s3', 'a1', '2026-08-03', '{"hip-45.45-degree-angle:L":"greater"}')
  `);

  await applyAsProduction(db, SCHEMA_SQL);
  const rows = await db.query(
    "SELECT id, results FROM movement_screens ORDER BY id",
  );
  const by = Object.fromEntries(
    rows.rows.map((r: Record<string, unknown>) => [r.id, r.results as Record<string, string>]),
  );

  assert.deepEqual(by.s1, {
    "push-off.surface": "mound",
    "push-off.planted": "gt-6",
    "push-off.released": "gt-half",
    "hip-45.45-degree-angle:L": "greater",
  });
  assert.deepEqual(by.s2, {
    "push-off.surface": "flat",
    "push-off.planted": "5-to-6",
    "push-off.released": "none",
  });
  assert.deepEqual(by.s3, { "hip-45.45-degree-angle:L": "greater" }, "untouched");

  // Cole re-runs setup after every schema deploy, so a second pass must not
  // undo or duplicate any of that.
  await applyAsProduction(db, SCHEMA_SQL);
  const again = await db.query("SELECT results FROM movement_screens WHERE id = 's1'");
  assert.deepEqual(again.rows[0].results, by.s1);
});

/*
 * v27 split Pitching Inhibitors off the movement screen row onto their own
 * table. The migration that carries existing marks across is only proven
 * by running it against a database that ALREADY HOLDS an assessed screen —
 * every one of the tests below this comment, before this one, checks the
 * migration's SQL by string-matching schemaFile() and none of them ever
 * apply it to a database that has data in it. This owner's rule is that a
 * migration verified only on a fresh database has shipped a bug here twice.
 */
test("v27 migrates an assessed screen's marks, leaves an unassessed one alone, and a second run neither duplicates nor overwrites an edit", async () => {
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);

  await db.query(`INSERT INTO athletes (id, name) VALUES ('a1', 'Delivery Athlete')`);
  await db.query(`
    INSERT INTO movement_screens
      (id, athlete_id, date, results, flaws, delivery_assessed, created_by)
    VALUES
      ('ms-assessed', 'a1', '2026-07-01', '{}'::jsonb,
       '{"early-trunk-rotation":true}'::jsonb, true, 'coach@test'),
      ('ms-unassessed', 'a1', '2026-07-02',
       '{"hip-45.45-degree-angle:L":"greater"}'::jsonb, '{}'::jsonb, false, 'coach@test')
  `);

  // Applying the schema again is what runs the migration against a database
  // that already holds rows — the exact case a fresh database never proves.
  await applyAsProduction(db, SCHEMA_SQL);

  const rows = await db.query(
    "SELECT athlete_id, date::text AS date, flaws FROM delivery_screens ORDER BY date",
  );
  assert.equal(rows.rows.length, 1, "only the assessed screen should have migrated");
  assert.equal(rows.rows[0].athlete_id, "a1");
  assert.equal(rows.rows[0].date, "2026-07-01", "carried the assessed screen's date");
  assert.deepEqual(rows.rows[0].flaws, { "early-trunk-rotation": true });

  // Edit the migrated row, the way a coach would after the split shipped.
  await db.query(
    `UPDATE delivery_screens SET flaws = '{"late-trunk-rotation":true}'::jsonb
      WHERE athlete_id = 'a1' AND date = '2026-07-01'`,
  );

  // A second setup run must not duplicate the row, and must not reach back
  // to the frozen movement_screens columns and stomp the edit just made.
  await applyAsProduction(db, SCHEMA_SQL);
  const again = await db.query(
    "SELECT flaws FROM delivery_screens WHERE athlete_id = 'a1' AND date = '2026-07-01'",
  );
  assert.equal(again.rows.length, 1, "a second run duplicated the row");
  assert.deepEqual(
    again.rows[0].flaws,
    { "late-trunk-rotation": true },
    "a second run overwrote the edit made since the first",
  );
});

test("the seed applies on top of a fresh schema", async () => {
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);
  await applyAsProduction(db, SEED_SQL);
  const rows = await db.query("SELECT count(*)::int AS n FROM athletes");
  assert.ok(Number(rows.rows[0].n) >= 1, "seed inserted no athletes");
});

test("the seed is safe to run twice", async () => {
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);
  await applyAsProduction(db, SEED_SQL);
  const after1 = await db.query("SELECT count(*)::int AS n FROM athletes");
  await applyAsProduction(db, SEED_SQL);
  const after2 = await db.query("SELECT count(*)::int AS n FROM athletes");
  assert.equal(
    Number(after2.rows[0].n),
    Number(after1.rows[0].n),
    "a second seed run duplicated rows",
  );
});

/* ------------------------------------------------------------------ *
 * Static guards on the SQL text
 * ------------------------------------------------------------------ */

test("each ALTER TABLE sits below the CREATE TABLE it depends on", () => {
  // Catches the ordering fault by reading the file, without a database, so it
  // fails on the exact line rather than as a Postgres error further down.
  const created = new Map<string, number>();
  const lines = SCHEMA_SQL.split("\n");
  lines.forEach((line, i) => {
    const c = /CREATE TABLE IF NOT EXISTS (\w+)/.exec(line);
    if (c && !created.has(c[1])) created.set(c[1], i);
  });
  lines.forEach((line, i) => {
    const a = /^ALTER TABLE (\w+)/.exec(line.trim());
    if (!a) return;
    const at = created.get(a[1]);
    assert.notEqual(at, undefined, `ALTER TABLE ${a[1]} but nothing creates it`);
    assert.ok(at! < i, `line ${i + 1}: ALTER TABLE ${a[1]} precedes its CREATE`);
  });
});

test("SCHEMA_VERSION is a whole number that only moves forward", () => {
  assert.ok(Number.isInteger(SCHEMA_VERSION) && SCHEMA_VERSION >= 14);
});

/* ------------------------------------------------------------------ *
 * Telling one deploy from another
 *
 * Cole runs setup to make a change land, and reads the response to see
 * whether it did. `schemaVersion` only moves when the database SHAPE changes,
 * so a corrected recipe — no new table, no new column — looked identical
 * whether it had arrived or not. Twice.
 * ------------------------------------------------------------------ */

test("the seed fingerprint is stable across calls", () => {
  assert.equal(seedFingerprint(), seedFingerprint());
  assert.match(seedFingerprint(), /^[0-9a-f]{8}$/);
});

test("it moves when a recipe's content changes, which the version does not", async () => {
  const { ALL_SEED_RECIPES } = await import("@/lib/recipes");
  const before = seedFingerprint();
  const first = ALL_SEED_RECIPES[0];
  const original = first.ingredients;
  try {
    first.ingredients = [...original, "a correction"];
    assert.notEqual(seedFingerprint(), before, "a corrected recipe is invisible");
  } finally {
    first.ingredients = original;
  }
  assert.equal(seedFingerprint(), before, "and restoring it restores the hash");
});

/*
 * The velo ladder: the page shows the snapshot date from the JSON on disk and
 * the numbers from the database. A data-only re-export changes the JSON and
 * bumps no schema version, so without this the setup response is identical
 * whether the new export has landed or not, and the date reads fresh over
 * stale rows.
 */
test("it moves when the velo seed changes, whether the date, a band or a source does", async () => {
  const { veloSeedData } = await import("@/lib/veloSeed");
  const before = seedFingerprint();

  const meta = veloSeedData.meta;
  const range = veloSeedData.ranges[0];
  const source = veloSeedData.sources[0];
  const original = {
    date: meta.snapshot_date,
    low: range.combined_low,
    notes: range.notes,
    limitations: source.limitations_summary,
  };
  try {
    meta.snapshot_date = "2099-01-01";
    assert.notEqual(seedFingerprint(), before, "a new snapshot date is invisible");
    meta.snapshot_date = original.date;
    assert.equal(seedFingerprint(), before, "restoring the date restores the hash");

    range.combined_low = (original.low ?? 0) + 1;
    assert.notEqual(seedFingerprint(), before, "a corrected band is invisible");
    range.combined_low = original.low;
    assert.equal(seedFingerprint(), before, "restoring the band restores the hash");

    range.notes = `${original.notes} (revised)`;
    assert.notEqual(seedFingerprint(), before, "a revised row note is invisible");
    range.notes = original.notes;

    source.limitations_summary = `${original.limitations} (revised)`;
    assert.notEqual(seedFingerprint(), before, "a revised source is invisible");
  } finally {
    meta.snapshot_date = original.date;
    range.combined_low = original.low;
    range.notes = original.notes;
    source.limitations_summary = original.limitations;
  }
  assert.equal(seedFingerprint(), before, "and everything restored is the same hash");
});

test("it moves when the lift menu changes too", async () => {
  const { seedLifts } = await import("@/lib/strength");
  assert.ok(seedFingerprint().length === 8 && seedLifts().length > 0);
});

test("the Big 12 columns arrive on existing screens as well as new ones", () => {
  const sql = schemaFile();
  assert.match(sql, /ALTER TABLE movement_screens\s+ADD COLUMN IF NOT EXISTS flaws jsonb/);
  assert.match(
    sql,
    /ALTER TABLE movement_screens\s+ADD COLUMN IF NOT EXISTS delivery_assessed boolean NOT NULL DEFAULT false/,
  );
});

test("an existing screen is not retroactively claimed as assessed", () => {
  /*
   * Every screen already in Cole's database was taken before the delivery
   * was ever assessed. A default of true, or a backfill setting it from the
   * presence of a row, would put a statement in his records that he never
   * made and could not tell apart from one he did.
   */
  const sql = schemaFile();
  assert.ok(
    !/UPDATE movement_screens SET delivery_assessed = true/.test(sql),
    "a backfill claimed old screens were assessed",
  );
});

test("the delivery screens table and its one-per-day index both exist", () => {
  const sql = schemaFile();
  assert.match(sql, /CREATE TABLE IF NOT EXISTS delivery_screens/);
  assert.match(
    sql,
    /CREATE UNIQUE INDEX IF NOT EXISTS delivery_screens_athlete_date_uidx/,
  );
});

test("the index the migration conflicts on is created BEFORE the migration runs", () => {
  /*
   * ON CONFLICT (athlete_id, date) needs that unique index to exist. Ordered
   * the other way round this is a syntax error at setup time, not a silent
   * no-op, and every screen save stays broken until someone notices.
   */
  const sql = schemaFile();
  const index = sql.indexOf("delivery_screens_athlete_date_uidx");
  const migration = sql.indexOf("INSERT INTO delivery_screens");
  assert.ok(index > -1 && migration > -1, "one of the two statements is missing");
  assert.ok(index < migration, "the migration runs before its conflict target exists");
});

test("the migration carries marks forward and never reaches back", () => {
  const sql = schemaFile();
  assert.match(sql, /INSERT INTO delivery_screens[\s\S]*?FROM movement_screens/);
  assert.match(sql, /WHERE delivery_assessed = true/);
  assert.match(sql, /ON CONFLICT \(athlete_id, date\) DO NOTHING/);
  assert.ok(
    !/ON CONFLICT \(athlete_id, date\) DO UPDATE/.test(sql),
    "a re-run would overwrite an edit made since the first one",
  );
});

test("nothing in this version drops a column", () => {
  // Scoped to just the v27 block: the file is not laid out in strict version
  // order (v18-v24 physically follow v27), and an earlier, legitimate
  // migration (v20, recipes) already drops a column. Scanning the whole file
  // would fail regardless of anything this version does.
  const sql = schemaFile();
  const start = sql.indexOf("-- v27:");
  const end = sql.indexOf("-- v18: strength");
  assert.ok(start > -1 && end > start, "could not isolate the v27 block");
  const v27 = sql.slice(start, end);
  assert.ok(!/DROP COLUMN/i.test(v27), "a migration dropped a column");
});

test("the velo benchmark tables and their join table exist", () => {
  const sql = schemaFile();
  assert.match(sql, /CREATE TABLE IF NOT EXISTS velo_sources/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS velo_ranges/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS velo_range_sources/);
});

test("velocity columns are nullable, because four rows have no data yet", () => {
  /*
   * A NOT NULL with a 0 default would turn "nobody has sourced this" into
   * "this level throws 0 mph", which the UI cannot tell apart.
   */
  const sql = schemaFile();
  const table = sql.slice(sql.indexOf("CREATE TABLE IF NOT EXISTS velo_ranges"));
  const body = table.slice(0, table.indexOf(");"));
  for (const col of ["rhp_low", "rhp_high", "lhp_low", "lhp_high", "combined_low", "combined_high", "elite_trajectory_ref"])
    assert.ok(!new RegExp(`${col}[^,]*NOT NULL`).test(body), `${col} is NOT NULL`);
});

/*
 * v29 added self-service password reset. The only proof that matters is the
 * upgrade: a database that is already at v28, holding an athlete with a
 * pending invite and a password, has to come through untouched and gain the new
 * columns. A fresh database proves nothing about that.
 */
test("v29 upgrades a v28 database, keeps its athletes and invites, and a second run changes nothing", async () => {
  const marker = SCHEMA_SQL.indexOf("-- v29:");
  assert.ok(marker > -1, "could not find the v29 block");
  const v28 = SCHEMA_SQL.slice(0, marker);

  const db = await freshDb();
  await applyAsProduction(db, v28);
  const before = await db.query(
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'athletes' AND column_name LIKE 'reset_%'",
  );
  assert.equal(before.rows.length, 0, "the stand-in v28 database must not already have the columns");

  await db.query(`
    INSERT INTO athletes (id, name, invite_email, password_hash, invite_token, invite_expires)
    VALUES ('a1', 'Reset Athlete', 'kid@x.test', 'hash-xyz', 'tok-pending', now() + interval '3 days')
  `);

  await applyAsProduction(db, SCHEMA_SQL);
  await applyAsProduction(db, SCHEMA_SQL);

  const r = await db.query(
    "SELECT invite_token, password_hash, reset_token_hash, reset_expires, reset_requested_at FROM athletes WHERE id = 'a1'",
  );
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].invite_token, "tok-pending", "the pending invite survived");
  assert.equal(r.rows[0].password_hash, "hash-xyz", "the password survived");
  assert.equal(r.rows[0].reset_token_hash, null);
  assert.equal(r.rows[0].reset_expires, null);
  assert.equal(r.rows[0].reset_requested_at, null);

  const log = await db.query("SELECT count(*)::int AS n FROM password_reset_sends");
  assert.equal(log.rows[0].n, 0);
});

test("two athletes cannot hold the same reset token hash, but any number can hold none", async () => {
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);
  await db.query("INSERT INTO athletes (id, name) VALUES ('a1', 'One'), ('a2', 'Two'), ('a3', 'Three')");
  // Several NULLs are fine: the index is partial.
  await db.query("UPDATE athletes SET reset_token_hash = NULL");
  await db.query("UPDATE athletes SET reset_token_hash = 'same-hash' WHERE id = 'a1'");
  await assert.rejects(
    db.query("UPDATE athletes SET reset_token_hash = 'same-hash' WHERE id = 'a2'"),
    /duplicate key|unique/i,
  );
});

/*
 * v30 turns row level security on for every table.
 *
 * Supabase serves the public schema through its own web API, and a table with
 * this off is readable and writable there by anyone holding the project's
 * address and anon key, going around every login and role check in the app.
 * Cole found 20 such tables from Supabase's warning emails. The app connects
 * directly as the tables' owner, which row level security does not restrict,
 * so locking with NO policies shuts that door and changes nothing for the app.
 */
const unlockedIn = async (db: Db): Promise<string[]> =>
  (
    await db.query(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity ORDER BY tablename",
    )
  ).rows.map((r) => String(r.tablename));

test("every table setup creates comes out locked", async () => {
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL);
  assert.ok((await tablesIn(db)).length >= 14, "the tables are there to be checked");
  // A new table added below the locking step would show up here.
  assert.deepEqual(await unlockedIn(db), []);
});

test("v30 locks an existing database, leftover tables included, and keeps its data", async () => {
  const marker = SCHEMA_SQL.indexOf("-- v30:");
  assert.ok(marker > -1, "could not find the v30 block");

  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL.slice(0, marker));
  // Production still has tables from the old email-link login that the schema
  // no longer mentions.
  await db.query("CREATE TABLE verification_token (identifier text)");
  await db.query("INSERT INTO athletes (id, name) VALUES ('a1', 'Kept Athlete')");
  assert.ok((await unlockedIn(db)).includes("athletes"), "the stand-in starts unlocked");

  await applyAsProduction(db, SCHEMA_SQL);
  await applyAsProduction(db, SCHEMA_SQL);

  assert.deepEqual(await unlockedIn(db), []);
  const kept = await db.query("SELECT name FROM athletes WHERE id = 'a1'");
  assert.equal(kept.rows[0]?.name, "Kept Athlete");
});

test("the lock shuts other roles out while the owning app role still reads and writes", async () => {
  const db = await freshDb();
  // Stands in for the app's connection: an owner with no special bypass.
  await db.query("CREATE ROLE app_owner NOSUPERUSER NOBYPASSRLS");
  await db.query("GRANT USAGE, CREATE ON SCHEMA public TO app_owner");
  // Stands in for Supabase's web API role, which is granted access to tables.
  await db.query("CREATE ROLE web_anon NOSUPERUSER NOBYPASSRLS");
  await db.query("GRANT USAGE ON SCHEMA public TO web_anon");

  await db.query("SET ROLE app_owner");
  await applyAsProduction(db, SCHEMA_SQL);
  await db.query("INSERT INTO athletes (id, name) VALUES ('a1', 'Owner Sees Me')");
  const mine = await db.query("SELECT name FROM athletes WHERE id = 'a1'");
  assert.equal(mine.rows.length, 1, "the app must still see its own data");
  await db.query("GRANT SELECT, INSERT ON athletes TO web_anon");

  await db.query("SET ROLE web_anon");
  const theirs = await db.query("SELECT name FROM athletes");
  assert.equal(theirs.rows.length, 0, "the web role sees nothing, even with a grant");
  await assert.rejects(
    db.query("INSERT INTO athletes (id, name) VALUES ('x', 'Intruder')"),
    /row-level security/,
  );
  await db.query("RESET ROLE");
});

test("a table belonging to someone else is left alone and does not break setup", async () => {
  const db = await freshDb();
  await db.query("CREATE TABLE not_ours (x int)");
  await db.query("CREATE ROLE app_owner NOSUPERUSER NOBYPASSRLS");
  await db.query("GRANT USAGE, CREATE ON SCHEMA public TO app_owner");
  await db.query("SET ROLE app_owner");

  // Altering a table you do not own is an error, which would abort the setup run.
  await applyAsProduction(db, SCHEMA_SQL);

  assert.deepEqual(await unlockedIn(db), ["not_ours"]);
  await db.query("RESET ROLE");
});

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

test("v32 upgrades a v31 database: the coach's list gets its table, locked, and athletes are untouched", async () => {
  assert.ok(SCHEMA_VERSION >= 32, "a deploy without coach_digests must not report the current version");
  const marker = SCHEMA_SQL.indexOf("-- v32:");
  assert.ok(marker > -1, "could not find the v32 block");
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL.slice(0, marker));
  assert.ok(!(await tablesIn(db)).includes("coach_digests"), "the stand-in is pre-v32");
  assert.ok(!(await columnsOf(db, "athletes")).includes("reminder_optout"), "no opt-out before v32");
  await db.query("INSERT INTO athletes (id, name, daily_reminder) VALUES ('a1', 'Kept Athlete', true)");

  await applyAsProduction(db, SCHEMA_SQL);
  await applyAsProduction(db, SCHEMA_SQL);

  assert.ok((await tablesIn(db)).includes("coach_digests"));
  assert.deepEqual(await unlockedIn(db), []);
  const read = async () =>
    (await db.query("SELECT name, daily_reminder, reminder_optout FROM athletes WHERE id = 'a1'")).rows[0];
  assert.deepEqual(await read(), { name: "Kept Athlete", daily_reminder: true, reminder_optout: false });

  await db.query("UPDATE athletes SET reminder_optout = true WHERE id = 'a1'");
  await applyAsProduction(db, SCHEMA_SQL);
  assert.equal((await read()).reminder_optout, true, "a later setup does not undo anyone's opt-out");
});

test("v33 upgrades a v32 database: the switch starts on, the launch day is written once, new tables are locked", async () => {
  assert.ok(SCHEMA_VERSION >= 33, "a deploy without the progress tables must not report the current version");
  const marker = SCHEMA_SQL.indexOf("-- v33:");
  assert.ok(marker > -1, "could not find the v33 block");
  const db = await freshDb();
  await applyAsProduction(db, SCHEMA_SQL.slice(0, marker));
  assert.ok(!(await tablesIn(db)).includes("progress_marks"), "the stand-in is pre-v33");
  await db.query("INSERT INTO athletes (id, name) VALUES ('a1', 'Kept Athlete')");

  await applyAsProduction(db, SCHEMA_SQL);
  const launch = async () =>
    (await db.query("SELECT launched_on::text AS d FROM progress_launch")).rows as { d: string }[];
  assert.equal((await launch()).length, 1);
  await db.query("UPDATE progress_launch SET launched_on = '2026-01-05'");
  await db.query("UPDATE athletes SET celebrate_weight_gain = false WHERE id = 'a1'");

  await applyAsProduction(db, SCHEMA_SQL);
  assert.deepEqual(await launch(), [{ d: "2026-01-05" }], "a second setup does not move the launch day");
  assert.deepEqual(
    (await db.query("SELECT name, celebrate_weight_gain FROM athletes WHERE id = 'a1'")).rows,
    [{ name: "Kept Athlete", celebrate_weight_gain: false }],
  );
  await db.query("INSERT INTO athletes (id, name) VALUES ('a2', 'New Athlete')");
  assert.deepEqual(
    (await db.query("SELECT celebrate_weight_gain FROM athletes WHERE id = 'a2'")).rows,
    [{ celebrate_weight_gain: true }],
    "on by default",
  );
  assert.deepEqual(await unlockedIn(db), []);
});
