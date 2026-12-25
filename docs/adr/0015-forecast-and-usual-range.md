# 0015: AEMO's forecast, and what is usual

Status: Proposed, 2026-12-25. With [0016](0016-azure-deployment.md), only the newest forecast is kept.

## Context

A price means little by itself. A reader wants to know whether it is high, and what comes next.

## Decision

**The forecast** is AEMO's own pre-dispatch run, `PredispatchIS_Reports`.

- AEMO publishes a new run every half hour. It gives price, demand and interconnector flow for each half hour
  until 04:00, when the trading day ends. From early afternoon it reaches 04:00 a day later.
- It holds the same measures as dispatch, so the same SQL shapes both.
- `nem run --current` loads the newest run after the two days, in place of the run before. It is published only
  if its half hours are unbroken, every region has a price and demand, and each price is within the
  market's limits.
- `live.json` holds the half hours after the newest interval, up to 24 hours ahead.
- The page always marks it as AEMO's: "AEMO expects" in words, and dashed or hatched when drawn.

**Usual** is the middle value for that half hour of the day over the last 28 complete days. The grey band runs
from the 10th to the 90th percentile. It is left out until there are seven days of data.

## Alternatives

- **AEMO's five-minute forecast**, `P5_Reports`. Finer, but it reaches only an hour ahead.
- **Our own forecast.** It would have to beat AEMO's, be shown to, and be kept up.
- **An average for usual.** One interval at $15,000 would move it for a month.
- **Yesterday, or the same day last week.** Easy to explain, but one odd day would then be called usual.

## Consequences

- Pre-dispatch shows what would happen if offers and demand stayed as they are. Generators react to it, so
  prices often turn out differently. The page says so.
- The forecast has no output by fuel. The page leaves that part empty instead of guessing.
- The gold tables hold only the newest run, unlike every other table. Each run's file is kept in bronze, so
  how good the forecasts were can be measured later.
- Those files add about 31 MB a day, or 11 GB a year.
- Weekends, holidays and seasons are not treated separately, so a public holiday can look unusual.
- A failed forecast must not hold back live prices. `nem run --current` keeps what it loaded and reports
  failure through its exit code, so the scheduled job must run `nem export` either way. The page then uses the
  last good forecast until its hours run out, and after that shows none.
