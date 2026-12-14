import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import AppHeader from "@/components/AppHeader";
import AthleteProfile from "@/components/AthleteProfile";

export const dynamic = "force-dynamic";

export default async function AthletePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ checkin?: string }>;
}) {
  const { id } = await params;
  const { checkin } = await searchParams;
  const session = await auth();
  if (!session?.user?.email) redirect("/login");

  return (
    <div className="wrap">
      <AppHeader email={session.user.email} />
      <AthleteProfile athleteId={id} openCheckin={checkin === "1"} />
    </div>
  );
}
