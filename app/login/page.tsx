import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import LoginForm from "@/components/LoginForm";
import { safeNext } from "@/lib/checkin";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const next = safeNext((await searchParams).next);
  const session = await auth();
  if (session?.user) redirect(next);
  return (
    <div className="login-wrap">
      <LoginForm next={next} />
    </div>
  );
}
