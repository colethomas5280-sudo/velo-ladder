"use client";

import { useState } from "react";
import useSWR from "swr";
import type { Monthly, MonthlyRun } from "@/lib/progressData";
import { api, ApiError, fetcher } from "@/lib/fetcher";

/** Last month's emails, each readable and skippable. Nothing sends by itself. */
export default function MonthlySummaries() {
  const { data, mutate } = useSWR<Monthly>("/api/progress/monthly", fetcher);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  if (!data || (!data.items.length && !result)) return null;

  const post = async <T,>(body: unknown): Promise<T | null> => {
    setBusy(true);
    setResult(null);
    let out: T | null = null;
    try {
      out = await api<T>("/api/progress/monthly", "POST", body);
    } catch (e) {
      setResult(e instanceof ApiError ? e.message : "Something went wrong");
    }
    await mutate().catch(() => {});
    setBusy(false);
    return out;
  };

  const sendAll = async () => {
    const run = await post<MonthlyRun>({
      action: "send",
      athleteIds: data.items.map((i) => i.athleteId),
    });
    if (!run) return;
    const parts = [`${run.sent} sent`];
    if (run.failed) parts.push(`${run.failed} failed`);
    if (run.waiting) parts.push(`${run.waiting} waiting for tomorrow (daily limit)`);
    setResult(parts.join(" · "));
  };

  return (
    <section className="card pad wins">
      <div className="sec-h">
        <h3>{data.label} summaries</h3>
        <span className="sub">{data.items.length} to send</span>
      </div>
      {data.sentToday >= data.cap && (
        <p className="reminder-status warn">
          Today’s {data.cap} progress emails are used. The rest can go tomorrow.
        </p>
      )}
      <ul className="wins-list">
        {data.items.map((i) => (
          <li key={i.athleteId}>
            <span>{i.name}</span>
            <span className="wins-actions">
              <button
                className="btn sm"
                aria-expanded={open === i.athleteId}
                aria-label={`Read ${i.name}’s summary`}
                onClick={() => setOpen(open === i.athleteId ? null : i.athleteId)}
              >
                Read
              </button>
              <button
                className="btn sm ghost"
                disabled={busy}
                aria-label={`Skip ${i.name}’s summary`}
                onClick={() => post({ action: "skip", athleteId: i.athleteId })}
              >
                Skip
              </button>
            </span>
            {open === i.athleteId && <pre className="mail-preview">{i.text}</pre>}
          </li>
        ))}
      </ul>
      {data.items.length > 0 && (
        <button className="btn primary" disabled={busy || data.sentToday >= data.cap} onClick={sendAll}>
          Send all
        </button>
      )}
      {result && (
        <p className="reminder-status" role="status">
          {result}
        </p>
      )}
    </section>
  );
}
