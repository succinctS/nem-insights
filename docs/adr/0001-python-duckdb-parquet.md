# 0001: Python, DuckDB and Parquet instead of a database server

Status: Proposed, 2026-12-23

## Context

A year of the three datasets is small: about 0.5 million region intervals and roughly 50 million
unit readings. Data arrives in one batch every five minutes from one writer. Readers are
anonymous visitors to a dashboard. The platform must be cheap to leave running.

## Decision

Python handles ingestion and parsing. DuckDB runs the SQL inside the same process. Tables are
Parquet files. No database server runs.

## Alternatives

- **Postgres**, as succinct-platform uses. It suits concurrent transactions, which this workload
  does not have, and it bills every hour of the month.
- **Microsoft Fabric or Databricks.** Familiar to enterprise clients, but the smallest useful
  capacity costs far more than this data justifies. The layers here map directly to a lakehouse
  if volume ever calls for one.
- **.NET**, to match succinct-platform. The two repos share no runtime code, and Python has the
  stronger data tooling and is what energy analysts read.

## Consequences

- Compute costs nothing between runs.
- There is one writer at a time. The scheduled job must not overlap itself.
- Any tool that reads Parquet can use the data.
