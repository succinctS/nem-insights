# 0003: Which NEMWeb feeds to load

Status: Proposed, 2026-12-23

## Decision

| Need | Feed | Reason |
| --- | --- | --- |
| Price, demand, interchange | `DispatchIS_Reports` | One file has both price and region summary for an interval |
| Output by unit | `Dispatch_SCADA` | Published every five minutes, on the same day |
| Unit to fuel and region | `CDEII/CO2EII_AVAILABLE_GENERATORS` | Machine-readable, weekly, and on the same site |

Live loads read the `CURRENT` directories. Backfills read the daily zips in `ARCHIVE`.

## Alternatives

- **AEMO's NEM Registration and Exemption List** for fuel. It is richer, but it is a spreadsheet
  whose layout changes and it sits on a different site.
- **Next-day dispatch reports** for output. They arrive a day late.
- **OpenElectricity's API.** Well curated, but the point of this repo is to show the pipeline from
  the original source.

## Consequences

- Rooftop solar is not metered by unit, so it is **not in the fuel mix**. AEMO publishes a separate
  half-hourly estimate in `ROOFTOP_PV`. It should be the next feed added, because rooftop solar is
  a large share of daytime supply.
- Units missing from the generator list cannot be given a fuel. A quality check reports their share
  of output.
- The newest generator list is applied to every day loaded, including backfills. A unit that has
  since been removed from the list would be unmapped.
