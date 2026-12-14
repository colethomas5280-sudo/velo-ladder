import { test } from "node:test";
import assert from "node:assert/strict";
import { monthlyEmailContent, sendWinsEmail, winsEmailContent } from "@/lib/email";

const url = "https://velo.test/athletes/a1/progress";

test("the wins email: first name, the coach's line on top, each win, one link", () => {
  const e = winsEmailContent("Sam One", {
    note: "Proud of you.\nKeep going <3",
    lines: ["5 oz mound top speed: 84.2 to 86.0, up 1.8 mph (2.1%)", "Body weight up 5 lb: 150.0 to 155.0 lb"],
    url,
  });
  assert.equal(e.subject, "You're making progress");
  assert.ok(e.text.startsWith("Hi Sam,\n\nProud of you.\nKeep going <3\n\nHere's what you've improved:"), e.text);
  assert.ok(e.text.includes("- 5 oz mound top speed"), e.text);
  assert.ok(e.text.includes(url) && e.text.endsWith("Coach Cole\nFAST Performance, Denver"));
  assert.ok(e.html.includes("Proud of you.<br>Keep going &lt;3"), e.html);
  assert.equal(e.html.split("<li>").length - 1, 2);
  assert.ok(!e.text.includes("One"), "first name only");
});

test("no note leaves no gap", () => {
  const e = winsEmailContent("Sam One", { note: "  ", lines: ["x"], url });
  assert.ok(e.text.startsWith("Hi Sam,\n\nHere's what you've improved:"), e.text);
});

test("the monthly email counts the work and leaves the wins out when there are none", () => {
  const e = monthlyEmailContent("Sam One", { month: "December", wins: [], sessions: 1, checkins: 12, url });
  assert.equal(e.subject, "Your December in Velo Ladder");
  assert.ok(e.text.includes("- 1 session logged\n- 12 check-ins logged"), e.text);
  assert.ok(!e.text.includes("Your wins"), e.text);
  assert.ok(!e.html.includes("Your wins"));
  const w = monthlyEmailContent("Sam One", { month: "December", wins: ["Sway"], sessions: 0, checkins: 1, url });
  assert.ok(w.text.includes("Your wins:\n- Sway"), w.text);
});

test("a send that hangs is given up on", async () => {
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_FROM = "Velo Ladder <invites@example.test>";
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    signal = init?.signal;
    return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
  }) as typeof fetch;
  await sendWinsEmail("sam@r.test", "Sam One", { note: "", lines: ["x"], url });
  assert.ok(signal instanceof AbortSignal);
});
