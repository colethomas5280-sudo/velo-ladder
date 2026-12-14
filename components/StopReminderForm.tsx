"use client";

import { useState } from "react";
import { api, ApiError } from "@/lib/fetcher";

export default function StopReminderForm({ token }: { token: string }) {
  const [state, setState] = useState<"ask" | "busy" | "done">("ask");
  const [err, setErr] = useState<string | null>(null);

  async function stop() {
    setState("busy");
    setErr(null);
    try {
      await api("/api/reminders/stop", "POST", { token });
      setState("done");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't do that. Check your connection and try again.");
      setState("ask");
    }
  }

  if (state === "done")
    return (
      <div className="card pad login-card">
        <h3>Done</h3>
        <p>You won&apos;t get the daily reminder any more. Your coach can turn it back on.</p>
      </div>
    );

  return (
    <div className="card pad login-card">
      <h3>Stop the daily check-in reminder?</h3>
      {err && (
        <p className="form-error" role="alert">
          {err}
        </p>
      )}
      <button className="btn primary" onClick={stop} disabled={state === "busy"}>
        Stop the daily reminder
      </button>
    </div>
  );
}
