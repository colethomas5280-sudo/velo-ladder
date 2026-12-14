import type { Scope } from "@/lib/types";

/*
 * Where to go after signing in. Only the links we email are honoured, each
 * matched whole, so the login page can never be used to send someone to
 * another site.
 */
const EMAILED = /^\/(checkin(\?a=[A-Za-z0-9-]+)?|athletes\/[A-Za-z0-9-]+\/progress)$/;

export function safeNext(v: unknown): string {
  return typeof v === "string" && EMAILED.test(v) ? v : "/";
}

/** Where the link in the daily reminder leads, for whoever opened it. */
export function checkinDestination(scope: Scope | null, athleteId?: string): string {
  if (!scope)
    return `/login?next=${encodeURIComponent(athleteId ? `/checkin?a=${athleteId}` : "/checkin")}`;
  if (scope.role !== "athlete" || !scope.athleteIds.length) return "/";
  // Siblings can share a parent's address: the link says which one.
  const id = athleteId && scope.athleteIds.includes(athleteId) ? athleteId : scope.athleteIds[0];
  return `/athletes/${id}?checkin=1`;
}
