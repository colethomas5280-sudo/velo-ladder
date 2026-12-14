import "./testDom";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { SWRConfig } from "swr";
import { withSwr } from "./testSwr";
import AthletesTable from "./AthletesTable";

const row = (over: { id: string } & Record<string, unknown>) => ({
  hand: "R", level: null, birthDate: null, phone: null, guardianPhone: null,
  mound: 0, pulldown: 0, lastDate: null, missing: 0, hasInvite: false, dailyReminder: false, reminderOptOut: false, celebrateWeightGain: true, ...over,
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

/** A roster whose PATCH waits until the test lets it through. */
function held(status: number) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let rows = ROWS;
  const json = (body: unknown, code = 200) =>
    new Response(JSON.stringify(body), { status: code, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    if (init?.method !== "PATCH") return json(rows);
    await gate;
    if (status !== 200) return json({ error: "no" }, status);
    const body = JSON.parse(String(init.body));
    rows = rows.map((r) => (String(input).endsWith(`/${r.id}`) ? { ...r, ...body } : r));
    return json({});
  }) as typeof fetch;
  render(
    withSwr(
      { "/api/athletes/overview": ROWS, "/api/sms": { configured: false }, "/api/email": { configured: true } },
      <AthletesTable />,
    ),
  );
  return async () => {
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 30));
    });
  };
}

for (const [what, status, ends] of [["saves", 200, true], ["fails", 500, false]] as const) {
  test(`a row's box is disabled until its save ${what}, and only that row's`, async () => {
    const release = held(status);
    await act(async () => {
      fireEvent.click(box("Sam One"));
    });
    assert.equal(box("Sam One").disabled, true);
    assert.equal(box("Sam One").checked, true, "shown at once");
    assert.equal(box("Pat Two").disabled, false);
    await release();
    assert.equal(box("Sam One").disabled, false);
    assert.equal(box("Sam One").checked, ends);
    cleanup();
  });
}

/* The athlete used the stop link. */

const STOPPED = [
  row({ id: "a", name: "Sam One", inviteEmail: "a@x.test", hasPassword: true, dailyReminder: true, reminderOptOut: true }),
  row({ id: "b", name: "Pat Two", inviteEmail: "b@x.test", hasPassword: true, reminderOptOut: true }),
  row({ id: "c", name: "Lee Three", inviteEmail: "c@x.test", hasPassword: true, dailyReminder: true }),
];
const back = (name: string) =>
  screen.queryByRole("button", { name: `Turn emails back on for ${name}` }) as HTMLButtonElement | null;
const cellText = (name: string) => box(name).closest("td")!.textContent!;

/** PATCH waits for `release`; `status` answers it, and `reread: false` then loses every GET. */
function stopped({ status = 200, reread = true } = {}) {
  const calls: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let rows = STOPPED;
  let patched = false;
  const json = (body: unknown, code = 200) =>
    new Response(JSON.stringify(body), { status: code, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    if (init?.method !== "PATCH") {
      if (patched && !reread) throw new TypeError("offline");
      return json(rows);
    }
    const body = JSON.parse(String(init.body));
    calls.push(body);
    await gate;
    patched = true;
    if (status !== 200) return json({ error: "no" }, status);
    rows = rows.map((r) => (String(input).endsWith(`/${r.id}`) ? { ...r, ...body } : r));
    return json({});
  }) as typeof fetch;
  render(
    <SWRConfig value={{ shouldRetryOnError: false }}>
      {withSwr(
        { "/api/athletes/overview": STOPPED, "/api/sms": { configured: false }, "/api/email": { configured: true } },
        <AthletesTable />,
      )}
    </SWRConfig>,
  );
  const settle = async () => {
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 30));
    });
  };
  return { calls, settle };
}
const click = async (el: HTMLElement) => {
  await act(async () => {
    fireEvent.click(el);
  });
};

test("only a switched-on athlete who stopped the emails says so and offers the way back", () => {
  stopped();
  assert.ok(cellText("Sam One").includes("stopped emails"));
  assert.equal(back("Sam One")!.textContent, "Turn emails back on");
  for (const name of ["Pat Two", "Lee Three"]) {
    assert.ok(!cellText(name).includes("stopped emails"), name);
    assert.equal(back(name), null, name);
  }
  cleanup();
});

test("Turn emails back on sends false, and is disabled until it is saved", async () => {
  const { calls, settle } = stopped();
  await click(back("Sam One")!);
  assert.equal(back("Sam One")!.disabled, true);
  assert.equal(box("Sam One").disabled, true, "one save at a time in a row");
  assert.ok(cellText("Sam One").includes("stopped emails"), "not claimed before it is saved");
  await settle();
  assert.deepEqual(calls, [{ reminderOptOut: false }]);
  assert.equal(back("Sam One"), null);
  assert.equal(box("Sam One").disabled, false);
  assert.equal(box("Sam One").checked, true);
  cleanup();
});

test("a failed save leaves the athlete shown as stopped, with the button ready again", async () => {
  const { settle } = stopped({ status: 500 });
  await click(back("Sam One")!);
  await settle();
  assert.equal(back("Sam One")!.disabled, false);
  assert.ok(cellText("Sam One").includes("stopped emails"));
  cleanup();
});

test("a saved opt-in shows as saved even if the list cannot be read again", async () => {
  const { settle } = stopped({ reread: false });
  await click(back("Sam One")!);
  await settle();
  assert.equal(back("Sam One"), null);
  cleanup();
});

test("unticking and ticking the switch again still shows the athlete as stopped", async () => {
  const { calls, settle } = stopped();
  await click(box("Sam One"));
  await settle();
  assert.equal(back("Sam One"), null, "nothing to lift while switched off");
  await click(box("Sam One"));
  await settle();
  assert.ok(back("Sam One"));
  assert.deepEqual(calls, [{ dailyReminder: false }, { dailyReminder: true }]);
  cleanup();
});

test("celebrate weight gain starts ticked, and unticking it saves", async () => {
  const calls = show();
  const gain = () => screen.getByRole("checkbox", { name: "Sam One celebrate weight gain" }) as HTMLInputElement;
  assert.equal(gain().checked, true);
  await act(async () => {
    fireEvent.click(gain());
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.deepEqual(calls, [{ url: "/api/athletes/a", body: { celebrateWeightGain: false } }]);
  assert.equal(gain().checked, false);
  assert.equal(box("Sam One").checked, false, "the reminder switch is left alone");
  cleanup();
});
