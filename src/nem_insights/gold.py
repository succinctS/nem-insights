"""Gold: the tables the dashboards read."""

from __future__ import annotations

import logging
from datetime import date
from pathlib import Path

from .config import SPIKE_THRESHOLD
from .files import write_parquet
from .sql import arrow, connect, silver_day, silver_forecast

log = logging.getLogger(__name__)

# In an AEMO intervention there are two runs. Run 0 sets the price and run 1 sets the
# physical dispatch, so price and megawatts come from different rows (ADR 0005).
REGION_INTERVAL = """
with price as (select * from dispatch_price where intervention = 0),
physical as (
  select * from dispatch_region
  qualify intervention = max(intervention) over (partition by interval_end, region_id)
)
select interval_end, region_id, rrp, total_demand_mw, available_generation_mw,
       net_interchange_mw, wind_available_mw, wind_dispatched_mw, solar_available_mw,
       solar_dispatched_mw, battery_stored_mwh, physical.intervention = 1 as is_intervention
from physical join price using (interval_end, region_id)
order by interval_end, region_id
"""

# Rooftop solar is an estimate for each half hour, held flat across its six intervals.
FUEL_MIX = """
select interval_end, region_id, fuel_group,
       round(sum(greatest(scada_mw, 0)), 3) as generation_mw,
       round(sum(least(scada_mw, 0)), 3) as consumption_mw
from unit_scada join generator using (duid)
where scada_mw is not null
group by all
union all
select interval_end, region_id, 'Rooftop solar', round(greatest(rooftop_mw, 0), 3), 0
from (select distinct interval_end from unit_scada)
join rooftop_pv on half_hour_end = time_bucket(interval 30 minute, interval_end - interval 5 minute)
                                   + interval 30 minute
order by all
"""

REGION_DAY = """
select region_id, count(*)::integer as intervals,
       round(avg(rrp), 2) as avg_rrp,
       round(sum(rrp * total_demand_mw) / nullif(sum(total_demand_mw), 0), 2)
         as demand_weighted_rrp,
       min(rrp) as min_rrp, max(rrp) as max_rrp,
       (count(*) filter (rrp < 0))::integer as negative_intervals,
       (count(*) filter (rrp >= $1))::integer as spike_intervals,
       round(avg(total_demand_mw), 1) as avg_demand_mw,
       max(total_demand_mw) as max_demand_mw,
       round(sum(total_demand_mw) / 12, 1) as energy_mwh
from region_interval group by region_id order by region_id
"""

# A link is at a limit when its target flow is within 1 MW of it. When the two limits meet, AEMO's
# constraints fix the flow. When both are zero the link is out of service.
INTERCONNECTOR_INTERVAL = """
with physical as (
  select * from dispatch_interconnector
  qualify intervention = max(intervention) over (partition by interval_end, interconnector_id)
)
select interval_end, interconnector_id, flow_mw, losses_mw, export_limit_mw, import_limit_mw,
       case when greatest(abs(export_limit_mw), abs(import_limit_mw)) < 1 then 'closed'
            when export_limit_mw - import_limit_mw < 1 then 'fixed'
            when flow_mw >= export_limit_mw - 1 then 'export'
            when flow_mw <= import_limit_mw + 1 then 'import' end as at_limit,
       case at_limit when 'export' then export_constraint_id
                     when 'import' then import_constraint_id
                     when 'fixed' then export_constraint_id end as limited_by
from physical order by interval_end, interconnector_id
"""

# Names starting F_ set how much frequency service to buy, so they bind in almost every interval.
CONSTRAINT_DAY = """
select constraint_id, count(*)::integer as intervals,
       round(avg(abs(marginal_value)), 2) as avg_marginal_value
from dispatch_constraint where intervention = 0 and constraint_id not like 'F\\_%' escape '\\'
group by constraint_id order by intervals desc, constraint_id
"""

FCAS_DAY = """
unpivot (select region_id, columns('(raise|lower).*') from dispatch_price where intervention = 0)
on columns('(raise|lower).*') into name market value price
"""

# A SCADA reading is taken as its interval starts, so the energy in an interval is the average of
# its own reading and the next. Measured against dispatch targets in ADR 0012.
BATTERY_DAY = """
with reading as (
  select interval_end, station_name, region_id, duid,
         (scada_mw + coalesce(lead(scada_mw) over (partition by duid order by interval_end),
                              scada_mw)) / 2 as mw
  from unit_scada join generator using (duid)
  where fuel_group = 'Battery' and scada_mw is not null
),
station as (
  select interval_end, station_name, region_id, sum(mw) as mw from reading group by all
)
select station_name, region_id, round(sum(greatest(mw, 0)) / 12, 2) as sold_mwh,
       round(-sum(least(mw, 0)) / 12, 2) as bought_mwh,
       round(sum(greatest(mw, 0) * rrp) / 12, 2) as sales,
       round(-sum(least(mw, 0) * rrp) / 12, 2) as purchases,
       round(max(abs(mw)), 1) as peak_mw
from station join region_interval using (interval_end, region_id)
group by all order by region_id, station_name
"""

# Runs of consecutive intervals at or above the threshold, over every loaded day, so that
# an event which crosses midnight stays one event.
SPIKE_EVENTS = """
with flagged as (
  select *, interval_end - to_minutes(5 * row_number() over (
              partition by region_id order by interval_end)::integer) as island
  from region_interval where rrp >= $1
)
select region_id, min(interval_end) - interval 5 minute as start_time,
       max(interval_end) as end_time, (count(*) * 5)::integer as duration_minutes,
       max(rrp) as peak_rrp, round(avg(rrp), 2) as avg_rrp,
       max(total_demand_mw) as max_demand_mw, $1::double as threshold
from flagged group by region_id, island order by start_time, region_id
"""


# Power stations in the region whose output moved by 50 MW or more in the hour up to a spike.
SPIKE_STATIONS = """
with event as (from read_parquet($1)),
reading as (
  select region_id, start_time, station_name, fuel_group, interval_end,
         sum(scada_mw) as mw
  from event
  join read_parquet($2, hive_partitioning = false) scada
    on interval_end between start_time - interval 55 minute and start_time + interval 5 minute
  join (select duid, any_value(station_name) as station_name, any_value(region_id) as region_id,
               any_value(fuel_group) as fuel_group
        from read_parquet($3, hive_partitioning = false) group by duid) using (duid, region_id)
  group by all
)
select region_id, start_time, station_name, fuel_group,
       round(arg_min(mw, interval_end), 1) as before_mw,
       round(arg_max(mw, interval_end), 1) as after_mw, round(after_mw - before_mw, 1) as change_mw
from reading group by region_id, start_time, station_name, fuel_group
having abs(change_mw) >= 50
order by start_time, region_id, change_mw, station_name
"""

# Binding network constraints during a spike, anywhere in the NEM. The marginal value is what one
# more megawatt of room would have saved, so it ranks how hard each one was pressing.
SPIKE_CONSTRAINTS = """
select region_id, start_time, constraint_id, count(*)::integer as intervals,
       round(avg(abs(marginal_value)), 2) as avg_marginal_value
from read_parquet($1) join read_parquet($2, hive_partitioning = false)
  on interval_end > start_time and interval_end <= end_time
where intervention = 0 and constraint_id not like 'F\\_%' escape '\\'
group by region_id, start_time, constraint_id
order by start_time, region_id, sum(abs(marginal_value)) desc, constraint_id
"""


# When a forecast was made is the last part of its file's name.
ISSUED = "strptime(regexp_extract(any_value(source_file), '_(\\d{14})', 1), '%Y%m%d%H%M%S')"


def build_forecast(root: Path) -> dict[str, Path]:
    """Replace the forecast tables: the same columns as the dispatch tables, and `issued_at`."""
    outputs = {}
    shapes = {
        "forecast_region": REGION_INTERVAL,
        "forecast_interconnector": INTERCONNECTOR_INTERVAL,
    }
    with silver_forecast(root) as connection:
        connection.execute(f"create table issue as select {ISSUED} issued_at from dispatch_price")
        for name, shape in shapes.items():
            table = arrow(connection, f"select issued_at, shape.* from ({shape}) shape, issue")
            outputs[name] = root / "gold" / name / "data.parquet"
            write_parquet(outputs[name], table)
            log.info("gold %s: %d rows", name, table.num_rows)
    return outputs


def build(root: Path, day: date) -> dict[str, Path]:
    gold = root / "gold"
    outputs: dict[str, Path] = {}

    def publish(name: str, table, *partition: str) -> None:
        path = gold.joinpath(name, *partition, "data.parquet")
        write_parquet(path, table)
        outputs[name] = path
        log.info("gold %s: %d rows", name, table.num_rows)

    partition = f"market_date={day}"
    with silver_day(root, day) as connection:
        connection.execute(f"create table region_interval as {REGION_INTERVAL}")
        publish("region_interval", arrow(connection, "from region_interval"), partition)
        publish("interconnector_interval", arrow(connection, INTERCONNECTOR_INTERVAL), partition)
        publish("constraint_day", arrow(connection, CONSTRAINT_DAY), partition)
        connection.execute(f"create table fcas as {FCAS_DAY}")
        publish(
            "fcas_day",
            arrow(
                connection,
                """select region_id, market,
            round(avg(price), 2) as avg_price, max(price) as max_price
            from fcas group by all order by all""",
            ),
            partition,
        )
        publish("battery_day", arrow(connection, BATTERY_DAY), partition)
        publish("fuel_mix_interval", arrow(connection, FUEL_MIX), partition)
        publish("region_day", arrow(connection, REGION_DAY, [SPIKE_THRESHOLD]), partition)

    with connect() as connection:
        connection.execute(
            "create table region_interval as select * from read_parquet(?, union_by_name = true)",
            [str(gold / "region_interval" / "*" / "data.parquet")],
        )
        publish("price_spike_event", arrow(connection, SPIKE_EVENTS, [SPIKE_THRESHOLD]))
        silver = root / "silver"
        events = str(outputs["price_spike_event"])
        constraints = [events, str(silver / "dispatch_constraint" / "*" / "data.parquet")]
        publish("price_spike_constraint", arrow(connection, SPIKE_CONSTRAINTS, constraints))
        publish(
            "price_spike_station",
            arrow(
                connection,
                SPIKE_STATIONS,
                [
                    events,
                    str(silver / "unit_scada" / "*" / "data.parquet"),
                    str(silver / "generator" / "*" / "data.parquet"),
                ],
            ),
        )
    return outputs
