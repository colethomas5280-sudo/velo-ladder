import { sql } from "@/lib/db";
import { readStopToken } from "@/lib/reminderToken";
import { json, badRequest } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BAD = "That link isn't valid";

/**
 * Public. Stops one athlete's daily reminder emails, and can do nothing else.
 * The coach's switch is left alone, so the athlete stays on the coach's list.
 */
export async function POST(request: Request) {
  let token = new URL(request.url).searchParams.get("token") ?? "";
  if (!token) {
    const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
    if (typeof body?.token === "string") token = body.token;
  }
  const id = readStopToken(token);
  if (!id) return badRequest(BAD);
  await sql`UPDATE athletes SET reminder_optout = true WHERE id = ${id}`;
  return json({ ok: true });
}

/** A mail app that opens the address gets the confirm page. Opening changes nothing. */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!readStopToken(token)) return badRequest(BAD);
  return Response.redirect(new URL(`/reminders/stop/${token}`, request.url), 302);
}
