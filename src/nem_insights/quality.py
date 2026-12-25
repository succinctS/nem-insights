"""Data quality checks on a silver day.

An "error" means the numbers would mislead, so gold is not published. A "warning" is
recorded and shown, but does not stop the load (ADR 0007).
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import date, timedelta

import duckdb

from .config import (
    HALF_HOURS_PER_DAY,
    INTERCONNECTORS,
    INTERVALS_PER_DAY,
    MARKET_FLOOR_PRICE,
    REGIONS,
    price_cap,
)

MAX_UNMAPPED_SHARE = 0.02
MAX_BALANCE_GAP = 0.10
MAX_INTERCHANGE_GAP = 100.0


@dataclass(frozen=True)
class Check:
    name: str
    severity: str
    passed: bool
    observed: str
    expected: str


class QualityError(Exception):
    pass


def run(connection: duckdb.DuckDBPyConnection, day: date, complete: bool) -> list[Check]:
    """Check one day. `complete` is false while the day is still in progress."""

    def scalar(query: str, *parameters: object) -> float:
        value = connection.execute(query, list(parameters)).fetchone()[0]
        return 0 if value is None else value

    checks: list[Check] = []

    def add(name: str, passed: bool, observed: object, expected: object, error: bool = True):
        severity = "error" if error else "warning"
        checks.append(Check(name, severity, bool(passed), str(observed), str(expected)))

    if complete:
        expected = INTERVALS_PER_DAY
    else:
        expected = scalar(
            "select date_diff('minute', ?::timestamp, max(interval_end)) // 5 from dispatch_price",
            day,
        )
    for table in ("dispatch_price", "dispatch_region"):
        regions = [
            row[0]
            for row in connection.execute(
                f"select distinct region_id from {table} order by 1"
            ).fetchall()
        ]
        add(f"{table}: all five regions", regions == list(REGIONS), regions, list(REGIONS))
        fewest = scalar(
            f"""select min(n) from (select region_id, count(distinct interval_end) as n
                from {table} where region_id in {REGIONS} group by 1)"""
        )
        add(f"{table}: intervals per region", fewest == expected > 0, fewest, expected, complete)
    scada_intervals = scalar("select count(distinct interval_end) from unit_scada")
    add("unit_scada: intervals", scada_intervals == expected, scada_intervals, expected, complete)

    # Rooftop estimates arrive up to an hour late, and price data is still useful without them.
    rooftop = scalar(
        """select min(n) from (select count(rooftop_mw) as n from rooftop_pv
           right join (select unnest(?::varchar[]) as region_id) using (region_id)
           group by region_id)""",
        list(REGIONS),
    )
    half_hours = HALF_HOURS_PER_DAY if complete else max(0, expected // 6 - 2)
    add("rooftop_pv: half hours per region", rooftop >= half_hours, rooftop,
        f"at least {half_hours}", error=False)  # fmt: skip

    nulls = scalar("select count(*) from dispatch_price where rrp is null") + scalar(
        "select count(*) from dispatch_region where total_demand_mw is null"
    )
    add("price and demand are never null", nulls == 0, nulls, 0)

    cap = price_cap(day)
    outside = scalar(
        "select count(*) from dispatch_price where rrp < ? or rrp > ?", MARKET_FLOOR_PRICE, cap
    )
    add(f"price within {MARKET_FLOOR_PRICE:.0f} and {cap:.0f} $/MWh", outside == 0, outside, 0)

    odd = scalar(
        "select count(*) from dispatch_region where total_demand_mw not between -2000 and 20000"
    )
    add("demand is plausible", odd == 0, odd, 0)

    unpriced = scalar(
        """select count(*) from dispatch_region r where not exists (
             select 1 from dispatch_price p where p.interval_end = r.interval_end
             and p.region_id = r.region_id and p.intervention = 0)"""
    )
    add("every demand row has a settlement price", unpriced == 0, unpriced, 0)

    unmapped = scalar(
        """select sum(abs(scada_mw)) filter (g.duid is null) / nullif(sum(abs(scada_mw)), 0)
           from unit_scada s left join generator g using (duid)"""
    )
    add(
        "share of MW with no fuel mapping", unmapped <= MAX_UNMAPPED_SHARE,
        f"{unmapped:.2%}", f"at most {MAX_UNMAPPED_SHARE:.0%}", error=False,
    )  # fmt: skip
    other = scalar("select count(*) from generator where fuel_group = 'Other'")
    add("every energy source has a fuel group", other == 0, other, 0, error=False)

    # Interconnector flows cancel across the NEM, so metered output should track demand.
    gap = scalar(
        """with supply as (
             select interval_end, sum(scada_mw) as mw from unit_scada
             join generator using (duid) group by 1),
           demand as (
             select interval_end, sum(total_demand_mw) as mw from (
               select * from dispatch_region
               qualify intervention = max(intervention) over (partition by interval_end, region_id))
             group by 1)
           select median(abs(supply.mw - demand.mw) / demand.mw)
           from supply join demand using (interval_end) where demand.mw > 0"""
    )
    add(
        "NEM supply against demand, median gap", gap <= MAX_BALANCE_GAP,
        f"{gap:.1%}", f"at most {MAX_BALANCE_GAP:.0%}", error=False,
    )  # fmt: skip

    links = [
        row[0]
        for row in connection.execute(
            "select distinct interconnector_id from dispatch_interconnector order by 1"
        ).fetchall()
    ]
    add("every interconnector is known", links == sorted(INTERCONNECTORS), links,
        sorted(INTERCONNECTORS), error=False)  # fmt: skip

    # Each region's flows should add up to the net interchange AEMO reports, apart from losses.
    connection.execute("create or replace temp table link (id varchar, region varchar, way int)")
    connection.executemany(
        "insert into link values (?, ?, ?)",
        [(link, region, way) for link, pair in INTERCONNECTORS.items()
         for region, way in zip(pair, (1, -1), strict=True)],
    )  # fmt: skip
    worst = scalar(
        """with flow as (
             select interval_end, intervention, region as region_id, sum(flow_mw * way) as mw
             from dispatch_interconnector join link on id = interconnector_id group by all)
           select max(gap) from (
             select region_id, median(abs(mw - net_interchange_mw)) as gap
             from flow join dispatch_region using (interval_end, intervention, region_id)
             group by 1)"""
    )
    add(
        "interconnector flows against net interchange", worst <= MAX_INTERCHANGE_GAP,
        f"{worst:.0f} MW", f"at most {MAX_INTERCHANGE_GAP:.0f} MW", error=False,
    )  # fmt: skip
    return checks


def run_forecast(connection: duckdb.DuckDBPyConnection) -> list[Check]:
    """Check AEMO's newest forecast. A page without a forecast is better than one with holes."""
    first, last, steps, fewest = connection.execute(
        """select min(interval_end), max(interval_end), count(distinct interval_end), min(n)
           from (select interval_end, count(distinct region_id) filter (
                   rrp is not null and total_demand_mw is not null) as n
                 from dispatch_price join dispatch_region using (interval_end, region_id)
                 group by interval_end)"""
    ).fetchone()
    expected = (last - first) // timedelta(minutes=30) + 1 if steps else 1
    cap = max(price_cap(first.date()), price_cap(last.date())) if steps else 0.0
    outside = connection.execute(
        "select count(*) from dispatch_price where rrp < ? or rrp > ?", [MARKET_FLOOR_PRICE, cap]
    ).fetchone()[0]
    return [
        Check("forecast: half hours", "error", steps == expected, str(steps), str(expected)),
        Check(
            "forecast: regions with a price and demand", "error", fewest == len(REGIONS),
            str(fewest or 0), str(len(REGIONS)),
        ),
        Check(
            f"forecast price within {MARKET_FLOOR_PRICE:.0f} and {cap:.0f} $/MWh", "error",
            outside == 0, str(outside), "0",
        ),
    ]  # fmt: skip


def failures(checks: list[Check]) -> list[Check]:
    """The checks that stop publication."""
    return [check for check in checks if not check.passed and check.severity == "error"]


def as_dicts(checks: list[Check]) -> list[dict]:
    return [asdict(check) for check in checks]
