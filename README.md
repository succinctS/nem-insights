# nem-insights

A data platform for Australia's National Electricity Market (NEM). It loads the five-minute price,
demand and generation files that AEMO publishes, checks them, and shapes them into tables ready for
a public dashboard.

> **Status:** ingestion runs locally on real AEMO data. The dashboards and the Azure deployment are
> designed but not built.

## What it produces

Results for 21 December 2026, from `nem show --date 2026-12-21`:

| Region | Average price ($/MWh) | Lowest | Highest | Average demand (MW) | Peak demand (MW) |
| --- | ---: | ---: | ---: | ---: | ---: |
| NSW | 73.84 | 9.74 | 113.93 | 7,140 | 9,862 |
| Queensland | 63.85 | 0.02 | 104.96 | 6,572 | 7,863 |
| South Australia | 93.00 | -5.22 | 349.95 | 1,820 | 2,885 |
| Tasmania | 97.79 | -0.59 | 774.77 | 990 | 1,139 |
| Victoria | 102.45 | -0.56 | 887.82 | 6,206 | 9,413 |

That evening, prices in Victoria and Tasmania stayed at or above $300/MWh for 55 minutes from 18:20
NEM time. Across the day, black coal supplied 36% of metered energy, wind 18%, grid-scale solar 17%
and brown coal 16%. Rooftop solar is not included.

_Source: AEMO, NEMWeb Dispatch and CDEII reports._

## How it works

```mermaid
flowchart LR
    aemo["AEMO NEMWeb"] --> bronze["Bronze<br/>files as published"]
    bronze --> silver["Silver<br/>typed, no duplicates"]
    silver --> checks{"Quality checks"}
    checks -->|pass| gold["Gold<br/>chart-ready tables"]
    checks -->|fail| hold["Keep the last<br/>good data"]
    gold -.->|planned| site["Public site"]
```

A Python job downloads each report once and keeps the original. It rebuilds the affected day from
those originals, so running it again never duplicates data. If the numbers fail a check, they are not
published. Each run records which source files led to which output, by hash.

There is no database server. DuckDB runs the SQL inside the job, over Parquet files. This suits a
workload with one writer and keeps the estimated Azure cost at
[about AUD 5 a month](docs/cost-estimate.md).

- [Architecture](docs/architecture.md), with C4 context and container diagrams
- [Decision records](docs/adr/README.md)
- [Cost estimate](docs/cost-estimate.md)

## Run it

You need Python 3.12 or later.

```bash
python -m venv .venv && . .venv/bin/activate
pip install -e ".[dev]"

nem run --date 2026-12-21                      # one archived day, about 7 MB
nem show --date 2026-12-21
nem run --date 2026-12-01 --to 2026-12-07      # backfill a week
nem run --current                              # yesterday and today so far
pytest
```

An archived day takes a few seconds. The archive holds about a year and is published roughly a day
after each day ends. The first `--current` run takes 10 to 20 minutes, because it fetches hundreds of
small files one second apart to respect NEMWeb's limits. Later runs fetch only what is new.

Data goes to `./data`, or to the folder in `NEM_DATA_DIR`. Times are NEM time (UTC+10 all year) and
mark the end of each interval.

## How the numbers were checked

- For 21 December 2026, all 1,440 regional prices equal those in AEMO's separate daily
  `Public_Prices` report.
- Metered supply was within 1.5% of demand across the NEM at the median interval.
- Automated tests cover repeat loads, retries, damaged files, late data, AEMO interventions and spikes
  that cross midnight. They use synthetic data and run in CI.

## Data source and terms

The data is published by the Australian Energy Market Operator (AEMO) on
[NEMWeb](https://www.nemweb.com.au/). AEMO's
[copyright permissions](https://aemo.com.au/privacy-and-legal-notices/copyright-permissions) allow
anyone to use its published material for any purpose, provided the material and AEMO as its author are
accurately and appropriately attributed. The permission does not cover confidential documents or
reports commissioned by others. Checked on 23 December 2026.

Anything built on this data should carry a credit such as:

> Source: AEMO, NEMWeb Dispatch reports. Processed by nem-insights.

This project is independent. It is not affiliated with or endorsed by AEMO, and it is not suitable for
trading, settlement or operational decisions. The raw data is not stored in this repository.
