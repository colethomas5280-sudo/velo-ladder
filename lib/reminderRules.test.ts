import { test } from "node:test";
import assert from "node:assert/strict";
import { denverDate, unclaimedStage } from "@/lib/reminderRules";

test("the Denver date holds until Denver's midnight, in summer and in winter", () => {
  assert.equal(denverDate(new Date("2026-07-02T05:30:00Z")), "2026-07-01");
  assert.equal(denverDate(new Date("2026-07-02T06:30:00Z")), "2026-07-02");
  assert.equal(denverDate(new Date("2026-12-15T06:30:00Z")), "2026-12-14");
  assert.equal(denverDate(new Date("2026-12-15T07:30:00Z")), "2026-12-15");
});

test("a stage is reached on days 3, 7 and 14 after the invite", () => {
  const invited = new Date("2026-12-01T19:00:00Z");
  const after = (days: number) => new Date(invited.getTime() + days * 86_400_000);
  assert.deepEqual(
    [0, 2, 3, 6, 7, 13, 14, 60].map((d) => unclaimedStage(invited, after(d))),
    [0, 0, 1, 1, 2, 2, 3, 3],
  );
});

test("days are Denver calendar days, not 24-hour blocks", () => {
  // Invited 11:30 PM Dec 1 in Denver; noon Dec 4 is day 3 though under 72 hours.
  assert.equal(
    unclaimedStage(new Date("2026-12-02T06:30:00Z"), new Date("2026-12-04T19:00:00Z")),
    1,
  );
});
