# 0008: A price spike is $300/MWh or more

Status: Accepted, 2026-12-23

## Decision

A spike event is a run of consecutive five-minute intervals in one region with a price of $300/MWh or
more. Events are built across all loaded days, so one that crosses midnight stays whole. A single
interval below the threshold ends the event.

$300/MWh is the strike price of the standard cap contract in the Australian electricity market, so
it is the level at which a price starts to matter to a hedged participant.

## Alternatives

- **A statistical threshold**, such as three standard deviations. It adapts to the season, but a
  visitor cannot check it by eye and its meaning moves over time.
- **$5,000/MWh**, a level used in regulatory reporting of significant prices. It would leave the page
  empty most weeks.

## Consequences

- Volatile evenings can produce several short events close together.
- The threshold is stored on every event row, so a later change is visible in the data.
