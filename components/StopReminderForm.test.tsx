import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import StopReminderForm from "./StopReminderForm";

beforeEach(() => cleanup());

function mockFetch(status: number) {
  const calls: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: "That link isn't valid" }), { status });
  }) as typeof fetch;
  return calls;
}
const press = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Stop the daily reminder" }));
    await new Promise((r) => setTimeout(r, 20));
  });

test("nothing is sent until the button is pressed, then it confirms", async () => {
  const calls = mockFetch(200);
  render(<StopReminderForm token="a1.sig" />);
  assert.equal(calls.length, 0);
  await press();
  assert.deepEqual(calls, [{ url: "/api/reminders/stop", body: { token: "a1.sig" } }]);
  assert.ok(screen.queryByText(/won't get the daily reminder/i) !== null);
});

test("a failure is said out loud and the button stays", async () => {
  mockFetch(400);
  render(<StopReminderForm token="a1.sig" />);
  await press();
  assert.ok(screen.queryByRole("alert") !== null);
  assert.ok(screen.queryByRole("button", { name: "Stop the daily reminder" }) !== null);
});
