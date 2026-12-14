"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import type { RecoveryEntry, TrainingSession } from "@/lib/types";
import { fetcher, api, ApiError } from "@/lib/fetcher";
import {
  recoveryScore,
  scoreBand,
  buildInsight,
  weightTrend,
  scoreTrend,
  windowLabel,
  windowPhrase,
  TREND_WINDOWS,
  entryBand,
  sleepBandLabel,
  SLEEP_BAND_SHORT,
} from "@/lib/recovery";
import { EMPTY, fmt, fmtDate, todayISO } from "@/lib/velo";
import RecoveryModal from "./RecoveryModal";

export default function RecoveryPanel({
  athleteId,
  sessions,
  onChanged,
  onOpen,
}: {
  athleteId: string;
  sessions: TrainingSession[];
  onChanged?: () => void;
  /** The athlete opened today's check-in from here. */
  onOpen?: () => void;
}) {
  const { data, mutate, isLoading } = useSWR<RecoveryEntry[]>(
    `/api/athletes/${athleteId}/recovery`,
    fetcher,
  );
  const entries = useMemo(() => data ?? [], [data]);
  const [editing, setEditing] = useState<RecoveryEntry | "new" | null>(null);
  const [days, setDays] = useState<number>(7);
  const [toast, setToast] = useState<string | null>(null);
  const show = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 2600);
  };

  const today = todayISO();
  const todayEntry = entries.find((e) => e.date === today) ?? null;
  const recent = [...entries].reverse().slice(0, 7);
  const insight = useMemo(
    () => buildInsight(sessions, entries),
    [sessions, entries],
  );
  const weight = useMemo(() => weightTrend(entries, days), [entries, days]);
  const score = useMemo(() => scoreTrend(entries, days), [entries, days]);

  async function remove(e: RecoveryEntry) {
    if (!confirm(`Delete the check-in for ${fmtDate(e.date)}?`)) return;
    try {
      await api(
        `/api/athletes/${athleteId}/recovery?date=${e.date}`,
        "DELETE",
      );
      await mutate();
      onChanged?.();
      show("Deleted");
    } catch (err) {
      show(err instanceof ApiError ? err.message : "Couldn't delete that");
    }
  }

  return (
    <section className="card pad recovery-card">
      <div className="sec-h">
        <h3>Recovery</h3>
        <div className="chips rec-windows" role="group" aria-label="Trend window">
          {TREND_WINDOWS.map((w) => (
            <button
              key={w}
              className="chip"
              aria-pressed={w === days}
              onClick={() => setDays(w)}
            >
              {w / 7}w
            </button>
          ))}
        </div>
      </div>

      <div className="rec-top">
        <div className={`ci-score big ${todayEntry ? scoreBand(recoveryScore(todayEntry) ?? 0) : ""}`}>
          <span className="n">
            {todayEntry ? (recoveryScore(todayEntry) ?? EMPTY) : EMPTY}
          </span>
          <span className="l">Today</span>
        </div>

        <ScoreAverage s={score} />

        <button
          className="btn primary"
          onClick={() => {
            onOpen?.();
            setEditing(todayEntry ?? "new");
          }}
        >
          {todayEntry ? "Edit today's check-in" : "+ Log today's recovery"}
        </button>
      </div>

      {weight && <WeightBlock w={weight} />}

      {insight && <InsightBlock insight={insight} />}

      {!isLoading && entries.length === 0 && (
        <p className="widget-empty">
          No check-ins yet. Log a few and this will start showing how sleep and
          soreness line up with your velocity.
        </p>
      )}

      {recent.length > 0 && (
        <ul className="rec-list">
          {recent.map((e) => {
            const sc = recoveryScore(e);
            const band = entryBand(e);
            return (
              <li key={e.date}>
                <span className={`chip-score ${sc == null ? "" : scoreBand(sc)}`}>
                  {sc ?? EMPTY}
                </span>
                <div className="feed-main">
                  <b>{fmtDate(e.date)}</b>
                  <span className="feed-sub">
                    {[
                      band != null ? `${SLEEP_BAND_SHORT[band - 1]} sleep` : null,
                      e.armReadiness != null
                        ? `arm ${e.armReadiness}/5`
                        : null,
                      e.bodyWeight != null ? `${fmt(e.bodyWeight)} lb` : null,
                      e.energy != null ? `fatigue ${e.energy}/5` : null,
                      e.soreness != null ? `soreness ${e.soreness}/5` : null,
                      e.diet != null ? `diet ${e.diet}/5` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || EMPTY}
                  </span>
                </div>
                <span className="rec-actions">
                  <button className="btn sm ghost" onClick={() => setEditing(e)}>
                    Edit
                  </button>
                  <button className="btn sm danger" onClick={() => remove(e)}>
                    Del
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {editing && (
        <RecoveryModal
          athleteId={athleteId}
          existing={editing === "new" ? null : editing}
          date={editing === "new" ? today : editing.date}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => {
            await mutate();
            onChanged?.();
            setEditing(null);
            show(msg);
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </section>
  );
}

/**
 * The windowed recovery average, sitting beside today's score so the two read
 * together: one number for how he is right now, one for how the stretch has
 * gone. Renders nothing until there is enough behind it to mean something.
 */
function ScoreAverage({ s }: { s: ReturnType<typeof scoreTrend> }) {
  if (!s || s.avg == null) return null;
  const avg = Math.round(s.avg);
  const move = s.change == null ? null : Math.round(s.change);

  return (
    <div className="rec-avg">
      <div className={`ci-score big ${scoreBand(avg)}`}>
        <span className="n">{avg}</span>
        <span className="l">{windowLabel(s.days)} avg</span>
      </div>
      {move != null && move !== 0 && (
        <span className={`wt-move ${move > 0 ? "up" : "down"}`}>
          {move > 0 ? "+" : "−"}
          {Math.abs(move)} vs the previous {windowPhrase(s.days)}
        </span>
      )}
    </div>
  );
}

/**
 * Bodyweight, reported as a trend rather than a number. The headline is the
 * 7-day mean, not today's reading — and when today is well off that mean, the
 * copy says why, because an athlete watching a single morning number bounce
 * three pounds will otherwise read it as having gained or lost three pounds.
 */
function WeightBlock({ w }: { w: NonNullable<ReturnType<typeof weightTrend>> }) {
  const dir =
    w.change == null || Math.abs(w.change) < 0.3
      ? "flat"
      : w.change > 0
        ? "up"
        : "down";
  const moved =
    w.change == null
      ? null
      : dir === "flat"
        ? "holding steady"
        : `${w.change > 0 ? "+" : "−"}${fmt(Math.abs(w.change))} lb vs the previous ${windowPhrase(w.days)}`;

  /*
   * Only meaningful against a short baseline. Today sitting 3 lb above a
   * FOUR-WEEK average is a month of real gain, not a swing — calling that
   * fluid would talk an athlete out of progress he actually made. So the
   * note is scoped to the weekly view, where "today vs recent normal" is
   * genuinely a hydration-and-food question.
   */
  const swing =
    w.days <= 7 && w.acute != null && Math.abs(w.acute) >= 2 ? w.acute : null;

  return (
    <div className="insight">
      <div className="eyebrow">Bodyweight</div>
      <p className="wt-line">
        {w.avg != null ? (
          <>
            <b>{fmt(w.avg)} lb</b>
            <span className="cz-note">{windowLabel(w.days)} average</span>
            {moved && <span className={`wt-move ${dir}`}>{moved}</span>}
          </>
        ) : (
          <>
            <b>{fmt(w.latest)} lb</b>
            <span className="cz-note">
              {fmtDate(w.latestDate)} · {w.n} weigh-in
              {w.n === 1 ? "" : "s"} in {windowPhrase(w.days)}
            </span>
          </>
        )}
      </p>
      {swing != null ? (
        <span className="cz-note">
          Today&apos;s {fmt(w.latest)} is {fmt(Math.abs(swing))} lb{" "}
          {swing < 0 ? "under" : "over"} your own week. A swing that size in a
          day is fluid and food, not muscle. Weigh in the same way each morning
          and watch the average, not the number.
        </span>
      ) : (
        w.avg == null && (
          <span className="cz-note">
            Weigh in a few mornings running and this starts showing your trend
            instead of a single number.
          </span>
        )
      )}
    </div>
  );
}

function InsightBlock({
  insight,
}: {
  insight: NonNullable<ReturnType<typeof buildInsight>>;
}) {
  const i = insight;
  const scoreGap =
    i.topScore != null && i.bottomScore != null
      ? Math.round(i.topScore - i.bottomScore)
      : null;
  // In bands now, so the threshold is bands: less than three quarters of one
  // is the same answer either side of a rounding boundary.
  const sleepGap =
    i.topSleep != null && i.bottomSleep != null
      ? i.topSleep - i.bottomSleep
      : null;

  // Nothing meaningful to claim if both gaps are inside the noise.
  const meaningful =
    (scoreGap != null && Math.abs(scoreGap) >= 5) ||
    (sleepGap != null && Math.abs(sleepGap) >= 0.75);

  return (
    <div className="insight">
      <div className="eyebrow">What the numbers say</div>
      {meaningful ? (
        <p>
          Your <b>best throwing days</b> (avg {fmt(i.topVelo)}) came with{" "}
          {i.topSleep != null && (
            <>
              <b>{sleepBandLabel(i.topSleep)} of sleep</b>
              {i.bottomSleep != null && (
                <> vs {sleepBandLabel(i.bottomSleep).toLowerCase()}</>
              )}
            </>
          )}
          {i.topSleep != null && scoreGap != null && " and "}
          {scoreGap != null && (
            <>
              a recovery score of <b>{Math.round(i.topScore!)}</b> vs{" "}
              {Math.round(i.bottomScore!)}
            </>
          )}{" "}
          on your slowest days (avg {fmt(i.bottomVelo)}).
        </p>
      ) : (
        <p>
          Across {i.n} throwing days your recovery looked about the same whether
          you threw hard or not, so there&rsquo;s no clear pattern yet.
        </p>
      )}
      <span className="cz-note">
        Based on {i.n} days where you logged both. Association, not proof.
      </span>
    </div>
  );
}
