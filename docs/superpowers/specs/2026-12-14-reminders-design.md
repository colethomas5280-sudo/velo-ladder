# Email reminders — design

**Date:** 2026-12-14
**Status:** implemented 2026-12-14
**Builds on:** the invite email (`lib/email.ts`), the invite/join flow (`lib/data.ts`
`createInvite` / `consumeInvite`), recovery check-ins (`recovery_entries`)

## What this is

To hold athletes to their program, the app sends two kinds of reminder email on its own:

1. **Recovery check-in** — a daily nudge to athletes Cole has switched on who have not
   logged that day.
2. **Unclaimed account** — a nudge to athletes who were invited and have not set a
   password, on days 3, 7 and 14.

A third email goes to the coach each afternoon, listing who has not logged, so they can
be told in person.

Nothing in the app runs on a schedule today, so this adds that too.

## Decisions

| Decision | Choice | Who decided |
|---|---|---|
| Who gets the daily reminder | Only athletes Cole switches on. Everyone starts off | Cole |
| Unclaimed schedule | Days 3, 7, 14 after the invite, then stop | Cole |
| Send time | About noon, Denver | Cole |
| Scheduler | Vercel Cron, one job a day | Approved in the plan |
| Daily cap | 70 reminder emails, leaving at least 30 of Resend's 100 for invites and resets | Approved in the plan |
| Athletes already pending at launch | Their 3/7/14 count starts the day setup is run | Approved in the plan |
| The stop link | Stops the emails only. The athlete stays on the coach's list, marked, and only the coach can turn emails back on | Cole |
| Sign-up link in a reminder | The same link, with its expiry pushed out 14 days. A new one only if the old one has expired | Approved in the plan |

## A corrected email kills the old link

Added during the build. When an athlete who has not set up their account has an existing
login email changed or removed, their invite link is replaced, so a mistyped recipient
cannot use it. "Keeping the same link" above applies only while the address is unchanged.
Adding a first email keeps the link.

## The coach's afternoon list

Added 2026-12-14 at Cole's request.

`GET /api/cron/coach-digest`, a second Vercel Cron job at `0 21 * * *`: between **2 and
3 PM** Denver in winter, **3 and 4 PM** in summer. Same `CRON_SECRET`.

- **To:** every address in `COACH_EMAILS`.
- **Lists,** by full name: athletes with the daily reminder switched on who have set up
  their account and have no check-in dated today; then, separately, switched-on athletes
  who have not set up their account.
- **Opted out:** an athlete who used the stop link stays on these lists, with
  "(stopped emails)" after the name.
- **Every day,** weekends included. If nobody is missing it says everyone has logged, so
  a quiet day still shows the job is running. With nobody switched on it sends nothing.
- **Once a day:** the date is claimed in `coach_digests` before sending, and released if
  no email got through. If only some coaches got it, the date stays claimed, so nobody
  gets it twice.
- **Addresses** in `COACH_EMAILS` are lowercased and each is mailed once.
- **Failures are logged** (email not set up, no coach address, or any send failing),
  without names or addresses.
- The subject carries counts only, never names.

## When it runs

`vercel.json` schedules `GET /api/cron/reminders` at `0 18 * * *` (UTC). On the free
plan Vercel runs it once a day, at some point within that hour, so it arrives between
**noon and 1 PM** Denver in summer and **11 AM and noon** in winter.

"Today" is always the **Denver** calendar date, worked out with the `America/Denver`
zone. The server clock is UTC and must not be used for it.

The route runs only for a request carrying `Authorization: Bearer <CRON_SECRET>`, which
Vercel adds by itself. With `CRON_SECRET` unset the route refuses every request.

## Recovery check-in reminder

Sent to an athlete only if all of these hold:

- the daily reminder switch is on;
- has not opted out with the stop link;
- not archived;
- has set a password and has a login email;
- has no recovery check-in dated today (one the coach entered for them counts).

**The switch.** A **Daily reminder** checkbox column on the Athletes page. Only a coach
can change it through the app. It can be ticked before the athlete has an account;
nothing sends until they do, and the column says "after sign-up" until then. A row's box
is disabled while its change is saving.

**An opt-out.** A switched-on athlete who used the stop link shows "stopped emails" and a
**Turn emails back on** button. Only that button lifts the opt-out; unticking and ticking
the box again does not.

**The email.**

> Subject: Log your recovery check-in
>
> Hi {first name},
>
> Quick one: log today's recovery check-in. It takes under a minute.
>
> {check-in link}
>
> Coach Cole
> FAST Performance, Denver
>
> Don't want these? Stop them here: {stop link}

**The check-in link** is `/checkin?a={athlete}`. A signed-in athlete lands on their
Recovery tab with the check-in form open (not opened if today is already logged). The id
matters when siblings share a parent's address, and is only honoured for an athlete on
that account. A signed-out athlete signs in first and is then taken there. The login page
follows a return address only when it is exactly the check-in link, so it cannot be used
to send someone to another site.

**The stop link** is `/reminders/stop/{token}`. The token is the athlete's id signed with
`AUTH_SECRET` (HMAC), so it cannot be guessed or altered, and it can do one thing: turn
off that athlete's daily reminder emails. It sets their opt-out and leaves the coach's
switch alone. The page asks for one click of a button, because email scanners open links on
their own and opening it must change nothing. The email
also carries the standard one-click unsubscribe headers, which show Gmail's own
**Unsubscribe** button and help keep the mail out of spam.

## Unclaimed account reminder

Sent to an athlete only if all of these hold:

- not archived;
- has a login email and no password (the opt-out does not apply here);
- has been invited (an athlete Cole never invited gets nothing);
- has reached a day (3, 7, 14) that has not been reminded yet.

Days are Denver calendar days since the invite was made, by email, text or copied link.
A new invite restarts the count. To stop the reminders for one athlete, clear their
login email or remove them from the roster. If the job misses some days, the athlete gets **one**
reminder and the missed ones are skipped, never several in a row.

Just before sending, the invite's expiry is moved to 14 days from now, keeping the same
link, so the original email or text still works. If it had already expired, a new link
is made.

> Subject: Your Velo Ladder login is waiting
>
> Hi {first name},
>
> Coach Cole here. Your Velo Ladder account is ready but not set up yet. It's where we
> track your velocity and recovery.
>
> Set your password here:
>
> {sign-up link}
>
> The link works once and expires in 14 days. If you weren't expecting this, you can
> ignore it, or reply and let me know.
>
> Coach Cole
> FAST Performance, Denver

## Sending rules

- **Never twice a day.** Before each send the job writes a row to `reminder_sends`,
  which allows one per athlete, kind and date. If the row is already there, it skips.
  So a job that runs twice cannot double-send.
- **Cap.** At most 70 a day. Unclaimed reminders go first, then daily ones, least
  recently reminded first, so the same athletes are not always the ones left out. The
  number left out is recorded.
- **Pace.** One at a time, with a short gap, well inside Resend's limit of 10 a second.
- **Failures.** One failed email does not stop the rest. A failed unclaimed reminder
  does not count, so it is tried again the next day.
- **Email not set up.** Nothing is sent and the run records why.

## What Cole sees

A line at the top of the homepage, coach only:

> Reminders last ran today at 12:14 PM · 12 sent · 0 failed

It names anyone whose email failed, says when the cap left people out, and turns into a
warning if the job has not run for more than 36 hours.

The line covers the whole Denver day of the latest run, so a second run the same day does
not hide the first: sent and failed are added up and each failed name appears once. The
number left out by the cap and any note come from the latest run. A note is shown beside
the counts when anything was sent or failed that day.

## Database (schemas v31 and v32)

v31:

- `athletes.daily_reminder boolean NOT NULL DEFAULT false`
- `athletes.invite_sent_at timestamptz`, set by `createInvite`
- `athletes.invite_reminders int NOT NULL DEFAULT 0`, how many of the three days are
  done; reset by `createInvite`
- `reminder_sends` (athlete, kind, date, status), rows older than 60 days removed
- `reminder_runs` (time, sent, failed, failed names, left out by the cap, note)

v32:

- `athletes.reminder_optout boolean NOT NULL DEFAULT false`, set by the stop link
- `coach_digests` (date), one row per day the coach's list went out

At setup, pending athletes with an invite and no `invite_sent_at` get it set to now.
That is the launch rule above, and running setup again changes nothing. The new tables
go above the row-level-security block, which must stay last.

## Code

| Piece | Job |
|---|---|
| `lib/reminders.ts` | Decide who is due, claim, send, record. No HTTP |
| `lib/reminderToken.ts` | Sign and check stop links |
| `lib/email.ts` | The two new emails, plus optional headers on a send |
| `app/api/cron/reminders/route.ts` | Check the secret, call `lib/reminders.ts` |
| `lib/coachDigest.ts`, `app/api/cron/coach-digest/route.ts` | The coach's afternoon list |
| `app/api/reminders/stop/route.ts` | Public, sets one athlete's opt-out |
| `app/reminders/stop/[token]/page.tsx` | The confirm button |
| `app/checkin/page.tsx` | Sends the athlete to their check-in |
| `AthletesTable`, `LoginForm`, `AthleteProfile`, `Dashboard` | Switch, return address, open the form, status line |

The athlete `PATCH` route accepts `dailyReminder` from a coach only, the same way it
treats the CNS band, and `reminderOptOut` from a coach only and only as `false`.
`canSeeAthlete` is not touched.

## Testing

Written before the code. The cases that matter most:

- each condition above, on its own, stops a send;
- the Denver date near midnight UTC, in both summer and winter;
- days 3, 7 and 14, a missed day, a new invite and no invite at all;
- running the job twice sends once;
- the cap, and who is left out;
- no secret or a wrong secret sends nothing;
- an altered stop token changes nothing, and opening the page changes nothing;
- a stop click changes one flag on one athlete, and is honoured in the middle of a run;
- upgrading an existing database, not only building a fresh one.

I cannot test the real schedule from here. After deploy, Vercel's Cron Jobs settings may
offer a **Run** button (its docs do not mention one). Without it, the first real proof is
the homepage line after noon.

## Cole's steps at launch

1. Look over the pending invites on the homepage. Everyone listed with an email will be
   emailed, so remove any test or old athletes on the Athletes page first.
2. In Vercel, add the environment variable `CRON_SECRET` (at least 16 characters, type
   Secret). Add it **before** pushing: a deploy only picks up variables set before it.
3. Push from GitHub Desktop, then run setup **right away** and check it reports
   `schemaVersion` 32. Until it runs, the new columns and tables are not there and the
   reminder jobs and stop links fail.
4. Tick **Daily reminder** for the athletes you want. Try it on yourself first with a
   test athlete using your own second email.
5. Press **Run** on the cron job in Vercel if it is there, or wait until after noon, then
   check the email and the homepage line. Either way it is a real run: every athlete who
   is due gets their email.

## Not included

Text message reminders, reminders to parents, choosing who is on the coach's list apart from the reminder switch, a choice of time per athlete, reminders
for velocity sessions or movement screens, and reports on who is missing check-ins.
