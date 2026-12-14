import { getScope } from "@/lib/scope";
import { listPendingWins, markWins, sendWins, type WinsOutcome } from "@/lib/progressData";
import { appOrigin } from "@/lib/origin";
import { json, unauthorized, forbidden, badRequest, guard } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The longest line the coach can put on top of an email. */
const MAX_NOTE = 500;

type Refusal = Extract<WinsOutcome, { ok: false }>["reason"];
const REFUSALS: Record<Refusal, string> = {
  nothing: "Nothing left to send there. The list has been refreshed.",
  limit: "Today's progress emails are used up. These can go tomorrow.",
  cannot_email: "No account or email yet. Tell them in person and press Done.",
  not_configured: "Email isn't set up, so nothing was sent.",
  send_failed: "The email didn't go. The wins are still here.",
};

export async function GET() {
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (scope.role !== "coach") return forbidden();
  return guard(async () => json(await listPendingWins()), "Loading the wins failed");
}

export async function POST(request: Request) {
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (scope.role !== "coach") return forbidden();

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;
  const athleteId = typeof body?.athleteId === "string" ? body.athleteId : "";
  const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
  if (action !== "send" && action !== "skip" && action !== "done") return badRequest("Unknown action");
  if (!athleteId || !ids.length) return badRequest("Nothing was chosen");
  const note = typeof body?.note === "string" ? body.note : "";
  if (note.length > MAX_NOTE) return badRequest(`Keep the note under ${MAX_NOTE} characters`);

  return guard(async () => {
    if (action !== "send") {
      const count = await markWins(athleteId, ids, action === "skip" ? "skipped" : "sent");
      return json({ ok: true, count });
    }
    const out = await sendWins({ athleteId, ids, note, origin: appOrigin(request) });
    return out.ok ? json(out) : json({ error: REFUSALS[out.reason] }, 409);
  }, "Updating the wins failed");
}
