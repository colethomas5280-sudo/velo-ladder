import { readStopToken } from "@/lib/reminderToken";
import StopReminderForm from "@/components/StopReminderForm";

export const dynamic = "force-dynamic";

export default async function StopReminderPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return (
    <div className="wrap">
      <div className="appbar">
        <span className="mark">
          <span className="dot" />
          Velo Ladder
        </span>
      </div>
      {readStopToken(token) ? (
        <StopReminderForm token={token} />
      ) : (
        <div className="card pad login-card">
          <h3>This link isn&rsquo;t valid</h3>
          <p>Reply to the reminder email and your coach will turn it off.</p>
        </div>
      )}
    </div>
  );
}
