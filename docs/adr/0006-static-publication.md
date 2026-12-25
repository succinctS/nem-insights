# 0006: Publish precomputed files instead of running an API

Status: Accepted, 2026-12-23. Built, and run by hand until deployment.

## Decision

`nem export` writes compact JSON files for the site, taken from gold: prices and output, network flows, and the
run record for each day, one file of daily results, and an index written last. The network and daily files
load after the first view has drawn. The newest 28 days are published, so
typical and unusual days can be compared. The React site reads them directly. The battery arbitrage calculator runs in the browser on the same
files.

## Alternatives

- **An API over gold.** It allows arbitrary queries, but needs a service running, rate limiting and
  patching, for a site whose questions are known in advance.
- **DuckDB in the browser.** It can query Parquet directly, at the cost of a download of several
  megabytes before the first chart.

## Consequences

- There is no server to attack, scale or keep awake.
- If a load fails, the site keeps showing the last good data. Each file must carry its data
  timestamp, and the site must show it.
- A new kind of question needs a new export.
