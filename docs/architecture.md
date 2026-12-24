# Architecture

nem-insights turns the files AEMO publishes every five minutes into a public dashboard of the
National Electricity Market. This page shows how the parts fit together. The reasons are in the
[decision records](adr/README.md).

**Built so far:** ingestion, the three data layers, quality checks, run records and the website, all
running on a local machine. **Designed but not built:** the Azure infrastructure and the schedule.

## System context

```mermaid
flowchart TB
    visitor["<b>Visitor</b><br/>[Person]<br/>Energy hiring manager, client<br/>or anyone curious"]
    system["<b>nem-insights</b><br/>[Software system]<br/>Loads, checks and presents<br/>NEM price, network and fuel data"]
    aemo["<b>AEMO NEMWeb</b><br/>[External system]<br/>Public market reports,<br/>every five minutes"]
    visitor -->|"Views dashboards<br/>[HTTPS]"| system
    system -->|"Downloads reports<br/>[HTTPS]"| aemo
    classDef person fill:#08427b,stroke:#052e56,color:#fff
    classDef system fill:#1168bd,stroke:#0b4884,color:#fff
    classDef external fill:#6b7280,stroke:#4b5563,color:#fff
    class visitor person
    class system system
    class aemo external
```

## Containers

Everything inside the boundary runs in Azure Australia East once deployed. Dashed parts are not
built yet.

```mermaid
flowchart TB
    visitor["<b>Visitor</b><br/>[Person]"]
    aemo["<b>AEMO NEMWeb</b><br/>[External system]"]
    subgraph boundary["nem-insights"]
        direction TB
        site["<b>Dashboard site</b><br/>[React, static files]<br/>Charts and battery calculator"]
        export["<b>Site data</b><br/>[JSON files]<br/>Compact extracts of gold"]
        job["<b>Pipeline job</b><br/>[Python, DuckDB]<br/>Fetches, checks and transforms"]
        lake["<b>Data layers</b><br/>[Parquet and raw files]<br/>Bronze, silver, gold, run records"]
        monitor["<b>Monitoring</b><br/>[Application Insights]<br/>Logs and alerts"]
    end
    visitor -->|"HTTPS"| site
    site -->|"Reads"| export
    job -->|"Downloads reports, HTTPS"| aemo
    job -->|"Reads and writes"| lake
    job -->|"Publishes"| export
    job -->|"Sends logs"| monitor
    classDef person fill:#08427b,stroke:#052e56,color:#fff
    classDef built fill:#1168bd,stroke:#0b4884,color:#fff
    classDef planned fill:#dbeafe,stroke:#1168bd,color:#0b4884,stroke-dasharray:5 4
    classDef external fill:#6b7280,stroke:#4b5563,color:#fff
    class visitor person
    class aemo external
    class job,lake,site,export built
    class monitor planned
```

| Container | Azure service | Status |
| --- | --- | --- |
| Pipeline job | Container Apps job, every 15 minutes and once a day | Runs locally |
| Data layers | Storage account, locally redundant | Local folder |
| Site data and dashboard site | Static website on the same storage account | Built, runs locally |
| Monitoring | Application Insights and Log Analytics | Not built |

## How data flows

```mermaid
flowchart LR
    subgraph bronze["Bronze: as published"]
        dis["dispatch_is<br/>price, region, network"]
        scada["dispatch_scada<br/>output by unit"]
        roof["rooftop_pv<br/>half-hourly estimate"]
        pre["predispatch_is<br/>AEMO's forecast"]
        gens["generators<br/>unit to fuel"]
    end
    subgraph silver["Silver: typed, no duplicates"]
        price["dispatch_price"]
        region["dispatch_region"]
        link["dispatch_interconnector"]
        constraint["dispatch_constraint"]
        unit["unit_scada"]
        rooftop["rooftop_pv"]
        generator["generator"]
        ahead["forecast_price, _region<br/>_interconnector"]
    end
    checks{"Quality<br/>checks"}
    subgraph gold["Gold: ready for charts"]
        ri["region_interval"]
        fuel["fuel_mix_interval"]
        day["region_day"]
        network["interconnector_interval<br/>constraint_day, fcas_day"]
        battery["battery_day"]
        spike["price_spike_event<br/>_station, _constraint"]
        forecast["forecast_region<br/>_interconnector"]
    end
    dis --> price & region & link & constraint
    scada --> unit
    roof --> rooftop
    gens --> generator
    pre --> ahead
    price & region & link & constraint & unit & rooftop & generator & ahead --> checks
    checks -->|"price, region"| ri
    checks -->|"unit, rooftop, generator"| fuel
    checks -->|"price, link, constraint"| network
    checks -->|"unit, generator"| battery
    checks -->|"forecast"| forecast
    ri --> day & spike & battery
```

1. **Fetch.** The live run lists NEMWeb's current directories and downloads what is new, then AEMO's newest
   forecast. A backfill downloads one archive per day. Timeouts, 429 and server errors are retried with
   growing, random waits, five attempts in all.
2. **Land.** Each file is stored unchanged with its URL, hash and fetch time.
3. **Refine.** The day's silver tables are rebuilt from bronze. `nem rebuild` starts here, with no download.
4. **Check.** If an error-level check fails, the run stops and the last good gold stays in place.
5. **Publish.** The day's gold tables are rebuilt, and spike events are rebuilt across all days.
6. **Record.** A JSON file under `runs/` holds the check results and the lineage of each output.
7. **Export.** `nem export` writes `live.json` for the live page: the newest 24 hours, the forecast and what is
   usual at each time of day. Then it writes the newest 28 days as JSON for the analysis page, with the run
   records, so a visitor can trace any table to AEMO's files.

The scheduled job will run `nem run --current`, then `nem export` even if the first reported a failure, and
then pass that failure on. One late feed then raises an alert without holding back the rest.

## The two pages

| Page | Reads | For |
| --- | --- | --- |
| `live.html` | `live.json`, once a minute | Anyone: price, demand and fuel mix in each region, now and through the day |
| `index.html` | `index.json` and a file for each day | Analysts: four weeks of the market in detail |

They share styles, axes and region and fuel definitions, and link to each other. The live page is meant to be
the front page once deployed. See [ADR 0014](adr/0014-live-page.md).

## Gold tables

| Table | One row per | Feeds |
| --- | --- | --- |
| `region_interval` | Region and five minutes: price, demand, available generation, interchange, wind and solar allowed and used, stored energy | Price and demand, battery calculator |
| `fuel_mix_interval` | Region, fuel and five minutes: MW generated, MW consumed | Fuel mix |
| `region_day` | Region and day: average, demand-weighted, lowest and highest price, counts, energy | Summaries |
| `interconnector_interval` | Link and five minutes: flow, limits, whether it was held and by what | Network |
| `constraint_day` | Binding constraint and day: intervals and average marginal value | Network |
| `fcas_day` | Region, frequency service and day: average and highest price | Prices |
| `battery_day` | Battery and day: energy and value sold and bought, highest power | Batteries |
| `price_spike_event` | Event: start, end, peak and average price | Price spikes |
| `price_spike_station` | Event and station that moved 50 MW or more in the hour before | Price spikes |
| `price_spike_constraint` | Event and constraint that was binding | Price spikes |
| `forecast_region` | Region and half hour of the newest forecast: price, demand | Live page |
| `forecast_interconnector` | Link and half hour of the newest forecast: flow, limits | Live page |

Positive `net_interchange_mw` means the region is exporting. `consumption_mw` is zero or negative and
is mostly batteries charging.

## What happens when something fails

| Failure | Result |
| --- | --- |
| NEMWeb is slow or down | Retries, then the run fails. The next run picks up everything still published |
| NEMWeb refuses requests | The run stops asking, keeps what it has, and resumes next time |
| A download is cut off | No sidecar is written, so the file is fetched again |
| A file is damaged | The zip checksum or report footer check rejects it |
| The same day is loaded twice | Identical output |
| AEMO's forecast is missing or fails a check | The last good one is used until its hours run out. Live prices are not held back |
| The load stops running | The live page keeps the last data, says how old it is and is marked "Delayed" |
| Live files expire before being loaded | The daily archive, published about a day later, fills the gap |
| AEMO renames or drops a column | The load fails by name, and the weekly feed check shows it |

## Security

- Data is public, and the site is read-only with no login or visitor data.
- The job will use a managed identity limited to the storage account. There are no secrets.
- The site loads nothing from other hosts, including its font.
- Only the static website container will be public. The data layers stay private.

## Not covered yet

- One writer is assumed, so the schedule must not start a run while one is active.
- The storage code writes to a local folder. An Azure adapter is needed before deployment.
