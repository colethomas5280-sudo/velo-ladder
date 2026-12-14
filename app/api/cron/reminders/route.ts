import { runReminders } from "@/lib/reminders";
import { appOrigin } from "@/lib/origin";
import { json, unauthorized } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A long send is never cut off by the platform default.
export const maxDuration = 300;

/**
 * Called once a day by Vercel Cron, which sends CRON_SECRET as a bearer token.
 * With no secret set, nothing gets in. Only counts go back, never names.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`)
    return unauthorized();
  const { sent, failed, skipped } = await runReminders({ origin: appOrigin(request) });
  return json({ sent, failed, skipped });
}
