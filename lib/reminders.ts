import { sql } from "@/lib/db";
import { randomToken, INVITE_TTL_DAYS } from "@/lib/data";
import {
  emailConfigured,
  sendCheckinReminder,
  sendUnclaimedReminder,
  type EmailResult,
} from "@/lib/email";
import { DAILY_CAP, SEND_GAP_MS, denverDate, unclaimedStage } from "@/lib/reminderRules";
import { stopToken } from "@/lib/reminderToken";
import { shiftDate } from "@/lib/velo";

/*
 * The daily reminder job. No HTTP lives here.
 *
 * Every send is claimed first as one row per athlete, kind and Denver day. The
 * scheduler can deliver the same run twice, and the unique key is what keeps
 * that from emailing anyone twice.
 */

export type RunSummary = {
  sent: number;
  failed: number;
  skipped: number;
  failedNames: string[];
  note: string;
};
export type ReminderStatus = RunSummary & { ranAt: string };

const KEEP_DAYS = 60;

type Job = {
  athleteId: string;
  name: string;
  kind: "daily" | "unclaimed";
  /** Null when there turned out to be nothing to send. */
  send: (origin: string) => Promise<EmailResult | null>;
};

async function unclaimedDue(now: Date, today: string): Promise<Job[]> {
  const rows = (await sql`
    SELECT a.id, a.name, a.invite_sent_at, a.invite_sent_at::text AS sent_exact, a.invite_reminders
    FROM athletes a
    WHERE a.archived = false AND a.password_hash IS NULL
      AND coalesce(a.invite_email, '') <> ''
      AND a.invite_token IS NOT NULL AND a.invite_sent_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM reminder_sends s
        WHERE s.athlete_id = a.id AND s.kind = 'unclaimed' AND s.sent_on = ${today}::date)
    ORDER BY a.invite_sent_at, a.id
  `) as {
    id: string;
    name: string;
    invite_sent_at: string | Date;
    sent_exact: string;
    invite_reminders: number;
  }[];

  return rows.flatMap((a): Job[] => {
    const stage = unclaimedStage(new Date(a.invite_sent_at), now);
    if (stage <= a.invite_reminders) return [];
    return [{
      athleteId: a.id,
      name: a.name,
      kind: "unclaimed",
      send: async (origin) => {
        // Keep the link they already have alive; make a new one only if it died.
        // The address is read back here, not from the list above: a coach may
        // have corrected it since, and this link sets the account's password.
        // Nothing happens if a new invite was made since: it starts its own
        // count. The time is compared as the database wrote it, because a JS
        // Date drops the microseconds and would never match.
        const [link] = (await sql`
          UPDATE athletes
          SET invite_token = CASE WHEN invite_expires > now() THEN invite_token ELSE ${randomToken()} END,
              invite_expires = now() + ${`${INVITE_TTL_DAYS} days`}::interval
          WHERE id = ${a.id} AND archived = false AND password_hash IS NULL AND invite_token IS NOT NULL
            AND coalesce(invite_email, '') <> ''
            AND invite_sent_at = ${a.sent_exact}::text::timestamptz
          RETURNING invite_token, invite_email
        `) as { invite_token: string; invite_email: string }[];
        if (!link) return null;
        const res = await sendUnclaimedReminder(link.invite_email, a.name, `${origin}/join/${link.invite_token}`);
        // Keyed on the token read above, which belongs to the invite checked
        // there. A new invite made during the send has another, so its count
        // stays at zero.
        if (res.sent)
          await sql`UPDATE athletes SET invite_reminders = ${stage}
                    WHERE id = ${a.id} AND invite_token = ${link.invite_token}`;
        return res;
      },
    }];
  });
}

async function dailyDue(today: string): Promise<Job[]> {
  const rows = (await sql`
    SELECT a.id, a.name FROM athletes a
    WHERE a.archived = false AND a.daily_reminder AND NOT a.reminder_optout
      AND a.password_hash IS NOT NULL AND coalesce(a.invite_email, '') <> ''
      AND NOT EXISTS (SELECT 1 FROM recovery_entries r
        WHERE r.athlete_id = a.id AND r.date = ${today}::date)
      AND NOT EXISTS (SELECT 1 FROM reminder_sends s
        WHERE s.athlete_id = a.id AND s.kind = 'daily' AND s.sent_on = ${today}::date)
    ORDER BY (SELECT max(s.sent_on) FROM reminder_sends s
              WHERE s.athlete_id = a.id AND s.kind = 'daily') ASC NULLS FIRST,
             a.created_at, a.id
  `) as { id: string; name: string }[];

  return rows.map((a) => ({
    athleteId: a.id,
    name: a.name,
    kind: "daily",
    send: async (origin) => {
      // Asked again at send time: since the list was made they may have logged,
      // pressed stop, been removed or had their address corrected.
      const [still] = (await sql`
        SELECT a.invite_email FROM athletes a
        WHERE a.id = ${a.id} AND a.archived = false AND a.daily_reminder AND NOT a.reminder_optout
          AND a.password_hash IS NOT NULL AND coalesce(a.invite_email, '') <> ''
          AND NOT EXISTS (SELECT 1 FROM recovery_entries r
            WHERE r.athlete_id = a.id AND r.date = ${today}::date)
      `) as { invite_email: string }[];
      if (!still) return null;
      const token = stopToken(a.id);
      return sendCheckinReminder(still.invite_email, a.name, {
        checkinUrl: `${origin}/checkin?a=${a.id}`,
        stopUrl: `${origin}/reminders/stop/${token}`,
        oneClickUrl: `${origin}/api/reminders/stop?token=${token}`,
      });
    },
  }));
}

async function usedOn(today: string): Promise<number> {
  const [{ n }] = (await sql`
    SELECT count(*)::int AS n FROM reminder_sends WHERE sent_on = ${today}::date
  `) as { n: number }[];
  return n;
}

async function claim(athleteId: string, kind: Job["kind"], today: string): Promise<string | null> {
  const [row] = (await sql`
    INSERT INTO reminder_sends (athlete_id, kind, sent_on)
    VALUES (${athleteId}, ${kind}, ${today}::date)
    ON CONFLICT (athlete_id, kind, sent_on) DO NOTHING
    RETURNING id
  `) as { id: string | number }[];
  return row ? String(row.id) : null;
}

async function record(out: RunSummary, now: Date) {
  await sql`
    INSERT INTO reminder_runs (ran_at, sent, failed, skipped, failed_names, note)
    VALUES (${now.toISOString()}, ${out.sent}, ${out.failed}, ${out.skipped},
            ${JSON.stringify(out.failedNames)}::jsonb, ${out.note})
  `;
}

export async function runReminders({
  origin,
  now = new Date(),
  cap = DAILY_CAP,
  gapMs = SEND_GAP_MS,
}: {
  origin: string;
  now?: Date;
  cap?: number;
  gapMs?: number;
}): Promise<RunSummary> {
  const today = denverDate(now);
  const out: RunSummary = { sent: 0, failed: 0, skipped: 0, failedNames: [], note: "" };

  await sql`DELETE FROM reminder_sends WHERE sent_on < ${shiftDate(today, -KEEP_DAYS)}::date`;
  await sql`DELETE FROM reminder_runs
            WHERE ran_at < ${new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString()}`;

  if (!emailConfigured()) {
    out.note = "Email isn't set up, so nothing was sent.";
    await record(out, now);
    return out;
  }

  const jobs = [...(await unclaimedDue(now, today)), ...(await dailyDue(today))];
  for (const job of jobs) {
    try {
      if ((await usedOn(today)) >= cap) {
        out.skipped++;
        continue;
      }
      const claimId = await claim(job.athleteId, job.kind, today);
      if (claimId === null) continue;
      const res = await job.send(origin);
      if (res === null) {
        await sql`DELETE FROM reminder_sends WHERE id = ${claimId}`;
        continue;
      }
      await sql`UPDATE reminder_sends SET status = ${res.sent ? "sent" : "failed"} WHERE id = ${claimId}`;
      if (res.sent) out.sent++;
      else {
        out.failed++;
        out.failedNames.push(job.name);
      }
      if (gapMs) await new Promise((r) => setTimeout(r, gapMs));
    } catch (e) {
      // No address or link in the log line.
      console.error("[reminders] send failed", job.kind, e instanceof Error ? e.message : e);
      out.failed++;
      out.failedNames.push(job.name);
    }
  }
  await record(out, now);
  return out;
}

/**
 * The Denver day of the latest run, all runs together: a second delivery finds
 * nothing left to do and must not hide what the first one did. Sent and failed
 * add up. The cap's leftovers and the note are the latest run's, because a
 * later run counts the same people again.
 *
 * Null when it has never run, or before setup has created the table.
 */
export async function lastReminderRun(): Promise<ReminderStatus | null> {
  try {
    // Newest first. Old runs are cleared out, so this stays a short list.
    const runs = (await sql`
      SELECT ran_at, sent, failed, skipped, failed_names, note
      FROM reminder_runs ORDER BY ran_at DESC, id DESC
    `) as Record<string, unknown>[];
    const [latest] = runs;
    if (!latest) return null;
    const ranAt = new Date(latest.ran_at as string);
    const day = denverDate(ranAt);
    const today = runs.filter((r) => denverDate(new Date(r.ran_at as string)) === day);
    const total = (key: "sent" | "failed") => today.reduce((sum, r) => sum + Number(r[key]), 0);
    return {
      ranAt: ranAt.toISOString(),
      sent: total("sent"),
      failed: total("failed"),
      skipped: Number(latest.skipped),
      // Oldest run first, each name once.
      failedNames: [...new Set(today.reverse().flatMap((r) => (r.failed_names as string[]) ?? []))],
      note: String(latest.note ?? ""),
    };
  } catch {
    return null;
  }
}
