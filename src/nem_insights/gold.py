"""Gold: the tables the dashboards read."""

from __future__ import annotations

import logging
from datetime import date
from pathlib import Path

from .config import SPIKE_THRESHOLD
from .files import write_parquet
from .sql import arrow, connect, silver_day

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
       net_interchange_mw, physical.intervention = 1 as is_intervention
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
        publish("fuel_mix_interval", arrow(connection, FUEL_MIX), partition)
        publish("region_day", arrow(connection, REGION_DAY, [SPIKE_THRESHOLD]), partition)

    with connect() as connection:
        connection.execute(
            "create table region_interval as select * from read_parquet(?)",
            [str(gold / "region_interval" / "*" / "data.parquet")],
        )
        publish("price_spike_event", arrow(connection, SPIKE_EVENTS, [SPIKE_THRESHOLD]))
    return outputs
