import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { useState } from "react";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import type { Draft } from "@/lib/draft";
import { TRACKERS } from "@/lib/velo";
import EntryForm from "./EntryForm";

/* ------------------------------------------------------------------ *
 * Typing a velocity over the limit
 *
 * A missed decimal makes 83.9 into 839. The box says so as it is typed. It
 * does not refuse the keystroke: refusing the 9 would leave 83 behind, which
 * looks like a real velocity and would be saved without anyone noticing.
 * ------------------------------------------------------------------ */

beforeEach(cleanup);

function Harness() {
  const [draft, setDraft] = useState<Draft>({ date: "2026-11-30", notes: "", throws: {}, editingId: null });
  return (
    <EntryForm
      cfg={TRACKERS.mound}
      trackerId="mound"
      sessions={[]}
      draft={draft}
      setDraft={setDraft}
      onSave={() => {}}
      onClear={() => {}}
      saving={false}
      readOnly={false}
    />
  );
}

const cells = () => Array.from(document.querySelectorAll<HTMLInputElement>("input[inputmode=decimal]"));
const type = (index: number, value: string) => fireEvent.change(cells()[index], { target: { value } });
const note = (text: string) => screen.queryByText(text);
const laneStat = () => document.querySelector(".lane-stat")!.textContent ?? "";

test("a box over 120 is marked and explained, and keeps what was typed", () => {
  render(<Harness />);
  type(1, "839");
  assert.equal(cells()[1].value, "839", "nothing is swallowed or rewritten");
  assert.equal(cells()[1].getAttribute("aria-invalid"), "true");
  assert.ok(note("839 is over 120 mph. Did you mean 83.9?") !== null);
});

test("120 and under is left alone, and correcting the number clears the mark", () => {
  render(<Harness />);
  type(1, "120");
  assert.ok(cells()[1].getAttribute("aria-invalid") === null);
  assert.ok(screen.queryByText(/over 120 mph/) === null);
  type(1, "839");
  type(1, "83.9");
  assert.ok(cells()[1].getAttribute("aria-invalid") === null);
  assert.ok(screen.queryByText(/over 120 mph/) === null);
});

test("an over-limit number is not counted as the lane's best or average", () => {
  render(<Harness />);
  type(1, "90");
  type(2, "839");
  assert.match(laneStat(), /max 90/);
  assert.match(laneStat(), /avg 90/);
  assert.ok(!laneStat().includes("839"));
});

test("the 80% box is checked too, since it is stored with the rest", () => {
  render(<Harness />);
  type(0, "800");
  assert.equal(cells()[0].getAttribute("aria-invalid"), "true");
});
