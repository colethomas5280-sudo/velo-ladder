import { sql } from "@/lib/db";
import { emailConfigured, isEmailAddress, sendCoachDigest } from "@/lib/email";
import { denverDate } from "@/lib/reminderRules";

/*
 * The coach's afternoon list: who is switched on and has not logged, so they
 * can be told in person. No HTTP lives here.
 */

export type DigestSummary = {
  sent: number;
  failed: number;
  missing: number;
  notSetUp: number;
  note: string;
};

export async function runCoachDigest({
  origin,
  now = new Date(),
}: {
  origin: string;
  now?: Date;
}): Promise<DigestSummary> {
  const today = denverDate(now);
  const out: DigestSummary = { sent: 0, failed: 0, missing: 0, notSetUp: 0, note: "" };
  const rows = (await sql`
    SELECT a.name, a.password_hash IS NOT NULL AS claimed, a.reminder_optout AS stopped,
      EXISTS (SELECT 1 FROM recovery_entries r
              WHERE r.athlete_id = a.id AND r.date = ${today}::date) AS logged
    FROM athletes a
    WHERE a.archived = false AND a.daily_reminder
    ORDER BY lower(a.name)
  `) as { name: string; claimed: boolean; stopped: boolean; logged: boolean }[];
  if (!rows.length) return { ...out, note: "Nobody has the daily reminder switched on." };

  // Still listed after pressing stop, and marked, so the coach knows no email reached them.
  const label = (r: (typeof rows)[number]) => (r.stopped ? `${r.name} (stopped emails)` : r.name);
  const missing = rows.filter((r) => r.claimed && !r.logged).map(label);
  const notSetUp = rows.filter((r) => !r.claimed).map(label);
  out.missing = missing.length;
  out.notSetUp = notSetUp.length;

  // The log is how a list that never arrived gets noticed. No names or addresses in it.
  const notSent = (note: string) => {
    console.error("[coach-digest] not sent:", note);
    return { ...out, note };
  };
  if (!emailConfigured()) return notSent("Email isn't set up, so nothing was sent.");
  const coaches = [
    ...new Set(
      (process.env.COACH_EMAILS ?? "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(isEmailAddress),
    ),
  ];
  if (!coaches.length) return notSent("No coach email is set.");

  // Claimed first: the scheduler can deliver the same run twice.
  const claimed = await sql`
    INSERT INTO coach_digests (sent_on) VALUES (${today}::date)
    ON CONFLICT (sent_on) DO NOTHING RETURNING sent_on
  `;
  if (!claimed.length) return { ...out, note: "Already sent today." };

  for (const to of coaches) {
    const res = await sendCoachDigest(to, {
      date: today,
      missing,
      notSetUp,
      signedUp: rows.length - notSetUp.length,
      url: `${origin}/athletes`,
    });
    if (res.sent) out.sent++;
    else out.failed++;
  }
  if (out.failed) console.error(`[coach-digest] ${out.failed} of ${coaches.length} emails failed`);
  if (!out.sent) await sql`DELETE FROM coach_digests WHERE sent_on = ${today}::date`;
  return out;
}
