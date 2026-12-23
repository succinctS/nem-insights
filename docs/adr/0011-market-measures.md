# 0011: How the market measures are defined

Status: Proposed, 2026-12-23

## Context

The dashboard shows measures that analysts use every day, and some have more than one definition. Each
one needs a stated meaning so that a reader can reproduce it.

## Decision

| Measure | Definition |
| --- | --- |
| Demand-weighted price | Five-minute price weighted by the region's demand |
| Residual demand | Regional demand less wind and grid solar output, averaged over each half hour. Demand is already net of rooftop solar |
| Capture price | Half-hourly average price weighted by a fuel's output. Batteries are weighted by discharge |
| Renewable share | Wind, hydro, grid solar and rooftop solar as a share of generation in the region. Battery discharge is left out of both sides |
| Price separation | Average difference between two regional prices, and the share of intervals more than $10 apart |
| Shape of the day | Median for each half hour, with the 10th to 90th percentile |
| Duration curve | Share of intervals at or above each price |

They are worked out in the browser from the published five-minute and half-hourly files, because each
one depends on the period the reader picks.

## Consequences

- Capture prices use half-hourly output, because rooftop solar is only estimated half-hourly. They can
  differ slightly from figures based on five-minute settlement.
- They are wholesale prices before loss factors, contracts and certificates, so they are not revenue.
- The renewable share is of generation inside the region, not of what the region consumed. It leaves out
  bioenergy, which is grouped with gas and other.
- The definitions live in `site/src/model.ts`, with tests.
