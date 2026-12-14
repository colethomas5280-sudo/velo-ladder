import "./testDom";
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { useEffect } from "react";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";
import { useSWRConfig, type ScopedMutator } from "swr";
import type { Athlete } from "@/lib/types";
import { withSwr } from "./testSwr";
import AthleteProfile from "./AthleteProfile";

(globalThis as Record<string, unknown>).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
window.matchMedia ??= (() => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof window.matchMedia;

const ATHLETE = {
  id: "a1", name: "Jake Bell", hand: "R", inviteEmail: null,
  hasPassword: true, hasInvite: false, birthDate: null, dailyReminder: true,
} as unknown as Athlete;
const ENTRY = {
  id: "r1", athleteId: "a1", date: "2026-10-16", sleepDuration: null, sleepQuality: null,
  soreness: 4, energy: null, stress: null, mood: null, diet: null, restingHr: null,
  hrv: null, armReadiness: null, bodyWeight: null, notes: "",
};

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/athletes/a1");
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-16T12:00:00Z") });
});
afterEach(() => {
  cleanup();
  mock.timers.reset();
});

const RECOVERY = "/api/athletes/a1/recovery";
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

/** The address the reminder link lands on. */
const followLink = () => window.history.replaceState(null, "", "/athletes/a1?checkin=1");

let mutate: ScopedMutator;
function GrabMutate() {
  const config = useSWRConfig();
  useEffect(() => {
    mutate = config.mutate;
  }, [config]);
  return null;
}

/** Leave `recovery` out for check-ins that are still loading. */
async function show(openCheckin: boolean, recovery?: unknown[]) {
  render(
    withSwr(
      {
        "/api/me": { role: "athlete", athleteId: "a1" },
        "/api/athletes/a1": ATHLETE,
        "/api/athletes/a1/sessions": [],
        ...(recovery && { [RECOVERY]: recovery }),
        "/api/athletes/a1/status": null,
      },
      <>
        <GrabMutate />
        <AthleteProfile athleteId="a1" openCheckin={openCheckin} />
      </>,
    ),
  );
  await tick();
}
async function checkinsArrive(recovery: unknown[]) {
  await act(async () => void (await mutate(RECOVERY, recovery, { revalidate: false })));
  await tick();
}
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const form = () => screen.queryByRole("dialog");
const dialogs = () => screen.queryAllByRole("dialog").length;

test("arriving from the email opens today's check-in", async () => {
  followLink();
  await show(true, []);
  assert.ok(form() !== null);
  assert.ok(form()!.textContent!.includes("Recovery check-in"));
  assert.equal(window.location.search, "");
});

test("already logged today: the Recovery tab, no form", async () => {
  followLink();
  await show(true, [ENTRY]);
  assert.ok(form() === null);
  assert.ok(screen.queryByRole("heading", { name: "Recovery" }) !== null);
  assert.equal(window.location.search, "");
});

test("a normal visit opens nothing", async () => {
  await show(false, []);
  assert.ok(form() === null);
  assert.ok(screen.queryByRole("heading", { name: "Recovery" }) === null);
});

test("closed once, it stays closed on a remount with the same props", async () => {
  followLink();
  await show(true, []);
  await press("Close");
  assert.ok(form() === null);
  cleanup();
  await show(true, []);
  assert.ok(form() === null);
});

test("nothing opens until the check-ins have loaded", async () => {
  followLink();
  await show(true);
  assert.ok(form() === null);
  assert.equal(window.location.search, "?checkin=1");
  await checkinsArrive([]);
  assert.equal(dialogs(), 1);
});

for (const button of ["+ Log today's recovery", "+ Log Recovery"]) {
  test(`"${button}" then close before loading: not opened again`, async () => {
    followLink();
    await show(true);
    await press(button);
    await press("Close");
    await checkinsArrive([]);
    assert.ok(form() === null);
  });

  test(`"${button}" left open while loading: still one form`, async () => {
    followLink();
    await show(true);
    await press(button);
    await checkinsArrive([]);
    assert.equal(dialogs(), 1);
  });
}
