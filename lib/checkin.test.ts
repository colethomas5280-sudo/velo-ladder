import { test } from "node:test";
import assert from "node:assert/strict";
import { safeNext, checkinDestination } from "@/lib/checkin";
import type { Scope } from "@/lib/types";

test("only the check-in address survives a sign-in; everything else goes home", () => {
  assert.equal(safeNext("/checkin"), "/checkin");
  assert.equal(safeNext("/checkin?a=1f2e-99"), "/checkin?a=1f2e-99");
  for (const bad of [
    undefined, "", "/", "/athletes/x", "https://evil.test", "//evil.test", "/checkin/../x",
    "/checkin?a=1&next=//evil.test", "/checkin?a=//evil.test", ["/checkin"],
  ])
    assert.equal(safeNext(bad), "/", String(bad));
});

const athlete: Scope = { role: "athlete", email: "p@x.test", athleteIds: ["kid-1", "kid-2"] };

test("a progress link from an email survives a sign-in too", () => {
  assert.equal(safeNext("/athletes/1f2e-99/progress"), "/athletes/1f2e-99/progress");
  for (const bad of [
    "/athletes//progress", "/athletes/x/progress/../..", "/athletes/x/progress?next=//evil.test",
    "/athletes/a/b/progress", "https://evil.test/athletes/x/progress",
  ])
    assert.equal(safeNext(bad), "/", bad);
});

test("signed out goes to sign in and comes back", () => {
  assert.equal(checkinDestination(null, "kid-2"), "/login?next=%2Fcheckin%3Fa%3Dkid-2");
  assert.equal(checkinDestination(null), "/login?next=%2Fcheckin");
});

test("an athlete lands on the check-in the email was about", () => {
  assert.equal(checkinDestination(athlete, "kid-2"), "/athletes/kid-2?checkin=1");
  assert.equal(checkinDestination(athlete), "/athletes/kid-1?checkin=1");
  assert.equal(checkinDestination(athlete, "someone-else"), "/athletes/kid-1?checkin=1", "never another family's athlete");
});

test("a coach or an unknown account goes home", () => {
  assert.equal(checkinDestination({ role: "coach", email: "c@x.test", athleteIds: [] }, "kid-1"), "/");
  assert.equal(checkinDestination({ role: "none", email: "n@x.test", athleteIds: [] }), "/");
});
