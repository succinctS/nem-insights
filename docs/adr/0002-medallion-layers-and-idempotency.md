# 0002: Bronze, silver and gold with whole-partition rebuilds

Status: Proposed, 2026-12-23

## Context

Loads will be retried, repeated and backfilled. NEMWeb keeps five-minute files for about two
days and daily archives for about a year, so a raw file missed today may be gone later.

## Decision

- **Bronze** keeps each file exactly as published. A sidecar with its URL, SHA-256 and fetch time
  is written last and marks the file as complete. A complete file is never downloaded again.
- **Silver** is typed and de-duplicated, with one Parquet file per table per market day. The key is
  interval, region or unit, and intervention run. When two reports carry the same key, the later
  AEMO sequence number wins.
- **Gold** holds the tables the dashboards read.
- Silver and gold partitions are rebuilt whole from the layer below and swapped in with an atomic
  rename.
- Once a day's archive is landed, it replaces that day's five-minute files as the source.

## Alternatives

- **Append with a watermark.** Less work per run, but a retry can duplicate rows and a late
  correction needs special handling.
- **Delta Lake or Iceberg.** They give transactions across files and time travel. With one writer
  and small partitions, an atomic rename is enough.

## Consequences

- Running a day twice gives the same files. A test compares their hashes.
- DuckDB runs on one thread. With several, sums of decimals were added in a different order each time
  and the last digit could change. The data is small enough that this costs well under a second.
- A parsing bug is fixed by rebuilding from bronze, without downloading again.
- Each live run repeats up to a day of parsing, which takes seconds.
- Azure Blob Storage has no multi-file transaction. A reader could briefly see one gold table
  newer than another.
