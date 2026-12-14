import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { SWRConfig } from "swr";
import { withSwr } from "./testSwr";
import AthletesTable from "./AthletesTable";

const row = (over: { id: string } & Record<string, unknown>) => ({
  hand: "R", level: null, birthDate: null, phone: null, guardianPhone: null,
  mound: 0, pulldown: 0, lastDate: null, missing: 0, hasInvite: false, dailyReminder: false, ...over,
});
const ROWS = [
  row({ id: "a", name: "Sam One", inviteEmail: "a@x.test", hasPassword: true }),
  row({ id: "b", name: "Pat Two", inviteEmail: "b@x.test", hasPassword: false }),
  row({ id: "c", name: "Lee Three", inviteEmail: null, hasPassword: false }),
];

beforeEach(() => cleanup());

function show() {
  const calls: { url: string; body: unknown }[] = [];
  let rows = ROWS;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      calls.push({ url: String(input), body });
      rows = rows.map((r) => (String(input).endsWith(`/${r.id}`) ? { ...r, ...body } : r));
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(rows), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  render(
    withSwr(
      { "/api/athletes/overview": ROWS, "/api/sms": { configured: false }, "/api/email": { configured: true } },
      <AthletesTable />,
    ),
  );
  return calls;
}
const box = (name: string) =>
  screen.getByRole("checkbox", { name: `${name} daily reminder` }) as HTMLInputElement;

test("ticking the box saves the switch and stays ticked", async () => {
  const calls = show();
  assert.equal(box("Sam One").checked, false);
  await act(async () => {
    fireEvent.click(box("Sam One"));
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.deepEqual(calls, [{ url: "/api/athletes/a", body: { dailyReminder: true } }]);
  assert.equal(box("Sam One").checked, true);
});

test("it says when nothing can send yet", () => {
  show();
  const cell = (name: string) => box(name).closest("td")!.textContent!;
  assert.equal(cell("Sam One"), "");
  assert.ok(cell("Pat Two").includes("after sign-up"));
  assert.ok(cell("Lee Three").includes("no email"));
});

// With no connection the re-read fails too, so it cannot be what unticks the box.
test("the box goes back when the save and the re-read both fail", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("offline");
  }) as typeof fetch;
  render(
    // No retries: SWR's retry timers would keep the test process alive.
    <SWRConfig value={{ shouldRetryOnError: false }}>
      {withSwr(
        { "/api/athletes/overview": ROWS, "/api/sms": { configured: false }, "/api/email": { configured: true } },
        <AthletesTable />,
      )}
    </SWRConfig>,
  );
  await act(async () => {
    fireEvent.click(box("Sam One"));
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.equal(box("Sam One").checked, false);
  // Unmounted so the toast's own timer cannot fire into a finished test.
  cleanup();
});
