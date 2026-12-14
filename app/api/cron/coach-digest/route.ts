import { runCoachDigest } from "@/lib/coachDigest";
import { appOrigin } from "@/lib/origin";
import { json, unauthorized } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A long send is never cut off by the platform default.
export const maxDuration = 300;

/** Vercel Cron, once a day. Same secret as the reminders; only counts go back. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`)
    return unauthorized();
  const { sent, failed, missing, notSetUp } = await runCoachDigest({ origin: appOrigin(request) });
  return json({ sent, failed, missing, notSetUp });
}
