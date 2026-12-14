"use client";

import { useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import type { PendingAthlete, PendingWins } from "@/lib/progressData";
import { api, ApiError, fetcher } from "@/lib/fetcher";

/** Improvements waiting for the coach: nothing goes out until he presses Send. */
export default function WinsToSend() {
  const { data, mutate } = useSWR<PendingWins>("/api/progress/wins", fetcher);
  if (!data?.athletes.length) return null;
  const capped = data.sentToday >= data.cap;
  return (
    <section className="card pad wins">
      <div className="sec-h">
        <h3>Wins to send</h3>
        <span className="sub">
          {data.athletes.length} athlete{data.athletes.length === 1 ? "" : "s"}
        </span>
      </div>
      {capped && (
        <p className="reminder-status warn">
          Today’s {data.cap} progress emails are used. The rest can go tomorrow.
        </p>
      )}
      {data.athletes.map((a) => (
        <AthleteWins key={a.athleteId} athlete={a} capped={capped} refresh={() => mutate()} />
      ))}
    </section>
  );
}

function AthleteWins({
  athlete,
  capped,
  refresh,
}: {
  athlete: PendingAthlete;
  capped: boolean;
  refresh: () => Promise<unknown>;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = athlete.name.trim().split(/\s+/)[0];

  const act = async (action: "send" | "skip" | "done", ids: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/progress/wins", "POST", { action, athleteId: athlete.athleteId, ids, note });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
    }
    await refresh().catch(() => {});
    setBusy(false);
  };
  const all = athlete.wins.map((w) => w.id);

  return (
    <div className="wins-athlete">
      <Link href={`/athletes/${athlete.athleteId}`} className="name-link">
        {athlete.name}
      </Link>
      <ul className="wins-list">
        {athlete.wins.map((w) => (
          <li key={w.id}>
            <span>{w.line}</span>
            <button
              className="btn sm ghost"
              disabled={busy}
              onClick={() => act("skip", [w.id])}
              aria-label={`Skip ${w.line} for ${athlete.name}`}
            >
              Skip
            </button>
          </li>
        ))}
      </ul>
      {athlete.canEmail ? (
        <div className="wins-actions">
          <input
            className="tin"
            placeholder="Add a line from you (optional)"
            aria-label={`Note to ${athlete.name}`}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button className="btn sm primary" disabled={busy || capped} onClick={() => act("send", all)}>
            Send to {first}
          </button>
        </div>
      ) : (
        <div className="wins-actions">
          <span className="reminder-note">No account yet. Tell them in person.</span>
          <button className="btn sm" disabled={busy} onClick={() => act("done", all)}>
            Done
          </button>
        </div>
      )}
      {error && (
        <p className="reminder-status warn" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
