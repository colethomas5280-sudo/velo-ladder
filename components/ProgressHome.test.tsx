import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { withSwr } from "./testSwr";
import WinsToSend from "./WinsToSend";
import MonthlySummaries from "./MonthlySummaries";

beforeEach(() => cleanup());

const WINS = {
  sentToday: 0,
  cap: 25,
  athletes: [
    { athleteId: "a", name: "Sam One", canEmail: true, wins: [
      { id: "w1", line: "5 oz mound top speed: 84.0 to 86.0", date: "2027-01-05" },
      { id: "w2", line: "Body weight up 5 lb", date: "2027-01-17" },
    ] },
    { athleteId: "b", name: "Pat Two", canEmail: false, wins: [{ id: "w3", line: "Sway", date: "2027-01-05" }] },
  ],
};
const MONTHLY = {
  month: "2027-01", label: "January", sentToday: 0, cap: 25,
  items: [{ athleteId: "a", name: "Sam One", text: "Hi Sam,\n\nHere's your January:" }],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Records each POST; every GET answers with `after`. */
function stub(after: unknown, answer: () => Response = () => json({ ok: true })) {
  const calls: unknown[] = [];
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (init?.method !== "POST") return json(after);
    calls.push(JSON.parse(String(init.body)));
    return answer();
  }) as typeof fetch;
  return calls;
}
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await new Promise((r) => setTimeout(r, 30));
  });
};
const showWins = (data: unknown = WINS) => render(withSwr({ "/api/progress/wins": data }, <WinsToSend />));

test("send posts the wins on screen with the note", async () => {
  const calls = stub(WINS);
  showWins();
  fireEvent.change(screen.getByRole("textbox", { name: "Note to Sam One" }), { target: { value: "Nice." } });
  await click("Send to Sam");
  assert.deepEqual(calls, [{ action: "send", athleteId: "a", ids: ["w1", "w2"], note: "Nice." }]);
});

test("skip takes one win, and Done is offered where there is no account", async () => {
  const calls = stub(WINS);
  showWins();
  await click("Skip Body weight up 5 lb for Sam One");
  await click("Done");
  assert.deepEqual(calls, [
    { action: "skip", athleteId: "a", ids: ["w2"], note: "" },
    { action: "done", athleteId: "b", ids: ["w3"], note: "" },
  ]);
  assert.ok(document.body.textContent!.includes("Tell them in person"));
  assert.equal(screen.queryByRole("button", { name: "Send to Pat" }), null);
});

test("a refusal is shown in the server's words", async () => {
  stub(WINS, () => json({ error: "The email didn't go. The wins are still here." }, 409));
  showWins();
  await click("Send to Sam");
  assert.equal(screen.getByRole("alert").textContent, "The email didn't go. The wins are still here.");
});

test("at the daily limit Send is off and the card says why", () => {
  showWins({ ...WINS, sentToday: 25 });
  assert.equal((screen.getByRole("button", { name: "Send to Sam" }) as HTMLButtonElement).disabled, true);
  assert.ok(document.body.textContent!.includes("progress emails are used"));
});

test("nothing waiting shows nothing", () => {
  showWins({ athletes: [], sentToday: 0, cap: 25 });
  render(withSwr({ "/api/progress/monthly": { ...MONTHLY, items: [] } }, <MonthlySummaries />));
  assert.equal(document.body.textContent, "");
});

test("a summary can be read, and Send all says what happened", async () => {
  const calls = stub({ ...MONTHLY, items: [] }, () => json({ configured: true, sent: 1, failed: 0, waiting: 2 }));
  render(withSwr({ "/api/progress/monthly": MONTHLY }, <MonthlySummaries />));
  await click("Read Sam One’s summary");
  assert.ok(document.querySelector(".mail-preview")!.textContent!.startsWith("Hi Sam,"));
  await click("Send all");
  assert.deepEqual(calls, [{ action: "send", athleteIds: ["a"] }]);
  assert.equal(screen.getByRole("status").textContent, "1 sent · 2 waiting for tomorrow (daily limit)");
  cleanup();
});
