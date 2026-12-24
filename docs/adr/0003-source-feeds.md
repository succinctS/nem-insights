# 0003: Which NEMWeb feeds to load

Status: Accepted, 2026-12-23. [0015](0015-forecast-and-usual-range.md) adds AEMO's forecast.

## Decision

| Need | Feed | Reason |
| --- | --- | --- |
| Price, demand, interchange, interconnector limits, binding constraints, frequency prices, wind and solar availability | `DispatchIS_Reports` | One file has them all for an interval |
| Output by unit | `Dispatch_SCADA` | Published every five minutes, on the same day |
| Rooftop solar | `ROOFTOP_PV/ACTUAL`, measurement type | AEMO's own half-hourly estimate by region |
| Unit to fuel and region | `CDEII/CO2EII_AVAILABLE_GENERATORS` | Machine-readable, weekly, and on the same site |

Live loads read the `CURRENT` directories. Backfills read the daily zips in `ARCHIVE`.

## Alternatives

- **AEMO's NEM Registration and Exemption List** for fuel. It is richer, but it is a spreadsheet
  whose layout changes and it sits on a different site.
- **Next-day dispatch reports** for output. They arrive a day late.
- **OpenElectricity's API.** Well curated, but the point of this repo is to show the pipeline from
  the original source.

## Consequences

- Rooftop solar is an estimate, not a meter reading. It is held flat across the six five-minute
  intervals of its half hour, and the site labels it as an estimate. It was about 18% of the energy
  generated from 16 to 22 December 2026, so leaving it out would mislead.
- `ROOFTOP_PV` also has a satellite type. The measurement type is used alone, so the two are never
  added together. Sub-regions in the feed, such as QLDC, are dropped for the same reason.
- `ROOFTOP_PV` is archived weekly, up to about three weeks late, while its half-hourly files stay for
  two weeks. The load takes whichever covers the whole day. Late estimates raise a warning only.
- Units missing from the generator list cannot be given a fuel, so they are left out of the mix. A
  quality check reports their share. On 21 December 2026 it was 0.56% of metered megawatts, mostly
  pumps, whose load the feed reports as a positive number, and a few hydro units.
- NEMWeb starts answering 403 when requests come too fast. It did so after about 490 downloads at
  three a second. The client now leaves a second between requests, stops when refused, and resumes on
  the next run.
- The newest generator list is applied to every day loaded, including backfills. A unit that has
  since been removed from the list would be unmapped.
