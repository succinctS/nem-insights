# 0007: Quality checks that block publication, and a lineage record per run

Status: Proposed, 2026-12-23

## Decision

Checks run on silver, before gold is written. A failed **error** check stops publication, because
the numbers would mislead. A failed **warning** is recorded and the load continues.

| Check | Level |
| --- | --- |
| All five regions present | Error |
| 288 intervals per region, and in SCADA | Error for an archived day, warning for a live day |
| Price and demand never null | Error |
| Price between the market floor and that year's cap | Error |
| Demand is plausible | Error |
| Every demand row has a settlement price | Error |
| At most 2% of output has no fuel mapping | Warning |
| Rooftop solar estimates present for the day | Warning |
| Every AEMO energy source has a fuel group | Warning |
| Metered supply within 10% of demand across the NEM | Warning |

Files are also checked on arrival. A zip must pass its checksums, and a report's footer must match
its line count.

Every run writes a JSON record under `runs/` with the check results and, for each output, its row
count, SHA-256 and inputs. Silver rows also name their source file. A number on the site can
therefore be traced to a file AEMO published.

## Alternatives

- **Great Expectations or Soda.** Good for many datasets and teams. Ten kinds of check in plain SQL are
  shorter than their configuration.
- **OpenLineage with a catalogue such as Purview.** The run record holds the same facts, and could be
  sent to one later.

## Consequences

- A blocked day keeps its previous gold tables, if it had any.
- The price cap changes each July and must be added to the configuration.
