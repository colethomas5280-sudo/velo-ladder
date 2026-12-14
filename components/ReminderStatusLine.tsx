import type { ReminderStatus } from "@/lib/reminders";
import { denverDate } from "@/lib/reminderRules";
import { daysBetween } from "@/lib/velo";

const zone = { timeZone: "America/Denver" } as const;
const TIME = new Intl.DateTimeFormat("en-US", { ...zone, hour: "numeric", minute: "2-digit" });
const DATE = new Intl.DateTimeFormat("en-US", { ...zone, month: "short", day: "numeric" });
/** The job is daily, so this long without one means it has stopped. */
const QUIET_MS = 36 * 3_600_000;

/** What the reminder job last did, so it cannot fail without anyone noticing. */
export default function ReminderStatusLine({
  status,
  now = new Date(),
}: {
  status: ReminderStatus | null;
  now?: Date;
}) {
  if (!status) return <p className="reminder-status">Reminders haven’t run yet.</p>;
  const ran = new Date(status.ranAt);
  const days = daysBetween(denverDate(ran), denverDate(now));
  const day = days === 0 ? "today" : days === 1 ? "yesterday" : DATE.format(ran);
  const when = `${day} at ${TIME.format(ran)}`;

  if (now.getTime() - ran.getTime() > QUIET_MS)
    return (
      <p className="reminder-status warn" role="alert">
        {`Reminders haven’t run since ${when}. Check the cron job in Vercel.`}
      </p>
    );

  const parts = [`Reminders last ran ${when}`];
  if (status.note) parts.push(status.note);
  // A note is the latest run's; an earlier one the same day may still have sent.
  if (!status.note || status.sent || status.failed) {
    const who = status.failedNames.length ? ` (${status.failedNames.join(", ")})` : "";
    parts.push(`${status.sent} sent`, `${status.failed} failed${who}`);
    if (status.skipped) parts.push(`${status.skipped} left out by the daily limit`);
  }
  return (
    <p className={`reminder-status${status.failed || status.note ? " warn" : ""}`}>
      {parts.join(" · ")}
    </p>
  );
}
