import "./testDom";
import { test, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

mock.module("next-auth/react", { exports: { signIn: async () => ({ error: null }) } } as Parameters<typeof mock.module>[1]);
const pushed: string[] = [];
mock.module("next/navigation", {
  exports: { useRouter: () => ({ push: (to: string) => pushed.push(to), refresh() {} }) },
} as Parameters<typeof mock.module>[1]);

let LoginForm: typeof import("./LoginForm").default;
before(async () => {
  LoginForm = (await import("./LoginForm")).default;
});
beforeEach(() => {
  cleanup();
  pushed.length = 0;
});

test("the login form links to the reset page", () => {
  render(<LoginForm />);
  const link = screen.getByRole("link", { name: /forgot password/i });
  assert.equal(link.getAttribute("href"), "/forgot-password");
});

async function signInFrom(ui: React.ReactElement) {
  render(ui);
  fireEvent.change(screen.getByPlaceholderText("you@email.com"), { target: { value: "p@x.test" } });
  fireEvent.change(screen.getByPlaceholderText("password"), { target: { value: "test-only" } });
  fireEvent.click(screen.getByRole("button", { name: /sign in/i }));
  await waitFor(() => assert.equal(pushed.length, 1));
}

test("signing in goes home by default", async () => {
  await signInFrom(<LoginForm />);
  assert.deepEqual(pushed, ["/"]);
});

test("signing in from the check-in link goes back to it", async () => {
  await signInFrom(<LoginForm next="/checkin?a=kid-2" />);
  assert.deepEqual(pushed, ["/checkin?a=kid-2"]);
});
