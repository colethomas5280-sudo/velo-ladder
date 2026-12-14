import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * The "stop these reminders" link. It is the athlete's id plus a signature, so
 * it needs no database column, cannot be guessed or moved to another athlete,
 * and can do exactly one thing. It does not expire: an unsubscribe link in an
 * old email has to keep working.
 */
function sign(athleteId: string): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  return createHmac("sha256", secret).update(`stop-daily-reminder:${athleteId}`).digest("base64url");
}

export const stopToken = (athleteId: string) => `${athleteId}.${sign(athleteId)}`;

export function readStopToken(token: string): string | null {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const want = Buffer.from(sign(id));
  return given.length === want.length && timingSafeEqual(given, want) ? id : null;
}
