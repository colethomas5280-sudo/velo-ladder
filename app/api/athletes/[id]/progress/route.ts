import { getScope, canSeeAthlete } from "@/lib/scope";
import { athleteProgress } from "@/lib/progressData";
import { json, unauthorized, forbidden, notFound, guard } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** "Since day one": the athlete's own figures, for them or the coach. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const scope = await getScope();
  if (!scope) return unauthorized();
  if (!canSeeAthlete(scope, id)) return forbidden();
  return guard(async () => {
    const out = await athleteProgress(id);
    return out ? json(out) : notFound();
  }, "Loading the progress report failed");
}
