# Progress reports and congratulations

Status: approved by Cole 2026-12-14. To be planned and built after the email reminders.

## What it is for

Show athletes proof that the program is working. Three things:

1. **Wins:** when an athlete improves, a congratulation email that Cole approves first.
2. **A "Since day one" page:** where they started and the best they have reached.
3. **A monthly summary email** that links to that page.

## What counts as a win

Only improvements dated on or after launch day. Earlier history is the starting line, so
nobody opens this to a backlog of old records.

### Velocity

Every ball weight counts (3, 4, 5, 6 and 7 oz), mound and pulldown kept separate. "Progress
is progress" (Cole). The first box of each column is the 80% primer and never counts, as
everywhere else in the app.

- **New top speed:** higher than every earlier throw with that ball on that tracker.
- **New best average:** a session's average with a ball beats every earlier session's. A
  session needs at least 3 counted throws with that ball to have an average.

Any gain counts, as long as it shows at one decimal place. Several gains from one session
go in the same email, 5 oz first.

Each shows both numbers and the gain in mph and percent: "84.2 to 86.0, up 1.8 mph (2.1%)".
An athlete's first session with a ball on a tracker is their starting point, not a win.

### Body weight

From the weight in daily check-ins.

- **Starting weight:** the average of the weigh-ins in the first 14 days that hold at least
  3 of them.
- **Current weight:** the average of the weigh-ins in the last full week, Monday to Sunday,
  Denver time. A week with fewer than 3 is not judged.
- **Win:** each further 5 lb of current over starting (5, 10, 15 and so on). Each milestone
  is announced once, even if the weight dips and comes back.
- Judged once a week, so at most one weight win per athlete per week.

**Celebrate weight gain** is a switch per athlete, on the roster beside "Daily reminder".
It is **on by default**, since most of Cole's athletes are underweight, and only the coach
can set it. Off means no weight wins for that athlete; velocity and screen wins still
appear. Turning it back on offers only the highest milestone reached, not each one missed.
The switch also hides body weight from that athlete's monthly email and "Since day one"
page, so nothing congratulates a gain that was not wanted.

### Screens

- **Movement test cleared:** the test had at least one deviation on the previous screen and
  has none now, with every one of those readings actually re-checked. A reading left blank
  does not count. A painful finding is never a pass. On the arm tests, only the throwing
  arm counts, as the screen already does.
- **Pitching Inhibitor cleared:** marked on the previous assessment and not on the latest.

## Approving and sending

The homepage gets **Wins to send** (coach only), grouped by athlete. Each win can be
skipped. An optional line from Cole goes at the top of the email. **Send** emails that
athlete's remaining wins as one message.

- Pending wins are worked out from the data each time, never stored as a queue. A mistyped
  velocity that gets corrected simply disappears.
- What is sent or skipped is remembered, so it is never offered again. A later, higher
  number is offered as a new win, measured from the last one sent or skipped.
- An athlete with no account or no email is listed with "tell them in person" and a
  **Done** button.
- The email goes only to the athlete's stored login email.

## The "Since day one" page

`/athletes/{id}/progress`, for the athlete and the coach, linked from the profile.

| Section | Shows |
|---|---|
| Velocity | Each tracker and ball weight, 5 oz first: starting and best top speed and average |
| Body weight | Starting weight and current weekly average |
| Movement | Tests cleared since the first screen |
| Pitching Inhibitors | Those cleared since the first assessment |
| Work put in | Sessions logged and check-ins since starting |

Velocity shows **start and best**, labelled as such, not the latest session, so an off day
is never presented as lost progress. It uses the athlete's own numbers only: no coach
benchmarks, no screen notes, no comparison with other athletes.

## Monthly summary

On the first of the month the homepage offers last month's summaries: each athlete's wins
for the month, sessions and check-ins logged, and a link to their page. Cole can read one,
skip anyone, and press **Send all**. Athletes with an account and at least one session or
check-in last month are included. Nothing sends by itself.

## Limits

The email plan allows 100 a day, and reminders may use 70. Progress emails stop at 25 a
day. Anything over stays waiting, and the homepage says so.

## Database (schema v33)

- `athletes.celebrate_weight_gain`: boolean, on by default
- `progress_marks`: athlete, metric (for example `velo:mound:5:top`, `weight`,
  `screen:{test}:{date}`), value, status (`sent` or `skipped`), time
- `progress_sends`: athlete, kind (`wins` or `monthly`), period, date, for the daily limit
  and so a month is never sent twice
- `progress_launch`: one row, the launch date, written by the first setup run

Row level security applies, as for every table.

## Code units

| Unit | Does |
|---|---|
| `lib/wins.ts` | Pure: one athlete's data and marks in, pending wins out. Holds every rule above |
| `lib/progress.ts` | Pure: the "Since day one" figures |
| `lib/progressData.ts` | Reads the data, records marks and sends |
| `lib/email.ts` | The two new emails |
| API routes | Pending wins, send, skip (coach only); one athlete's progress (that athlete or coach) |
| Homepage card and progress page | The two screens |

Access uses the existing `canSeeAthlete`, unchanged. Coach-only fields are removed on the
server, never just hidden.

## Testing

Each win rule gets cases for just meeting it, just missing it, a first-ever record, a
corrected typo, and history from before launch. Sending is tested with email stubbed: a
double press sends once, and the daily limit holds. The page and its API are added to the
existing sweep that checks what each role can receive.

## Not included

Parent emails (wanted later), text messages, lifting records (waiting for the weight
program), automatic sending, leaderboards.
