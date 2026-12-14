import "./testDom";
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, act } from "@testing-library/react";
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
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-16T12:00:00Z") });
});
afterEach(() => {
  cleanup();
  mock.timers.reset();
});

async function show(openCheckin: boolean, recovery: unknown[]) {
  render(
    withSwr(
      {
        "/api/me": { role: "athlete", athleteId: "a1" },
        "/api/athletes/a1": ATHLETE,
        "/api/athletes/a1/sessions": [],
        "/api/athletes/a1/recovery": recovery,
        "/api/athletes/a1/status": null,
      },
      <AthleteProfile athleteId="a1" openCheckin={openCheckin} />,
    ),
  );
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
}
const form = () => screen.queryByRole("dialog");

test("arriving from the email opens today's check-in", async () => {
  await show(true, []);
  assert.ok(form() !== null);
  assert.ok(form()!.textContent!.includes("Recovery check-in"));
});

test("already logged today: the Recovery tab, no form", async () => {
  await show(true, [ENTRY]);
  assert.ok(form() === null);
  assert.ok(screen.queryByRole("heading", { name: "Recovery" }) !== null);
});

test("a normal visit opens nothing", async () => {
  await show(false, []);
  assert.ok(form() === null);
  assert.ok(screen.queryByRole("heading", { name: "Recovery" }) === null);
});
