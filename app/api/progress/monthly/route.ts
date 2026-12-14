import { getScope } from "@/lib/scope";
import { listMonthly, sendMonthly, skipMonthly } from "@/lib/progressData";
import { appOrigin } from "@/lib/origin";
import { json, unauthorized, forbidden, badRequest, guard } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (scope.role !== "coach") return forbidden();
  return guard(
    async () => json(await listMonthly({ origin: appOrigin(request) })),
    "Loading the monthly summaries failed",
  );
}

export async function POST(request: Request) {
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (scope.role !== "coach") return forbidden();

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;
  const athleteId = typeof body?.athleteId === "string" ? body.athleteId : "";
  if (action !== "send" && action !== "skip") return badRequest("Unknown action");
  const athleteIds = Array.isArray(body?.athleteIds)
    ? body.athleteIds.filter((id): id is string => typeof id === "string")
    : [];
  if (action === "skip" ? !athleteId : !athleteIds.length) return badRequest("Nothing was chosen");

  return guard(async () => {
    if (action === "skip") return json({ ok: await skipMonthly(athleteId) });
    const run = await sendMonthly({ origin: appOrigin(request), athleteIds });
    return run.configured ? json(run) : json({ error: "Email isn't set up, so nothing was sent." }, 409);
  }, "Updating the monthly summaries failed");
}
