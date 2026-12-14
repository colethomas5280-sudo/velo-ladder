import { daysBetween } from "@/lib/velo";

/*
 * When a reminder is due. Pure, so both the sending job and the homepage line
 * can use it. The server clock is UTC, so every "today" here is Denver's.
 */

export const UNCLAIMED_DAYS = [3, 7, 14] as const;
/** Reminder emails a day. Resend allows 100, and invites and resets share them. */
export const DAILY_CAP = 70;
/** Gap between sends. Resend allows 10 requests a second. */
export const SEND_GAP_MS = 150;

const DENVER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function denverDate(at: Date): string {
  const p = Object.fromEntries(DENVER.formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** How many of the unclaimed reminder days have arrived: 0 to 3. */
export function unclaimedStage(invitedAt: Date, now: Date): number {
  const days = daysBetween(denverDate(invitedAt), denverDate(now));
  return UNCLAIMED_DAYS.filter((d) => days >= d).length;
}
