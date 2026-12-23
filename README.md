# nem-insights

A data platform for Australia's National Electricity Market (NEM). It loads the five-minute price,
demand and generation files that AEMO publishes, checks them, and shapes them into tables ready for
a public dashboard.

> **Status:** the pipeline and the dashboards run locally on real AEMO data. The Azure deployment is
> designed but not built.

![Price, demand, output by fuel and interconnector flow on one time axis](docs/images/market.png)

![Price calendar, duration curve, shape of the day and price against residual demand](docs/images/analysis.png)

![Battery arbitrage with trades, stored energy, daily earnings and a comparison of regions](docs/images/battery.png)

_Source: AEMO, NEMWeb Dispatch, Rooftop PV and CDEII reports._

## What it shows

- **Market:** price, demand, output by fuel and interconnector flow for each region, on one timeline that
  zooms from four weeks to half a day.
- **Analysis:** a price calendar, duration curve, typical day, price against residual demand, capture
  price by fuel, and price separation between regions.
- **Price spikes** at $300/MWh or more, with their length and peak.
- **Battery arbitrage:** the most a battery of a chosen size could have earned, day by day and compared
  across regions.

Each measure is defined in [decision 0011](docs/adr/0011-market-measures.md).

## How it works

```mermaid
flowchart LR
    aemo["AEMO NEMWeb"] --> bronze["Bronze<br/>files as published"]
    bronze --> silver["Silver<br/>typed, no duplicates"]
    silver --> checks{"Quality checks"}
    checks -->|pass| gold["Gold<br/>chart-ready tables"]
    checks -->|fail| hold["Keep the last<br/>good data"]
    gold --> site["Dashboards"]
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

You need Python 3.12 or later, and Node.js 22 or later for the dashboards.

```bash
python -m venv .venv && . .venv/bin/activate
pip install -e ".[dev]"

nem run --date 2026-12-21                      # one archived day, about 7 MB
nem show --date 2026-12-21
nem run --date 2026-12-01 --to 2026-12-07      # backfill a week
nem run --current                              # yesterday and today so far

nem export                                     # newest 28 days, for the site
cd site && npm ci && npm run dev               # then open the address it prints
```

An archived day takes about a minute, mostly half-hourly rooftop solar files fetched one second apart. The archive holds about a year and is published roughly a day
after each day ends. The first `--current` run takes 10 to 20 minutes, because it fetches hundreds of
small files one second apart to respect NEMWeb's limits. Later runs fetch only what is new.

Data goes to `./data`, or to the folder in `NEM_DATA_DIR`. Times are NEM time (UTC+10 all year) and
mark the end of each interval.

## How the numbers were checked

- For 26 November to 23 December 2026, 39,120 of the 40,320 regional prices were compared with AEMO's
  separate daily `Public_Prices` report, and all are equal. The report for the last 20 hours was not out yet.
- On 21 December, metered supply was within 1.5% of demand across the NEM at the median interval.
- The battery calculator matches a search of every possible sequence on short price series.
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
