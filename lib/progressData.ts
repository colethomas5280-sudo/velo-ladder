import { sql } from "@/lib/db";
import { getAthlete, isoDate, listAthletes, toSession } from "@/lib/data";
import {
  emailConfigured,
  isEmailAddress,
  monthlyEmailContent,
  sendMonthlyEmail,
  sendWinsEmail,
  type MonthlyEmail,
} from "@/lib/email";
import { denverDate, SEND_GAP_MS } from "@/lib/reminderRules";
import { sinceDayOne, type SinceDayOne } from "@/lib/sinceDayOne";
import { pendingWins, type Win, type WinsInput } from "@/lib/wins";
import type { Athlete } from "@/lib/types";

/* ------------------------------------------------------------------ *
 * Progress reports: reading the data, and remembering what went out
 *
 * No HTTP here. Nothing is sent unless the coach asks, and only ever to the
 * athlete's own stored login email.
 * ------------------------------------------------------------------ */

/** Progress emails a day. Resend allows 100, and reminders may use 70. */
export const PROGRESS_CAP = 25;

type Data = Pick<WinsInput, "sessions" | "weighIns" | "screens" | "inhibitors"> & {
  checkinDates: string[];
  marks: { metric: string; value: number; status: string; line: string; wonOn: string }[];
};

/** Everything the rules read, for several athletes in one go. */
async function load(ids: string[], { marks: withMarks = true } = {}): Promise<Map<string, Data>> {
  const out = new Map<string, Data>(
    ids.map((id) => [id, { sessions: [], weighIns: [], checkinDates: [], screens: [], inhibitors: [], marks: [] }]),
  );
  type Row = Record<string, unknown>;
  const [sessions, recovery, screens, delivery, marks] = (await Promise.all([
    sql`SELECT * FROM training_sessions WHERE athlete_id = ANY(${ids}) ORDER BY date, id`,
    sql`SELECT athlete_id, date, body_weight FROM recovery_entries WHERE athlete_id = ANY(${ids}) ORDER BY date`,
    sql`SELECT athlete_id, date, results FROM movement_screens WHERE athlete_id = ANY(${ids}) ORDER BY date`,
    sql`SELECT athlete_id, date, flaws FROM delivery_screens WHERE athlete_id = ANY(${ids}) ORDER BY date`,
    withMarks
      ? sql`SELECT athlete_id, metric, value, status, line, won_on FROM progress_marks
            WHERE athlete_id = ANY(${ids}) ORDER BY id`
      : [],
  ])) as Row[][];
  const of = (r: Row) => out.get(String(r.athlete_id))!;
  for (const r of sessions) of(r).sessions.push(toSession(r));
  for (const r of recovery) {
    const date = isoDate(r.date);
    of(r).checkinDates.push(date);
    if (r.body_weight != null) of(r).weighIns.push({ date, lb: Number(r.body_weight) });
  }
  for (const r of screens)
    of(r).screens.push({ date: isoDate(r.date), results: (r.results ?? {}) as Record<string, string> });
  for (const r of delivery)
    of(r).inhibitors.push({ date: isoDate(r.date), flaws: (r.flaws ?? {}) as Record<string, boolean> });
  for (const r of marks)
    of(r).marks.push({
      metric: String(r.metric),
      value: Number(r.value),
      status: String(r.status),
      line: String(r.line),
      wonOn: isoDate(r.won_on),
    });
  return out;
}

async function launchDate(): Promise<string | null> {
  const [row] = (await sql`SELECT launched_on FROM progress_launch`) as { launched_on: unknown }[];
  return row ? isoDate(row.launched_on) : null;
}

const canEmail = (a: Athlete) => a.hasPassword && !!a.inviteEmail && isEmailAddress(a.inviteEmail);

const winsFor = (a: Athlete, d: Data, launch: string, today: string): Win[] =>
  pendingWins({ ...d, launch, today, hand: a.hand, celebrateWeightGain: a.celebrateWeightGain });

async function sentToday(today: string): Promise<number> {
  const [{ n }] = (await sql`
    SELECT count(*)::int AS n FROM progress_sends
    WHERE sent_on = ${today}::date AND status IN ('claimed', 'sent')
  `) as { n: number }[];
  return n;
}

/**
 * Call once a send's row is in. Two presses at the same moment each count the
 * other's row, so together they cannot pass the limit. The row is taken back.
 */
async function overCap(sendId: string, today: string, cap: number): Promise<boolean> {
  if ((await sentToday(today)) <= cap) return false;
  await sql`DELETE FROM progress_sends WHERE id = ${sendId}`;
  return true;
}

/* ---------------- wins ---------------- */

export interface PendingAthlete {
  athleteId: string;
  name: string;
  /** False: no account or no email, so the coach tells them in person. */
  canEmail: boolean;
  wins: { id: string; line: string; date: string }[];
}
export interface PendingWins {
  athletes: PendingAthlete[];
  sentToday: number;
  cap: number;
}

export async function listPendingWins(now = new Date()): Promise<PendingWins> {
  const today = denverDate(now);
  const launch = await launchDate();
  const out: PendingWins = { athletes: [], sentToday: await sentToday(today), cap: PROGRESS_CAP };
  if (!launch) return out;
  const athletes = await listAthletes();
  const data = await load(athletes.map((a) => a.id));
  for (const a of athletes) {
    const wins = winsFor(a, data.get(a.id)!, launch, today);
    if (wins.length)
      out.athletes.push({
        athleteId: a.id,
        name: a.name,
        canEmail: canEmail(a),
        wins: wins.map((w) => ({ id: w.id, line: w.line, date: w.date })),
      });
  }
  return out;
}

/**
 * The wins still pending for one athlete, narrowed to the ones the coach saw.
 * Worked out again here, so nothing a browser sends becomes the text of a win.
 */
async function chosen(athleteId: string, ids: string[], now: Date) {
  const today = denverDate(now);
  const launch = await launchDate();
  const athlete = await getAthlete(athleteId);
  if (!launch || !athlete || athlete.archived) return null;
  const data = (await load([athleteId])).get(athleteId)!;
  const wins = winsFor(athlete, data, launch, today).filter((w) => ids.includes(w.id));
  return { athlete, wins, today };
}

/**
 * Remember wins as sent or skipped. One statement, so of two presses at the
 * same moment only one gets any rows back.
 */
async function remember(athleteId: string, wins: Win[], status: "sent" | "skipped") {
  if (!wins.length) return [];
  return (await sql`
    INSERT INTO progress_marks (athlete_id, metric, value, status, line, won_on)
    SELECT ${athleteId}, w.metric, w.value, ${status}, w.line, w.date::date
    FROM jsonb_to_recordset(${JSON.stringify(wins)}::jsonb)
      AS w(metric text, value numeric, line text, date text)
    ON CONFLICT (athlete_id, metric, value) DO NOTHING
    RETURNING id, line
  `) as { id: string | number; line: string }[];
}

export type WinsOutcome =
  | { ok: true; count: number }
  | { ok: false; reason: "nothing" | "limit" | "cannot_email" | "not_configured" | "send_failed" };

export async function sendWins({
  athleteId,
  ids,
  note,
  origin,
  now = new Date(),
  cap = PROGRESS_CAP,
}: {
  athleteId: string;
  ids: string[];
  note: string;
  origin: string;
  now?: Date;
  cap?: number;
}): Promise<WinsOutcome> {
  if (!emailConfigured()) return { ok: false, reason: "not_configured" };
  const found = await chosen(athleteId, ids, now);
  if (!found?.wins.length) return { ok: false, reason: "nothing" };
  const { athlete, wins, today } = found;
  if (!canEmail(athlete)) return { ok: false, reason: "cannot_email" };
  if ((await sentToday(today)) >= cap) return { ok: false, reason: "limit" };

  // Marked before sending, so a second press finds nothing left.
  const marked = await remember(athlete.id, wins, "sent");
  if (!marked.length) return { ok: false, reason: "nothing" };
  const [send] = (await sql`
    INSERT INTO progress_sends (athlete_id, kind, period, sent_on)
    VALUES (${athlete.id}, 'wins', ${today}, ${today}::date)
    RETURNING id
  `) as { id: string | number }[];

  const unmark = () =>
    sql`DELETE FROM progress_marks WHERE id = ANY(${marked.map((m) => String(m.id))}::bigint[])`;
  if (await overCap(String(send.id), today, cap)) {
    await unmark();
    return { ok: false, reason: "limit" };
  }

  const texts = new Set(marked.map((m) => m.line));
  const res = await sendWinsEmail(athlete.inviteEmail!, athlete.name, {
    note,
    lines: wins.filter((w) => texts.has(w.line)).map((w) => w.line),
    url: `${origin}/athletes/${athlete.id}/progress`,
  });
  if (!res.sent) {
    // Nothing went out, so the wins are offered again and the day's count is given back.
    await unmark();
    await sql`DELETE FROM progress_sends WHERE id = ${String(send.id)}`;
    return { ok: false, reason: "send_failed" };
  }
  await sql`UPDATE progress_sends SET status = 'sent' WHERE id = ${String(send.id)}`;
  return { ok: true, count: marked.length };
}

/** "skipped": the coach passed on them. "sent": he told the athlete himself. */
export async function markWins(
  athleteId: string,
  ids: string[],
  status: "sent" | "skipped",
  now = new Date(),
): Promise<number> {
  const found = await chosen(athleteId, ids, now);
  if (!found) return 0;
  return (await remember(found.athlete.id, found.wins, status)).length;
}

/* ---------------- since day one ---------------- */

/** `weight` is absent, not null, when it is not to be shown. Null means too few weigh-ins. */
export type AthleteProgress = Omit<SinceDayOne, "weight"> & {
  name: string;
  weight?: SinceDayOne["weight"];
};

export async function athleteProgress(athleteId: string, now = new Date()): Promise<AthleteProgress | null> {
  const a = await getAthlete(athleteId);
  if (!a || a.archived) return null;
  // No marks: the page does not use them, and it has to work between a deploy
  // and the setup run that creates their table.
  const d = (await load([a.id], { marks: false })).get(a.id)!;
  const { weight, ...figures } = sinceDayOne({
    ...d,
    today: denverDate(now),
    hand: a.hand,
    checkins: d.checkinDates.length,
  });
  // Switched off means a gain is not wanted, so the page says nothing about weight.
  return { name: a.name, ...figures, ...(a.celebrateWeightGain ? { weight } : {}) };
}

/* ---------------- monthly summaries ---------------- */

export interface MonthlyItem {
  athleteId: string;
  name: string;
  /** The email as it will read. */
  text: string;
}
export interface Monthly {
  /** "2026-12" */
  month: string;
  /** "December" */
  label: string;
  items: MonthlyItem[];
  sentToday: number;
  cap: number;
}

export function previousMonth(today: string): string {
  const [y, m] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

const monthName = (month: string) =>
  new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(`${month}-15T12:00:00Z`));

/** Last month's summaries still to send or skip. */
async function due(origin: string, now: Date) {
  const month = previousMonth(denverDate(now));
  const label = monthName(month);
  const out: { athlete: Athlete; email: MonthlyEmail }[] = [];
  const launch = await launchDate();
  // Nothing before the month this arrived in.
  if (!launch || month < launch.slice(0, 7)) return { month, label, out };

  const done = new Set(
    ((await sql`SELECT athlete_id FROM progress_sends WHERE kind = 'monthly' AND period = ${month}`) as {
      athlete_id: string;
    }[]).map((r) => r.athlete_id),
  );
  const athletes = (await listAthletes()).filter((a) => canEmail(a) && !done.has(a.id));
  const data = await load(athletes.map((a) => a.id));
  const inMonth = (date: string) => date.startsWith(month);
  for (const athlete of athletes) {
    const d = data.get(athlete.id)!;
    const sessions = d.sessions.filter((s) => inMonth(s.date)).length;
    const checkins = d.checkinDates.filter(inMonth).length;
    if (!sessions && !checkins) continue;
    const wins = d.marks
      .filter((m) => m.status === "sent" && inMonth(m.wonOn))
      // Switched off means nothing congratulates a gain that was not wanted.
      .filter((m) => athlete.celebrateWeightGain || m.metric !== "weight")
      .map((m) => m.line);
    out.push({
      athlete,
      email: { month: label, wins, sessions, checkins, url: `${origin}/athletes/${athlete.id}/progress` },
    });
  }
  return { month, label, out };
}

export async function listMonthly({ origin, now = new Date() }: { origin: string; now?: Date }): Promise<Monthly> {
  const { month, label, out } = await due(origin, now);
  return {
    month,
    label,
    items: out.map(({ athlete, email }) => ({
      athleteId: athlete.id,
      name: athlete.name,
      text: monthlyEmailContent(athlete.name, email).text,
    })),
    sentToday: await sentToday(denverDate(now)),
    cap: PROGRESS_CAP,
  };
}

/** One row per athlete and month: null when it is already sent or skipped. */
async function claimMonth(athleteId: string, month: string, today: string, status: "claimed" | "skipped") {
  const [row] = (await sql`
    INSERT INTO progress_sends (athlete_id, kind, period, sent_on, status)
    VALUES (${athleteId}, 'monthly', ${month}, ${today}::date, ${status})
    ON CONFLICT (athlete_id, period) WHERE kind = 'monthly' DO NOTHING
    RETURNING id
  `) as { id: string | number }[];
  return row ? String(row.id) : null;
}

export async function skipMonthly(athleteId: string, now = new Date()): Promise<boolean> {
  const athlete = await getAthlete(athleteId);
  if (!athlete) return false;
  const today = denverDate(now);
  return (await claimMonth(athlete.id, previousMonth(today), today, "skipped")) !== null;
}

export type MonthlyRun = { configured: boolean; sent: number; failed: number; waiting: number };

export async function sendMonthly({
  origin,
  now = new Date(),
  cap = PROGRESS_CAP,
  gapMs = SEND_GAP_MS,
  athleteIds,
}: {
  /** The summaries the coach was shown. Nobody else is emailed. */
  athleteIds?: string[];
  origin: string;
  now?: Date;
  cap?: number;
  gapMs?: number;
}): Promise<MonthlyRun> {
  const run: MonthlyRun = { configured: emailConfigured(), sent: 0, failed: 0, waiting: 0 };
  if (!run.configured) return run;
  const today = denverDate(now);
  const { month, out: all } = await due(origin, now);
  const out = athleteIds ? all.filter((o) => athleteIds.includes(o.athlete.id)) : all;
  for (const [i, { athlete, email }] of out.entries()) {
    if ((await sentToday(today)) >= cap) {
      run.waiting = out.length - i;
      break;
    }
    const id = await claimMonth(athlete.id, month, today, "claimed");
    if (id === null) continue;
    if (await overCap(id, today, cap)) {
      run.waiting = out.length - i;
      break;
    }
    const res = await sendMonthlyEmail(athlete.inviteEmail!, athlete.name, email);
    if (res.sent) {
      await sql`UPDATE progress_sends SET status = 'sent' WHERE id = ${id}`;
      run.sent++;
    } else {
      // Given back, so it can be tried again.
      await sql`DELETE FROM progress_sends WHERE id = ${id}`;
      run.failed++;
    }
    if (gapMs) await new Promise((r) => setTimeout(r, gapMs));
  }
  return run;
}
