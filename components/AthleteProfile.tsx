"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import type {
  Athlete,
  TrainingSession,
  TrackerId,
  RecoveryEntry,
} from "@/lib/types";
import {
  TRACKERS,
  TRACKER_IDS,
  gid,
  todayISO,
  throwsFromDraft,
  limitError,
  overLimit,
  sessionsToCsv,
  BOX_INDEXES,
} from "@/lib/velo";
import { fetcher, api, ApiError } from "@/lib/fetcher";
import {
  type Draft,
  emptyDraft,
  loadDraft,
  saveDraft,
  clearDraft,
} from "@/lib/draft";
import {
  summarizeDraft,
  sessionTitle,
  sessionLine,
} from "@/lib/saveSummary";
import { useTracker } from "./useTracker";
import ConfirmDialog from "./ConfirmDialog";
import Masthead from "./Masthead";
import EntryForm from "./EntryForm";
import ProgressChart from "./ProgressChart";
import HistoryTable from "./HistoryTable";
import SessionModal from "./SessionModal";
import RecoveryPanel from "./RecoveryPanel";
import RecoveryModal from "./RecoveryModal";
import ScreenLink from "./ScreenLink";
import StrengthLink from "./StrengthLink";
import { AthleteRetestPrompt } from "./RetestPrompt";
import GuidanceCard from "./GuidanceCard";
import ProfileSummary from "./ProfileSummary";


type Me = { role: "coach" | "athlete" | "none"; athleteId: string | null };

type SectionId =
  | "progress"
  | "recovery"
  | "screen"
  | "lifting"
  | "history"
  | "profile";

const SECTIONS: { id: SectionId; label: string }[] = [
  { id: "progress", label: "Progress" },
  { id: "recovery", label: "Recovery" },
  { id: "screen", label: "Movement Screen" },
  { id: "lifting", label: "Lifting" },
  { id: "history", label: "Session History" },
  { id: "profile", label: "Profile" },
];

/**
 * The reminder link's ?checkin=1 is good for one use: take it off the address,
 * so a reload or Back cannot reopen the form. True if it was still there.
 */
function spendCheckinLink() {
  const url = new URL(window.location.href);
  if (url.searchParams.get("checkin") !== "1") return false;
  url.searchParams.delete("checkin");
  // The state must be null: Next then keeps its router's URL in step.
  window.history.replaceState(null, "", url.href);
  return true;
}

export default function AthleteProfile({
  athleteId,
  openCheckin = false,
}: {
  athleteId: string;
  /** Came from the reminder email: show Recovery and open today's form. */
  openCheckin?: boolean;
}) {
  const { data: me } = useSWR<Me>("/api/me", fetcher);
  const {
    data: athlete,
    error: athleteError,
    isLoading: athleteLoading,
  } = useSWR<Athlete>(`/api/athletes/${athleteId}`, fetcher);
  const isSelf = me?.role === "athlete" && me.athleteId === athleteId;
  const canManage = me?.role === "coach";
  const {
    data: sessionsData,
    mutate: mutateSessions,
    isLoading: sessionsLoading,
  } = useSWR<TrainingSession[]>(`/api/athletes/${athleteId}/sessions`, fetcher);
  const allSessions = useMemo(() => sessionsData ?? [], [sessionsData]);
  const { data: recoveryData, mutate: mutateRecovery } = useSWR<RecoveryEntry[]>(
    `/api/athletes/${athleteId}/recovery`,
    fetcher,
  );
  const recovery = useMemo(() => recoveryData ?? [], [recoveryData]);
  const todayRecoveryEntry =
    recovery.find((e) => e.date === todayISO()) ?? null;

  const [tracker, setTracker] = useTracker();
  const cfg = TRACKERS[tracker];

  const [draft, setDraftState] = useState<Draft>(emptyDraft());
  /*
   * Load the saved draft for whichever athlete + tracker is showing. This is
   * a genuine effect rather than a `useSyncExternalStore` read: the draft is
   * rewritten on every keystroke, and a snapshot function has to return a
   * stable object identity, which a freshly parsed draft never can.
   */
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
    setDraftState(loadDraft(athleteId, tracker));
  }, [athleteId, tracker]);
  const setDraft = (next: Draft) => {
    setDraftState(next);
    saveDraft(athleteId, tracker, next);
  };

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [chartGroup, setChartGroup] =
    useState<Partial<Record<TrackerId, string>>>({});
  const [section, setSection] = useState<SectionId>(
    openCheckin ? "recovery" : "progress",
  );
  const [recoveryModal, setRecoveryModal] = useState<
    RecoveryEntry | "new" | null
  >(null);
  // From the reminder link, and only after the check-ins have loaded, so a day
  // already logged is not opened as a blank new one.
  useEffect(() => {
    if (!openCheckin || !recoveryData || !spendCheckinLink()) return;
    if (!recoveryData.some((e) => e.date === todayISO()))
      // eslint-disable-next-line react-hooks/set-state-in-effect -- opens once, on arrival
      setRecoveryModal("new");
  }, [openCheckin, recoveryData]);
  const [saving, setSaving] = useState(false);
  /** Shown inside the pop-up and kept there until the next attempt — a save
   *  failure must never be a toast the athlete can miss behind the modal. */
  const [saveError, setSaveError] = useState<string | null>(null);
  /** null = closed, "pick" = choosing session type, "entry" = the weight grid */
  const [modal, setModal] = useState<null | "pick" | "entry">(null);
  /** The save confirm, built when Save is pressed. null = not asking. */
  const [pending, setPending] = useState<{
    title: string;
    line: string;
    confirmLabel: string;
  } | null>(null);
  /** Set the instant a confirm is accepted; `saving` alone is a render behind a fast double click. */
  const confirming = useRef(false);
  const [toast, setToast] = useState<string | null>(null);
  const showToast = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2600);
  };
  const err = (e: unknown, fallback: string) =>
    showToast(e instanceof ApiError ? e.message : fallback);

  const NO_HUNDRED =
    "Enter at least one 100% throw (boxes 1-4) before saving. The 80% primer isn't scored.";

  /** The Save button only ASKS: same check as the save, then the summary. */
  function requestSave() {
    // Before the "no 100% throw" check, so a lone 839 is explained as a typo.
    const tooFast = limitError(
      overLimit(draft.throws, cfg.slots.map((s) => s.key)).map((raw) => ({ raw })),
    );
    if (tooFast) {
      setSaveError(tooFast);
      return;
    }
    const summary = summarizeDraft(draft, tracker);
    if (!summary) {
      setSaveError(NO_HUNDRED);
      return;
    }
    setSaveError(null);
    setPending({
      title: sessionTitle(athlete?.name ?? "", summary.editing),
      line: sessionLine(summary),
      confirmLabel: summary.editing ? "Update" : "Save",
    });
  }

  async function confirmSave() {
    if (confirming.current) return;
    confirming.current = true;
    try {
      await saveSession();
    } finally {
      confirming.current = false;
      setPending(null);
    }
  }

  async function saveSession() {
    const { throws, hasHundred } = throwsFromDraft(
      draft.throws,
      cfg.slots.map((s) => s.key),
    );
    if (!hasHundred) {
      setSaveError(NO_HUNDRED);
      return;
    }
    setSaving(true);
    setSaveError(null);
    const wasEditing = !!draft.editingId;
    try {
      const payload = {
        type: tracker,
        date: draft.date || todayISO(),
        notes: (draft.notes || "").trim(),
        throws: padThrows(throws),
      };
      if (draft.editingId) {
        try {
          await api(`/api/sessions/${draft.editingId}`, "PATCH", payload);
        } catch (e) {
          // The session this draft was editing is gone (deleted elsewhere, or a
          // stale draft from an older visit). Keep the work — save it as new.
          if (e instanceof ApiError && e.status === 404)
            await api(`/api/athletes/${athleteId}/sessions`, "POST", payload);
          else throw e;
        }
      } else {
        await api(`/api/athletes/${athleteId}/sessions`, "POST", payload);
      }
      clearDraft(athleteId, tracker);
      setDraftState(emptyDraft());
      await mutateSessions();
      setModal(null);
      showToast(wasEditing ? "Session updated" : "Session saved");
    } catch (e) {
      console.error("[velo] save failed", e);
      setSaveError(
        e instanceof ApiError
          ? `Couldn't save (${e.status}): ${e.message}`
          : "Couldn't save. Check your connection and try again. Your numbers are still here.",
      );
    } finally {
      setSaving(false);
    }
  }

  function editSession(s: TrainingSession) {
    const throws: Record<string, string[]> = {};
    for (const [k, arr] of Object.entries(s.throws)) {
      throws[k] = BOX_INDEXES.map((i) => (arr[i] == null ? "" : String(arr[i])));
    }
    const d: Draft = { date: s.date, notes: s.notes, throws, editingId: s.id };
    // Persist first: switching tracker re-loads the draft from storage.
    saveDraft(athleteId, s.type, d);
    if (s.type !== tracker) setTracker(s.type);
    else setDraftState(d);
    setSaveError(null);
    setModal("entry");
  }

  /** Picking a session type also switches what the page below is showing. */
  function pickType(t: TrackerId) {
    if (t !== tracker) setTracker(t);
    setSaveError(null);
    setModal("entry");
  }

  async function deleteSession(s: TrainingSession) {
    if (!confirm("Delete this session?")) return;
    try {
      await api(`/api/sessions/${s.id}`, "DELETE");
      if (draft.editingId === s.id) {
        clearDraft(athleteId, tracker);
        setDraftState(emptyDraft());
      }
      await mutateSessions();
      showToast("Session deleted");
    } catch (e) {
      err(e, "Couldn't delete the session");
    }
  }

  function clearOrCancel() {
    const wasEditing = !!draft.editingId;
    clearDraft(athleteId, tracker);
    setDraftState(emptyDraft());
    if (wasEditing) setModal(null);
  }

  function exportCsv() {
    if (!athlete) return;
    const csv = sessionsToCsv(athlete.name, allSessions);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download =
      athlete.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase() + "-velo.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function changePassword(pw: string) {
    try {
      await api(`/api/athletes/${athleteId}`, "PATCH", { password: pw });
      showToast("Password updated");
    } catch (e) {
      err(e, "Couldn't update password");
    }
  }

  const toggleExpand = (id: string) =>
    setExpanded((prev) => {
      const n = new Set(prev);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  if (athleteError) {
    return (
      <div className="card pad empty">
        <h3>Can&rsquo;t open this athlete</h3>
        <p>
          It may have been removed, or you don&rsquo;t have access.{" "}
          <Link href="/">Back to Athletes</Link>
        </p>
      </div>
    );
  }
  if (!athlete || athleteLoading) {
    return (
      <div className="card pad" style={{ color: "var(--ink-dim)" }}>
        Loading…
      </div>
    );
  }

  const groupId = chartGroup[tracker] ?? gid(cfg.groups[0]);

  return (
    <>
      {/* Their own landing page — a coach gets the roster-wide one instead. */}
      {isSelf && <AthleteRetestPrompt athleteId={athleteId} />}

      <Masthead
        athlete={athlete}
        sessions={allSessions}
        onLogRecovery={() => {
          spendCheckinLink();
          setRecoveryModal(todayRecoveryEntry ?? "new");
        }}
        action={
          <button
            className="track-link"
            onClick={() => {
              setSaveError(null);
              setModal("pick");
            }}
          >
            + Track a new session
          </button>
        }
      />

      <GuidanceCard athleteId={athleteId} isCoach={!!canManage} />

      <div className="chips" role="group" aria-label="Athlete sections">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            className="chip"
            aria-pressed={section === s.id}
            onClick={() => setSection(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>

      {section === "progress" && (
        <>
          <Link href={`/athletes/${athleteId}/progress`} className="card pad screen-link">
            <div>
              <div className="eyebrow">Since day one</div>
              <b>The starting point and the best so far</b>
            </div>
            <span className="sl-go">Open →</span>
          </Link>
          <div className="view-switch">
            <span className="eyebrow">Progress</span>
            <div className="seg" role="group" aria-label="Tracker">
              {TRACKER_IDS.map((t) => (
                <button
                  key={t}
                  aria-pressed={tracker === t}
                  onClick={() => setTracker(t)}
                >
                  {TRACKERS[t].label}
                </button>
              ))}
            </div>
          </div>

          <ProgressChart
            cfg={cfg}
            trackerId={tracker}
            sessions={allSessions}
            groupId={groupId}
            setGroupId={(id) => setChartGroup((p) => ({ ...p, [tracker]: id }))}
            recovery={recovery}
          />
        </>
      )}

      {section === "recovery" && (
        <RecoveryPanel
          athleteId={athleteId}
          sessions={allSessions}
          onChanged={() => mutateRecovery()}
          onOpen={spendCheckinLink}
        />
      )}

      {section === "screen" && (
        <ScreenLink athleteId={athleteId} hand={athlete.hand} />
      )}

      {section === "lifting" && <StrengthLink athleteId={athleteId} />}

      {section === "history" &&
        (sessionsLoading ? (
          <div
            className="card pad"
            style={{ marginTop: 16, color: "var(--ink-dim)" }}
          >
            Loading sessions…
          </div>
        ) : (
          <HistoryTable
            cfg={cfg}
            trackerId={tracker}
            sessions={allSessions}
            expanded={expanded}
            toggle={toggleExpand}
            onEdit={editSession}
            onDelete={deleteSession}
            onExport={exportCsv}
            readOnly={false}
          />
        ))}

      {section === "profile" && (isSelf || canManage) && (
        <ProfileSummary athleteId={athleteId} isCoach={!!canManage} />
      )}

      {(isSelf || canManage) && (
        <div style={{ marginTop: 18 }}>
          <PasswordBox
            label={
              isSelf ? "Change my password" : "Reset this athlete's password"
            }
            onSave={changePassword}
          />
        </div>
      )}

      <div className="foot">
        PR = best single 100% throw · Avg = mean of all 100% throws · Floor =
        lowest 100% throw
      </div>

      {modal && (
        <SessionModal
          step={modal}
          athleteName={athlete.name}
          tracker={tracker}
          onPick={pickType}
          onBack={() => setModal("pick")}
          onClose={() => setModal(null)}
          overlay={
            pending && (
              <ConfirmDialog
                title={pending.title}
                confirmLabel={pending.confirmLabel}
                cancelLabel="Keep editing"
                onConfirm={confirmSave}
                onCancel={() => setPending(null)}
                busy={saving}
              >
                <p>{pending.line}</p>
              </ConfirmDialog>
            )
          }
        >
          <EntryForm
            cfg={cfg}
            trackerId={tracker}
            sessions={allSessions}
            draft={draft}
            setDraft={setDraft}
            onSave={requestSave}
            onClear={clearOrCancel}
            saving={saving}
            readOnly={false}
            error={saveError}
          />
        </SessionModal>
      )}

      {recoveryModal && (
        <RecoveryModal
          athleteId={athleteId}
          existing={recoveryModal === "new" ? null : recoveryModal}
          date={recoveryModal === "new" ? todayISO() : recoveryModal.date}
          onClose={() => setRecoveryModal(null)}
          onSaved={async (msg) => {
            await mutateRecovery();
            setRecoveryModal(null);
            showToast(msg);
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </>
  );
}

/** Server requires every stored slot to be a length-4 array. */
function padThrows(throws: Record<string, (number | null)[]>) {
  const out: Record<string, (number | null)[]> = {};
  for (const [k, arr] of Object.entries(throws)) {
    out[k] = BOX_INDEXES.map((i) => arr[i] ?? null);
  }
  return out;
}

function PasswordBox({
  label,
  onSave,
}: {
  label: string;
  onSave: (pw: string) => Promise<void>;
}) {
  const [pw, setPw] = useState("");
  const [done, setDone] = useState(false);
  return (
    <details className="roster-d">
      <summary>{label}</summary>
      <div
        className="roster"
        style={{ flexDirection: "row", gap: 8, alignItems: "center" }}
      >
        <input
          className="tin"
          type="text"
          placeholder="new password (min 6)"
          value={pw}
          onChange={(e) => {
            setPw(e.target.value);
            setDone(false);
          }}
        />
        <button
          className="btn sm primary"
          disabled={pw.length < 6}
          onClick={async () => {
            await onSave(pw);
            setPw("");
            setDone(true);
          }}
        >
          Save
        </button>
        {done && (
          <span style={{ color: "var(--good)", fontSize: 12 }}>Saved</span>
        )}
      </div>
    </details>
  );
}
