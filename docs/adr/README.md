# Architecture decision records

Each record states the context, the decision, what was rejected, and the consequences.
To change a decision, add a new record that supersedes the old one.

| No. | Decision | Status |
| --- | --- | --- |
| [0001](0001-python-duckdb-parquet.md) | Python, DuckDB and Parquet instead of a database server | Accepted |
| [0002](0002-medallion-layers-and-idempotency.md) | Bronze, silver and gold with whole-partition rebuilds | Accepted |
| [0003](0003-source-feeds.md) | Which NEMWeb feeds to load | Accepted, extended by 0015 |
| [0004](0004-australia-east-hosting.md) | Container Apps job and blob static website in Australia East | Accepted, partly superseded by 0016 |
| [0005](0005-time-and-intervention.md) | NEM time, interval ending, and intervention runs | Accepted |
| [0006](0006-static-publication.md) | Publish precomputed files instead of running an API | Accepted |
| [0007](0007-quality-gates-and-lineage.md) | Quality checks that block publication, and a lineage record per run | Accepted |
| [0008](0008-price-spike-definition.md) | A price spike is $300/MWh or more | Accepted |
| [0009](0009-battery-model.md) | The battery calculator finds the best possible result with hindsight | Accepted, partly superseded by 0012 |
| [0010](0010-front-end.md) | React with charts drawn directly in SVG | Accepted |
| [0011](0011-market-measures.md) | How the market measures are defined | Accepted |
| [0012](0012-network-curtailment-and-batteries.md) | Network limits, curtailment, spike evidence and real battery earnings | Proposed |
| [0013](0013-browser-tests-and-feed-check.md) | Browser tests on an invented market, and a weekly load of a real day | Proposed |
| [0014](0014-live-page.md) | A live page, fed by one small file | Proposed, partly superseded by 0016 |
| [0015](0015-forecast-and-usual-range.md) | AEMO's forecast, and what is usual | Proposed, partly superseded by 0016 |
| [0016](0016-azure-deployment.md) | Load every five minutes, and keep the data in one file between runs | Proposed |
