import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, cleanup } from "@testing-library/react";
import ReminderStatusLine from "./ReminderStatusLine";

const NOW = new Date("2026-12-14T22:00:00Z"); // 3 PM Denver
const status = (over = {}) => ({
  ranAt: "2026-12-14T19:14:00Z", sent: 12, failed: 0, skipped: 0, failedNames: [], note: "", ...over,
});
beforeEach(() => cleanup());
const text = (s: ReturnType<typeof status> | null) => {
  cleanup();
  render(<ReminderStatusLine status={s} now={NOW} />);
  return document.body.textContent!.replace(/\s/g, " ");
};

test("today's run, in Denver time", () => {
  assert.equal(text(status()), "Reminders last ran today at 12:14 PM · 12 sent · 0 failed");
});

test("names who failed and says when the limit left people out", () => {
  const t = text(status({ failed: 2, failedNames: ["Sam One", "Pat Two"], skipped: 3 }));
  assert.ok(t.includes("2 failed (Sam One, Pat Two)"), t);
  assert.ok(t.includes("3 left out by the daily limit"), t);
});

test("a note replaces the counts", () => {
  assert.ok(text(status({ note: "Email isn't set up, so nothing was sent." })).includes("isn't set up"));
});

// The latest run can record a note after an earlier one the same day sent mail.
test("a note does not hide what was already sent or failed that day", () => {
  const t = text(status({ sent: 2, failed: 1, failedNames: ["Sam One"], note: "Email isn't set up." }));
  assert.ok(t.includes("Email isn't set up."), t);
  assert.ok(t.includes("2 sent · 1 failed (Sam One)"), t);
});

test("never run, and gone quiet", () => {
  assert.equal(text(null), "Reminders haven’t run yet.");
  const t = text(status({ ranAt: "2026-12-12T19:14:00Z" }));
  assert.ok(t.startsWith("Reminders haven’t run since Dec 12 at 12:14 PM."), t);
  assert.ok(document.querySelector("[role=alert]") !== null);
});
