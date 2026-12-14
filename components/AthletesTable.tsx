"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import type { AthleteOverview, Hand } from "@/lib/types";
import { fetcher, api, ApiError } from "@/lib/fetcher";
import { LEVELS } from "@/lib/leaderboard";
import { EMPTY, fmtDate } from "@/lib/velo";
import GroupSession from "./GroupSession";
import InviteAthleteModal from "./InviteAthleteModal";
import { emailInviteOutcome, type InviteReply } from "@/lib/inviteOutcome";
import TextInvite, { type InviteTarget } from "./TextInvite";

export default function AthletesTable() {
  const { data, mutate, isLoading } = useSWR<AthleteOverview[]>(
    "/api/athletes/overview",
    fetcher,
  );
  const rows = useMemo(() => data ?? [], [data]);

  const [q, setQ] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<string | null>(null);
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [resetPw, setResetPw] = useState("");
  const [sessionIds, setSessionIds] = useState<string[] | null>(null);
  const [inviting, setInviting] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [textFor, setTextFor] = useState<InviteTarget | null>(null);
  // Rows with a reminder save in flight: a second one could land out of order.
  const [saving, setSaving] = useState<Set<string>>(new Set());
  // Whether automated texting is wired up, so the menu can say which it is.
  const { data: smsCfg } = useSWR<{ configured: boolean }>("/api/sms", fetcher);
  const smsOn = smsCfg?.configured === true;
  // Same for email, which is the default way an invite goes out.
  const { data: emailCfg } = useSWR<{ configured: boolean }>("/api/email", fetcher);
  const emailOn = emailCfg?.configured === true;

  const show = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2600);
  };
  const errMsg = (e: unknown) =>
    show(e instanceof ApiError ? e.message : "Something went wrong");

  const filtered = rows.filter((a) =>
    (a.name + " " + (a.inviteEmail ?? "")).toLowerCase().includes(q.toLowerCase()),
  );

  const patch = async (id: string, body: Record<string, unknown>) => {
    try {
      await api(`/api/athletes/${id}`, "PATCH", body);
      await mutate();
      return true;
    } catch (e) {
      errMsg(e);
      return false;
    }
  };

  /** Changes one row here and now, without reading the list again. */
  const put = (id: string, change: Partial<AthleteOverview>) =>
    mutate(
      (current) =>
        (current ?? rows).map((r) => (r.id === id ? { ...r, ...change } : r)),
      { revalidate: false },
    );

  const whileSaving = async (id: string, save: () => Promise<void>) => {
    setSaving((s) => new Set(s).add(id));
    try {
      await save();
    } finally {
      setSaving((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
    }
  };

  // Shown at once, then re-read: a failed save puts the box back.
  const setSwitch = (
    a: AthleteOverview,
    key: "dailyReminder" | "celebrateWeightGain",
    on: boolean,
  ) =>
    whileSaving(a.id, async () => {
      put(a.id, { [key]: on });
      // Undone by hand too: with no connection the re-read fails as well.
      if (!(await patch(a.id, { [key]: on }))) await put(a.id, { [key]: !on });
      await mutate();
    });

  // Not shown until it is saved. Set by hand after, in case the re-read failed.
  const turnEmailsOn = (a: AthleteOverview) =>
    whileSaving(a.id, async () => {
      if (await patch(a.id, { reminderOptOut: false }))
        await put(a.id, { reminderOptOut: false });
      else await mutate();
    });

  const archive = async (a: AthleteOverview) => {
    if (
      !confirm(
        `Remove ${a.name} from the active roster?\n\n` +
          `Their sessions are kept, and any leaderboard records they set stay ` +
          `on the boards under their name. Every athlete in the facility still ` +
          `sees them there. Taking them off the leaderboard needs a full delete, ` +
          `not this.`,
      )
    )
      return;
    try {
      await api(`/api/athletes/${a.id}`, "DELETE");
      await mutate();
      setChecked((s) => {
        const n = new Set(s);
        n.delete(a.id);
        return n;
      });
      show(`Removed ${a.name}`);
    } catch (e) {
      errMsg(e);
    }
  };

  /**
   * Issue a fresh single-use link and put it on the clipboard. Each click
   * mints a new token, which also revokes any link already sent out.
   */
  const invite = async (a: AthleteOverview) => {
    if (!a.inviteEmail) {
      show("Add a login email for this athlete first");
      return;
    }
    setInviting(a.id);
    try {
      const res = await api<{ url: string; expiresInDays: number }>(
        `/api/athletes/${a.id}/invite`,
        "POST",
      );
      let copied = false;
      try {
        await navigator.clipboard.writeText(res.url);
        copied = true;
      } catch {
        /* clipboard blocked — fall back to showing the link */
      }
      await mutate();
      if (copied)
        show(`Invite link copied. Good for ${res.expiresInDays} days`);
      else window.prompt("Copy this invite link and send it:", res.url);
    } catch (e) {
      errMsg(e);
    } finally {
      setInviting(null);
    }
  };

  /**
   * Email the athlete a fresh invite at their stored login email. A failed
   * send falls back to copying the link, so the coach is never left empty
   * handed. Each click mints a new token, revoking any link already sent.
   */
  const emailInvite = async (a: AthleteOverview) => {
    if (!a.inviteEmail) {
      show("Add a login email for this athlete first");
      return;
    }
    setInviting(a.id);
    try {
      const res = await api<InviteReply>(
        `/api/athletes/${a.id}/invite`,
        "POST",
        { channel: "email" },
      );
      const outcome = emailInviteOutcome(res);
      let copied = !outcome.copyLink;
      if (outcome.copyLink) {
        try {
          await navigator.clipboard.writeText(res.url);
          copied = true;
        } catch {
          /* clipboard blocked — fall back to showing the link */
        }
      }
      await mutate();
      if (copied) show(outcome.message);
      else window.prompt("Copy this invite link and send it:", res.url);
    } catch (e) {
      errMsg(e);
    } finally {
      setInviting(null);
    }
  };

  const toggle = (id: string) =>
    setChecked((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const startSession = () => {
    const ids = rows.filter((a) => checked.has(a.id)).map((a) => a.id);
    if (ids.length < 1) return;
    setSessionIds(ids);
  };

  return (
    <div className="athletes-page">
      <div className="sec-h">
        <h3>Athletes</h3>
        <div className="sec-actions">
          <input
            className="tin"
            placeholder="Search name or email…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button className="btn primary" onClick={() => setInviteOpen(true)}>
            + Invite athlete
          </button>
        </div>
      </div>

      <div className="card" style={{ overflow: "hidden" }}>
        <div className="scroll-x">
          <table className="roster-table">
            <thead>
              <tr>
                <th style={{ width: 34 }} />
                <th>Name</th>
                <th>Login email</th>
                <th>Hand</th>
                <th>Level</th>
                <th>Date of birth</th>
                <th>Access</th>
                <th>Daily reminder</th>
                <th>Celebrate weight gain</th>
                <th>Last session</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {isLoading && (
                <tr>
                  <td colSpan={11} style={{ color: "var(--ink-dim)" }}>
                    Loading…
                  </td>
                </tr>
              )}
              {filtered.map((a) => (
                <tr key={a.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={checked.has(a.id)}
                      onChange={() => toggle(a.id)}
                      aria-label={`Select ${a.name}`}
                    />
                  </td>
                  <td className="cell-name">
                    <Link href={`/athletes/${a.id}`} className="name-link">
                      {a.name}
                    </Link>
                    {a.missing > 0 && (
                      <span className="pf-missing" title="Profile fields still blank">
                        {a.missing} missing
                      </span>
                    )}
                  </td>
                  <td className="cell-edit">
                    <input
                      className="tin"
                      type="email"
                      defaultValue={a.inviteEmail ?? ""}
                      onBlur={(e) => {
                        const v = e.target.value.trim().toLowerCase();
                        if (v !== (a.inviteEmail ?? ""))
                          patch(a.id, { inviteEmail: v || null });
                      }}
                    />
                  </td>
                  <td>
                    <select
                      className="roster-field hand"
                      value={a.hand}
                      onChange={(e) =>
                        patch(a.id, { hand: e.target.value as Hand })
                      }
                    >
                      <option value="">–</option>
                      <option value="R">R</option>
                      <option value="L">L</option>
                    </select>
                  </td>
                  <td>
                    <select
                      className="roster-field"
                      aria-label={`${a.name} level`}
                      value={a.level ?? ""}
                      onChange={(e) =>
                        patch(a.id, { level: e.target.value || null })
                      }
                    >
                      <option value="">–</option>
                      {LEVELS.map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      className="roster-field"
                      type="date"
                      aria-label={`${a.name} date of birth`}
                      value={a.birthDate ?? ""}
                      onChange={(e) =>
                        patch(a.id, { birthDate: e.target.value || null })
                      }
                    />
                  </td>
                  <td className="cell-access">
                    {resetFor === a.id ? (
                      <span style={{ display: "inline-flex", gap: 6 }}>
                        <input
                          className="tin"
                          autoFocus
                          placeholder="new pw (6+)"
                          value={resetPw}
                          onChange={(e) => setResetPw(e.target.value)}
                          style={{ width: 120 }}
                        />
                        <button
                          className="btn sm primary"
                          disabled={resetPw.length < 6}
                          onClick={async () => {
                            await patch(a.id, { password: resetPw });
                            setResetFor(null);
                            setResetPw("");
                            show("Password set");
                          }}
                        >
                          Save
                        </button>
                      </span>
                    ) : (
                      <select
                        className="roster-field access-select"
                        value=""
                        disabled={inviting === a.id}
                        aria-label={`${a.name} access actions`}
                        onChange={(e) => {
                          const action = e.target.value;
                          if (action === "invite") invite(a);
                          else if (action === "email") emailInvite(a);
                          else if (action === "text")
                            setTextFor({
                              id: a.id,
                              name: a.name,
                              phone: a.phone,
                              guardianPhone: a.guardianPhone,
                              level: a.level,
                            });
                          else if (action === "password") {
                            setResetFor(a.id);
                            setResetPw("");
                          }
                        }}
                      >
                        <option value="" disabled>
                          {inviting === a.id
                            ? "…"
                            : a.hasPassword
                              ? "● active"
                              : a.hasInvite
                                ? "invite sent"
                                : "set password"}
                        </option>
                        {emailOn && (
                          <option value="email">Email invite</option>
                        )}
                        <option value="text">
                          {smsOn ? "Text invite" : "Text invite (opens Messages)"}
                        </option>
                        <option value="invite">
                          {a.hasPassword
                            ? "New invite"
                            : a.hasInvite
                              ? "Copy invite again"
                              : "Copy invite link"}
                        </option>
                        <option value="password">
                          {a.hasPassword ? "Reset password" : "Set password"}
                        </option>
                      </select>
                    )}
                  </td>
                  <td className="cell-reminder">
                    <input
                      type="checkbox"
                      checked={a.dailyReminder}
                      disabled={saving.has(a.id)}
                      onChange={(e) => setSwitch(a, "dailyReminder", e.target.checked)}
                      aria-label={`${a.name} daily reminder`}
                    />
                    {!a.inviteEmail ? (
                      <span className="reminder-note">no email</span>
                    ) : !a.hasPassword ? (
                      <span className="reminder-note">after sign-up</span>
                    ) : null}
                    {a.dailyReminder && a.reminderOptOut && (
                      <>
                        <span className="reminder-note">stopped emails</span>
                        <button
                          className="btn sm"
                          disabled={saving.has(a.id)}
                          onClick={() => turnEmailsOn(a)}
                          aria-label={`Turn emails back on for ${a.name}`}
                        >
                          Turn emails back on
                        </button>
                      </>
                    )}
                  </td>
                  <td className="cell-reminder">
                    <input
                      type="checkbox"
                      checked={a.celebrateWeightGain}
                      disabled={saving.has(a.id)}
                      onChange={(e) => setSwitch(a, "celebrateWeightGain", e.target.checked)}
                      aria-label={`${a.name} celebrate weight gain`}
                    />
                  </td>
                  <td className="mono">
                    {a.lastDate ? fmtDate(a.lastDate) : EMPTY}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <button
                      className="btn sm danger icon-btn"
                      onClick={() => archive(a)}
                      aria-label={`Remove ${a.name}`}
                      title={`Remove ${a.name}`}
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        <line x1="10" y1="11" x2="10" y2="17" />
                        <line x1="14" y1="11" x2="14" y2="17" />
                      </svg>
                    </button>
                  </td>
                </tr>
              ))}
              {!isLoading && filtered.length === 0 && (
                <tr>
                  <td colSpan={11} style={{ color: "var(--ink-dim)" }}>
                    No athletes match.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

      </div>

      {checked.size > 0 && (
        <div className="select-bar">
          <span>
            {checked.size} selected
            <button
              className="btn sm ghost"
              onClick={() => setChecked(new Set())}
              style={{ marginLeft: 10 }}
            >
              clear
            </button>
          </span>
          <button className="btn primary" onClick={startSession}>
            Log a session for {checked.size} →
          </button>
        </div>
      )}

      {textFor && (
        <TextInvite
          athlete={textFor}
          smsConfigured={smsOn}
          onClose={() => setTextFor(null)}
          onSent={() => mutate()}
        />
      )}

      {inviteOpen && (
        <InviteAthleteModal
          emailConfigured={emailOn}
          onClose={() => setInviteOpen(false)}
          onCreated={() => mutate()}
        />
      )}

      {sessionIds && (
        <GroupSession
          people={rows.map((a) => ({ id: a.id, name: a.name }))}
          ids={sessionIds}
          onSaved={() => mutate()}
          onClose={() => {
            setSessionIds(null);
            setChecked(new Set());
            mutate();
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
