import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, cleanup } from "@testing-library/react";
import { withSwr } from "./testSwr";
import ProgressReport from "./ProgressReport";

beforeEach(() => cleanup());

const show = (data: Record<string, unknown>) => {
  render(withSwr({ "/api/athletes/a/progress": data }, <ProgressReport athleteId="a" />));
  return document.body.textContent!;
};
const EMPTY_REPORT = {
  name: "Sam One", velocity: [], weight: null, cleared: [], inhibitorsCleared: [], sessions: 0, checkins: 0,
};

test("an athlete with nothing yet is told so, section by section", () => {
  const text = show(EMPTY_REPORT);
  for (const line of [
    "No velocity logged yet.", "Three weigh-ins within two weeks", "No tests cleared yet.", "None cleared yet.",
  ])
    assert.ok(text.includes(line), line);
});

test("start and best are shown side by side", () => {
  const text = show({
    ...EMPTY_REPORT,
    velocity: [{ tracker: "mound", oz: 5, startTop: 84, bestTop: 88.2, startAvg: null, bestAvg: 86.5 }],
    weight: { start: 150, now: 162.4 },
    cleared: ["Shoulder 90/90"],
    sessions: 1,
    checkins: 12,
  });
  assert.deepEqual(
    [...document.querySelectorAll("tbody td")].map((c) => c.textContent),
    ["5 oz mound", "84", "88.2", "–", "86.5"],
  );
  assert.ok(text.includes("Started at 150.0 lb. Latest weekly average 162.4 lb."), text);
  assert.ok(text.includes("Shoulder 90/90 cleared"));
  assert.ok(text.includes("1 session logged · 12 check-ins"), text);
});

test("with no weight in the report there is no body weight section", () => {
  const rest: Record<string, unknown> = { ...EMPTY_REPORT };
  delete rest.weight;
  const text = show(rest);
  assert.ok(!text.includes("Body weight"), text);
  assert.ok(!text.includes("weigh-ins"), text);
  assert.ok(text.includes("Work put in"), text);
});

test("there is a way back to the tracker", () => {
  show(EMPTY_REPORT);
  assert.equal(document.querySelector("a")!.getAttribute("href"), "/athletes/a");
});
