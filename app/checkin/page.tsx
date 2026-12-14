import { redirect } from "next/navigation";
import { getScope } from "@/lib/scope";
import { checkinDestination } from "@/lib/checkin";

export const dynamic = "force-dynamic";

export default async function CheckinPage({
  searchParams,
}: {
  searchParams: Promise<{ a?: string }>;
}) {
  const { a } = await searchParams;
  redirect(checkinDestination(await getScope(), a));
}
