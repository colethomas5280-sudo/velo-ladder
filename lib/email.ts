/*
 * Emailing invite and password-reset links.
 *
 * Resend, over its plain HTTP API, from a domain Cole controls
 * (powerpitcherpathway.com). Nothing here throws when it is not set up:
 * `emailConfigured()` is false until both variables exist, and a send that
 * fails comes back as a value so the caller still has the invite link to
 * hand over. Same contract as `lib/sms.ts`, on purpose.
 *
 * The recipient is never taken from a request. The invite and reset routes both
 * pass the athlete's own stored login email, so this cannot be used to send
 * mail from the facility's domain to an address of someone's choosing.
 */

export type EmailResult =
  | { sent: true; to: string }
  | {
      sent: false;
      reason: "not_configured" | "bad_address" | "send_failed";
      detail?: string;
    };

function creds() {
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  return key && from ? { key, from } : null;
}

export function emailConfigured(): boolean {
  return creds() !== null;
}

/**
 * Deliberately modest: one @, a dot in the domain, and no whitespace of any
 * kind. The whitespace rule is the one that matters, since a newline in an
 * address is how a header gets injected.
 */
export function isEmailAddress(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw);
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/*
 * A bare name-and-link email is what phishing looks like to a spam filter, and
 * it also reads cold to a parent. So the note says who it is from, what the app
 * is for, and that it is safe to ignore. Kept short and with one link only.
 */
const SIGNATURE = ["Coach Cole", "FAST Performance, Denver"];

/** First name only, as a note from a coach reads. */
export function inviteEmailContent(name: string, url: string) {
  const first = name.trim().split(/\s+/)[0] || "there";
  const text =
    `Hi ${first},\n\n` +
    `Coach Cole here at FAST Performance. I've added you to Velo Ladder, ` +
    `the app we use to track your velocity and recovery.\n\n` +
    `Set your password here to sign in:\n\n${url}\n\n` +
    `The link works once and expires in 14 days.\n\n` +
    `If you weren't expecting this, you can ignore this email and nothing ` +
    `will happen. Or just reply and let me know.\n\n` +
    SIGNATURE.join("\n");
  const html =
    `<p>Hi ${esc(first)},</p>` +
    `<p>Coach Cole here at FAST Performance. I&rsquo;ve added you to Velo ` +
    `Ladder, the app we use to track your velocity and recovery.</p>` +
    `<p>Set your password here to sign in:</p>` +
    `<p><a href="${esc(url)}">${esc(url)}</a></p>` +
    `<p>The link works once and expires in 14 days.</p>` +
    `<p>If you weren&rsquo;t expecting this, you can ignore this email and ` +
    `nothing will happen. Or just reply and let me know.</p>` +
    `<p>${SIGNATURE.map(esc).join("<br>")}</p>`;
  return { subject: "Set up your Velo Ladder login", text, html };
}

/** First name only. Says what happened, how long it lasts, and that ignoring it is safe. */
export function resetEmailContent(name: string, url: string) {
  const first = name.trim().split(/\s+/)[0] || "there";
  const text =
    `Hi ${first},\n\n` +
    `Someone asked to reset the password on your Velo Ladder account. ` +
    `If that was you, choose a new one here:\n\n${url}\n\n` +
    `The link works once and expires in 1 hour.\n\n` +
    `If it wasn't you, ignore this email and nothing will happen. ` +
    `Your password hasn't changed.\n\n` +
    SIGNATURE.join("\n");
  const html =
    `<p>Hi ${esc(first)},</p>` +
    `<p>Someone asked to reset the password on your Velo Ladder account. ` +
    `If that was you, choose a new one here:</p>` +
    `<p><a href="${esc(url)}">${esc(url)}</a></p>` +
    `<p>The link works once and expires in 1 hour.</p>` +
    `<p>If it wasn&rsquo;t you, ignore this email and nothing will happen. ` +
    `Your password hasn&rsquo;t changed.</p>` +
    `<p>${SIGNATURE.map(esc).join("<br>")}</p>`;
  return { subject: "Reset your Velo Ladder password", text, html };
}

/** Replies go to the first coach address, if there is one. */
function replyTo(): string | null {
  const first = process.env.COACH_EMAILS?.split(",")[0]?.trim();
  return first && isEmailAddress(first) ? first : null;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || "there";
const signoffHtml = `<p>${SIGNATURE.map(esc).join("<br>")}</p>`;
const list = (items: string[]) => `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
const link = (url: string) => `<p><a href="${esc(url)}">${esc(url)}</a></p>`;

export function checkinReminderContent(name: string, checkinUrl: string, stopUrl: string) {
  const first = firstName(name);
  const text =
    `Hi ${first},\n\n` +
    `Quick one: log today's recovery check-in. It takes under a minute.\n\n` +
    `${checkinUrl}\n\n` +
    `${SIGNATURE.join("\n")}\n\n` +
    `Don't want these? Stop them here: ${stopUrl}`;
  const html =
    `<p>Hi ${esc(first)},</p>` +
    `<p>Quick one: log today&rsquo;s recovery check-in. It takes under a minute.</p>` +
    link(checkinUrl) +
    signoffHtml +
    `<p style="font-size:12px;color:#666">Don&rsquo;t want these? ` +
    `<a href="${esc(stopUrl)}">Stop them here</a>.</p>`;
  return { subject: "Log your recovery check-in", text, html };
}

export function unclaimedReminderContent(name: string, url: string) {
  const first = firstName(name);
  const text =
    `Hi ${first},\n\n` +
    `Coach Cole here. Your Velo Ladder account is ready but not set up yet. ` +
    `It's where we track your velocity and recovery.\n\n` +
    `Set your password here:\n\n${url}\n\n` +
    `The link works once and expires in 14 days. If you weren't expecting this, ` +
    `you can ignore it, or reply and let me know.\n\n` +
    SIGNATURE.join("\n");
  const html =
    `<p>Hi ${esc(first)},</p>` +
    `<p>Coach Cole here. Your Velo Ladder account is ready but not set up yet. ` +
    `It&rsquo;s where we track your velocity and recovery.</p>` +
    `<p>Set your password here:</p>` +
    link(url) +
    `<p>The link works once and expires in 14 days. If you weren&rsquo;t expecting ` +
    `this, you can ignore it, or reply and let me know.</p>` +
    signoffHtml;
  return { subject: "Your Velo Ladder login is waiting", text, html };
}

/** Everything both emails share: the gate, the address check and the Resend call. */
async function deliver(
  to: string,
  content: { subject: string; text: string; html: string },
  headers?: Record<string, string>,
): Promise<EmailResult> {
  const c = creds();
  if (!c) return { sent: false, reason: "not_configured" };
  if (!isEmailAddress(to)) return { sent: false, reason: "bad_address" };

  const reply = replyTo();
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      // A hung call would outlive the request and leave the send half recorded.
      signal: AbortSignal.timeout(8_000),
      headers: {
        // The key travels only in this header, never in a log or a response.
        Authorization: `Bearer ${c.key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: c.from,
        to: [to],
        subject: content.subject,
        text: content.text,
        html: content.html,
        ...(reply ? { reply_to: reply } : {}),
        ...(headers ? { headers } : {}),
      }),
    });
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as {
        message?: string;
      } | null;
      return {
        sent: false,
        reason: "send_failed",
        // Resend's own wording is what says "domain is not verified" rather
        // than just "403".
        detail: payload?.message ?? `Resend returned ${res.status}`,
      };
    }
    return { sent: true, to };
  } catch (e) {
    return {
      sent: false,
      reason: "send_failed",
      detail: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Never throws: a failed email must not cost the caller the link it carried. */
export function sendInviteEmail(to: string, name: string, url: string): Promise<EmailResult> {
  return deliver(to, inviteEmailContent(name, url));
}

/** Never throws: a failed email must not cost the caller the answer it owes. */
export function sendResetEmail(to: string, name: string, url: string): Promise<EmailResult> {
  return deliver(to, resetEmailContent(name, url));
}

/** Carries the one-click unsubscribe headers, so mail clients can offer their own stop button. */
export function sendCheckinReminder(
  to: string,
  name: string,
  links: { checkinUrl: string; stopUrl: string; oneClickUrl: string },
): Promise<EmailResult> {
  return deliver(to, checkinReminderContent(name, links.checkinUrl, links.stopUrl), {
    "List-Unsubscribe": `<${links.oneClickUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
}

/** Never throws. No unsubscribe headers: this one is a sign-up nudge, not a recurring mail. */
export function sendUnclaimedReminder(to: string, name: string, url: string): Promise<EmailResult> {
  return deliver(to, unclaimedReminderContent(name, url));
}

export type CoachDigest = {
  date: string;
  missing: string[];
  notSetUp: string[];
  /** Switched-on athletes who have an account, logged or not. */
  signedUp: number;
  url: string;
};

/** The afternoon list. Names go in the body only, so a lock screen shows counts. */
export function coachDigestContent(d: CoachDigest) {
  const subject = d.missing.length
    ? `Recovery check-ins: ${d.missing.length} still to log`
    : !d.signedUp
      ? `Recovery check-ins: ${d.notSetUp.length} still to set up`
      : d.notSetUp.length
        ? "Recovery check-ins: everyone signed up has logged"
        : "Recovery check-ins: everyone has logged";
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC", weekday: "short", month: "short", day: "numeric",
  }).format(new Date(`${d.date}T12:00:00Z`));
  const lists: [string, string[]][] = [
    ["Not logged yet today", d.missing],
    ["Haven't set up their account", d.notSetUp],
  ];
  const good =
    d.missing.length || !d.signedUp
      ? ""
      : d.notSetUp.length
        ? "Everyone signed up has logged today."
        : "Everyone has logged today.";
  const shown = lists.filter(([, names]) => names.length);
  const text = [
    day,
    good,
    ...shown.map(([title, names]) => `${title}:\n${names.map((x) => `- ${x}`).join("\n")}`),
    d.url,
  ]
    .filter(Boolean)
    .join("\n\n");
  const html =
    `<p>${esc(day)}</p>` +
    (good ? `<p>${esc(good)}</p>` : "") +
    shown
      .map(([title, names]) => `<p>${esc(title)}:</p><ul>${names.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`)
      .join("") +
    `<p><a href="${esc(d.url)}">${esc(d.url)}</a></p>`;
  return { subject, text, html };
}

export function sendCoachDigest(to: string, d: CoachDigest): Promise<EmailResult> {
  return deliver(to, coachDigestContent(d));
}

export type WinsEmail = { note: string; lines: string[]; url: string };

/** The congratulation the coach approves. His own line, if any, goes on top. */
export function winsEmailContent(name: string, w: WinsEmail) {
  const first = firstName(name);
  const note = w.note.trim();
  const text =
    [
      `Hi ${first},`,
      note,
      "Here's what you've improved:",
      w.lines.map((l) => `- ${l}`).join("\n"),
      `See your progress since day one:\n${w.url}`,
      SIGNATURE.join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n");
  const html =
    `<p>Hi ${esc(first)},</p>` +
    (note ? `<p>${esc(note).replace(/\n/g, "<br>")}</p>` : "") +
    `<p>Here&rsquo;s what you&rsquo;ve improved:</p>` +
    list(w.lines) +
    `<p>See your progress since day one:</p>` +
    link(w.url) +
    signoffHtml;
  return { subject: "You're making progress", text, html };
}

export type MonthlyEmail = {
  /** "October" */
  month: string;
  wins: string[];
  sessions: number;
  checkins: number;
  url: string;
};

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function monthlyEmailContent(name: string, m: MonthlyEmail) {
  const first = firstName(name);
  const work = [`${count(m.sessions, "session")} logged`, `${count(m.checkins, "check-in")} logged`];
  const text =
    [
      `Hi ${first},`,
      `Here's your ${m.month}:`,
      work.map((l) => `- ${l}`).join("\n"),
      m.wins.length ? `Your wins:\n${m.wins.map((l) => `- ${l}`).join("\n")}` : "",
      `See where you started and where you are:\n${m.url}`,
      SIGNATURE.join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n");
  const html =
    `<p>Hi ${esc(first)},</p>` +
    `<p>Here&rsquo;s your ${esc(m.month)}:</p>` +
    list(work) +
    (m.wins.length ? `<p>Your wins:</p>${list(m.wins)}` : "") +
    `<p>See where you started and where you are:</p>` +
    link(m.url) +
    signoffHtml;
  return { subject: `Your ${m.month} in Velo Ladder`, text, html };
}

export function sendWinsEmail(to: string, name: string, w: WinsEmail): Promise<EmailResult> {
  return deliver(to, winsEmailContent(name, w));
}

export function sendMonthlyEmail(to: string, name: string, m: MonthlyEmail): Promise<EmailResult> {
  return deliver(to, monthlyEmailContent(name, m));
}
