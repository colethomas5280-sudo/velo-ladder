# Progress Reports Implementation Plan (OUTLINE, NOT YET EXECUTABLE)

**Spec:** `docs/superpowers/specs/2026-12-14-progress-reports-design.md`

**State on 2026-12-14:** code survey done, task list and decisions below. Still to write:
each task's tests and code, per superpowers:writing-plans. Do not build from this outline.

## Tasks

1. Schema v33, `celebrateWeightGain` (coach-only PATCH; strip from athlete responses).
2. `lib/wins.ts`: velocity wins.
3. `lib/wins.ts`: body weight wins.
4. `lib/wins.ts`: screen and Pitching Inhibitor wins.
5. `lib/sinceDayOne.ts`: page figures.
6. `lib/email.ts`: wins email and monthly email.
7. `lib/progressData.ts`: pending, send, skip, done, monthly, 25 a day.
8. API routes, athlete progress route, `safeNext` allows `/athletes/{id}/progress`.
9. Homepage cards: Wins to send, monthly summaries.
10. `/athletes/{id}/progress` page and profile link.
11. Roster switch beside Daily reminder.
12. Wire sweep, HANDOFF, full gate, browser check.

## Facts from the survey

- `lib/progress.ts` already exists (progress chart), so the spec's name is taken: use
  `lib/sinceDayOne.ts`.
- `visibleProfile` only strips `PROFILE_FIELDS` keys. `celebrateWeightGain` needs its own
  coach-only key list there.
- `sBest` already skips the 80% primer. Ball groups are in `TRACKERS` (`lib/velo.ts`).
- Screens: use `deviations`, `alerts`, `covers`, `findingFor`, `isApplicable`. Arm tests
  (`throwingArmOnly`) use sides `L`/`R`. A dependent reading counts as re-checked only if
  its gate reading was answered.
- Inhibitors store ticked flaws only; `{}` means assessed and clean.
- Group testing's "Save all" never saves a clean Pitching Inhibitors assessment, so
  clearing the last one shows only after that athlete's own Save.
- `athleteWire.test.ts` sweeps new GET routes by itself; `styles.test.ts` needs a CSS rule
  for every new class and no unused rules.

## Decisions for the plan

- Launch date: `progress_launch` row, Denver date, `ON CONFLICT DO NOTHING`, above the RLS
  block.
- Metric keys: `velo:{tracker}:{oz}:top|avg`, `weight`, `screen:{test}:{date}`,
  `inhibitor:{flaw}:{date}`. Marks are unique on athlete, metric, value.
- Velocity "from" is the highest of: before launch, the first session, the last mark.
- Weight milestones already reached before launch are never announced.
- Send takes the ids the coach saw, recomputes on the server, inserts marks first (double
  press sends once) and removes them if the email fails.
- `progress_marks` also stores the line of text sent, for the monthly email and the Today
  screen's "Latest win" (one column beyond the spec).
- `progress_sends` needs a status (`claimed`, `sent`, `skipped`); skipped ones do not count
  toward 25 a day.
- Order of balls: 5, 6, 7, 4, 3 oz.
