import "./testDom";
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { withSwr } from "./testSwr";
import GroupSession from "./GroupSession";

/* ------------------------------------------------------------------ *
 * Two athletes with the same first name in one group session
 *
 * The tabs, the heading above the form and the "Save ... only" button all use
 * the full name, so the coach can never log Jake Bell's throws on Jake Smith.
 * ------------------------------------------------------------------ */

const PEOPLE = [
  { id: "j1", name: "Jake Bell" },
  { id: "j2", name: "Jake Smith" },
  { id: "c", name: "Cooper Hale" },
];

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-16T12:00:00Z") });
});
afterEach(() => {
  cleanup();
  mock.restoreAll();
  mock.timers.reset();
});

function open(ids = ["j1", "j2", "c"]) {
  const fixtures: Record<string, unknown> = {};
  for (const p of PEOPLE) fixtures[`/api/athletes/${p.id}/sessions`] = [];
  return render(withSwr(fixtures, <GroupSession people={PEOPLE} ids={ids} onClose={() => {}} />));
}
const tabs = () => Array.from(document.querySelectorAll<HTMLElement>(".atab"));
const heading = () => document.querySelector(".group-test-name")?.textContent ?? null;

test("tabs carry each athlete's full name, so two Jakes can be told apart", () => {
  open();
  assert.deepEqual(
    tabs().map((t) => t.textContent),
    ["Jake Bell", "Jake Smith", "Cooper Hale"],
  );
});

test("the active athlete's full name is shown above the form and follows the tab", () => {
  open();
  assert.equal(heading(), "Jake Bell");
  fireEvent.click(tabs()[1]);
  assert.equal(heading(), "Jake Smith");
});

test("the one-athlete save button names the athlete in full", () => {
  open();
  fireEvent.click(tabs()[1]);
  assert.ok(screen.queryByRole("button", { name: "Save Jake Smith only" }) !== null);
  assert.ok(screen.queryByRole("button", { name: "Save Jake only" }) === null);
});
