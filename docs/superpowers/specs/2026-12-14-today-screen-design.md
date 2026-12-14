# The athlete's Today screen

Status: written 2026-12-14, waiting for Cole's review. To be built after progress reports,
because "Latest win" comes from them.

## What it is for

Get athletes to do the work without the coach chasing them. When they open the app they see
what is due, and they get an answer back the moment they do it.

## Where it lives

`/athletes/{id}/today`.

- Athletes land here after signing in, instead of on their profile.
- The link in the daily reminder email opens it with the check-in form up.
- The coach can open any athlete's, to see what that athlete sees.
- "See your full profile" leads to the profile, which keeps everything it has now.

Access uses the existing `canSeeAthlete`, unchanged. The screen shows only the athlete's own
data: no coach benchmarks, no screen notes, no comparison with other athletes.

## What is on it

In this order:

| Block | Shows |
|---|---|
| Today's check-in | Due: a "Log check-in" button. Done: the call for today, with an edit link |
| Streak | Days in a row, and the last seven days as dots |
| Next target | How far the last session was from the athlete's best, and a button to log a throwing session |
| Latest win | The most recent win the coach sent. Hidden until there is one |

## The streak

- Every day counts, days off included. "They should see that even off days affect their
  recovery" (Cole).
- A day counts if its check-in was saved that day or the next, Denver time. Filling in last
  week today does not repair a streak.
- A missed day starts it over. Before today's check-in the screen shows the run through
  yesterday and says that logging today keeps it going.

## Today's call

The app already tells athletes to stop or ease off from Cole's arm protocol
(`lib/setback.ts`). Two rules are added to that same function, so the Today screen and the
profile can never give different answers.

**Backing off means dropping one level from what was planned** (Cole): a max-effort day
becomes a hybrid (medium intent) day, and a hybrid day becomes recovery. The app does not
know the plan yet, so on a "Very sore" day, or after three low days in a row, the athlete
checks with the coach, who does. "Extremely sore" is always recovery.

The first rule that applies wins:

| When | Title | Status |
|---|---|---|
| Open pain flag, pain limits movement | Stop throwing | Exists |
| Open pain flag, pain does not limit | Recovery day | Exists |
| Open velocity-drop flag | Deload week | Exists |
| Sore arm long enough to have escalated | Take the day off, or Recovery day | Exists |
| General soreness "Extremely sore" | Recovery day | New |
| Arm very sore, first day | Recovery day | Exists |
| Threw yesterday, arm not sore | Recovery day | Exists |
| General soreness "Very sore" | Check with your coach | New |
| Three or more low days in a row | Check with your coach | New |
| Arm very sore, second day | Your call on intensity | Exists |
| Arm a little sore | Hybrid day | Exists |
| Today is a low day | Listen to your body | New |
| Otherwise | Green light | Exists |

- On a "Very sore" day, or after three low days in a row, "Check with your coach" is also
  added under any call that wins over it, except Stop throwing. A very sore athlete is often
  one who threw yesterday.
- A **low day** is a recovery score under 50, which the app already counts as low. A day
  with no check-in breaks the run.
- The new rules apply only once **today** is checked in. An old entry never triggers them.
- Before today's check-in, the screen shows no call. An open pain or velocity-drop flag
  still shows, because only the coach or the app's own rules lift it.

New wording:

- **Extremely sore:** "You said you're extremely sore. Recovery work only today, whatever
  was planned, and tell your coach."
- **Very sore:** "You said you're very sore. Check with your coach before you throw today.
  They'll tell you what to drop down to."
- **Low days in a row:** "That's 3 low recovery days in a row, so something needs to change.
  Check with your coach before you throw today."
- **One or two low days:** "Today's recovery score is low. One rough day is normal. Warm up,
  see how you feel, and adjust." Shown calmly, not as a warning.

"Today" is the Denver date. The status route currently uses the server's date, which is
already tomorrow from about 5 PM in Denver, so a session logged that day can read as
"You threw yesterday". This fixes it.

## Next target

- The 5 oz ball, on the tracker (mound or pulldown) of the most recent session that has 5 oz
  throws.
- Best is the fastest single 5 oz throw on that tracker, the 80% primer excluded.
- Behind the best: "1.2 mph off your best", with both numbers.
- Last session set the best: "Your best is 86.0. Go beat it."
- Only one session: it is shown as the starting point.
- No 5 oz throws yet: "Log your first session".

## Latest win

The newest win the coach sent, or marked as told in person, from progress reports. Skipped
wins never show. Body weight wins stay hidden when "Celebrate weight gain" is off.

## Database

No changes. The streak comes from the time each check-in was first saved, which is already
stored and is not changed by editing.

## Code units

| Unit | Does |
|---|---|
| `lib/today.ts` | Pure: the streak and the next target |
| `lib/setback.ts` | `guidance` gains the two rules and the "Listen to your body" level |
| Status route | Passes the Denver date to `guidance` |
| Today page and component | The screen, using the existing check-in and session forms |
| `lib/checkin.ts` | The reminder link leads to the Today screen |

## Testing

Each rule gets a case just meeting it and just missing it, and the order of the table gets
cases where two rules apply at once. The streak gets cases for a day off, a missed day, a
late entry and the change of day in Denver. The page is added to the existing sweep that
checks what each role can receive.

## Not included

Notifications, a team consistency board, parent views, a throwing schedule, and telling the
coach which athletes were told to back off.

**Later:** once programming is in the app, the screen can name the exact day to drop to
instead of asking the athlete to work it out.
