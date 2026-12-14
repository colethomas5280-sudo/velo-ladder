import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import AppHeader from "@/components/AppHeader";
import ProgressReport from "@/components/ProgressReport";

export const dynamic = "force-dynamic";

export default async function ProgressPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await auth();
  // Emails link here, so signing in has to bring them back.
  if (!session?.user?.email)
    redirect(`/login?next=${encodeURIComponent(`/athletes/${id}/progress`)}`);

  return (
    <div className="wrap">
      <AppHeader email={session.user.email} />
      <ProgressReport athleteId={id} />
    </div>
  );
}
