"""The live page's data, in one JSON file (ADR 0014).

The newest 24 hours, AEMO's forecast for the next 24, and what is usual at each time of day.
"""

from __future__ import annotations

import logging
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import duckdb

from .config import (
    HALF_HOUR,
    HALF_HOURS_PER_DAY,
    INTERCONNECTORS,
    INTERVAL,
    INTERVALS_PER_DAY,
    REGIONS,
    SPIKE_THRESHOLD,
    market_date,
    price_cap,
)
from .export import _dump
from .sql import connect

log = logging.getLogger(__name__)
ATTRIBUTION = "Source: AEMO, NEMWeb Dispatch, Pre-dispatch, Rooftop PV and CDEII reports."
USUAL_DAYS = 28
FEWEST_USUAL_DAYS = 7
# The range most values fall in: the middle eight in ten.
USUAL_RANGE = [0.1, 0.5, 0.9]
HALF_HOUR_OF_DAY = """(60 * hour(interval_end - interval 5 minute)
                     + minute(interval_end - interval 5 minute)) // 30"""
RENEWABLE = ("Hydro", "Wind", "Solar (grid-scale)", "Rooftop solar")


def export_live(root: Path, out: Path) -> datetime:
    """Write live.json and return the end of its newest interval.

    Arrays hold 288 five-minute intervals, oldest first. The last one ends at `latest`, the
    newest interval that every region has. A null means no data. It is never filled in here:
    rooftop solar arrives up to an hour late, and the page has to say so.
    """
    gold = root / "gold"
    with connect() as connection:
        days = _loaded(gold)[-2:]
        if not days:
            raise FileNotFoundError(f"no gold data under {gold}")
        latest = connection.execute(
            """select max(interval_end) from (
                 select interval_end from read_parquet(?) where rrp is not null
                 group by 1 having count(distinct region_id) = ?)""",
            [_files(gold, "region_interval", days), len(REGIONS)],
        ).fetchone()[0]
        if latest is None:
            raise ValueError("no interval has a price for every region")
        content = {
            "attribution": ATTRIBUTION,
            "exported_at": datetime.now(UTC).isoformat(timespec="seconds"),
            "latest": latest.isoformat(),
            "price_cap": price_cap(market_date(latest)),
            "spike_threshold": SPIKE_THRESHOLD,
            "regions": _regions(connection, gold, days, latest),
            "links": _links(connection, gold, days, latest),
            "forecast": _forecast(connection, gold, latest),
            "usual": _usual(connection, gold, market_date(latest)),
        }
    _dump(out / "live.json", content)
    log.info("exported 24 hours to %s", latest)
    return latest


def _loaded(gold: Path) -> list[date]:
    return sorted(
        date.fromisoformat(path.parent.name.removeprefix("market_date="))
        for path in (gold / "region_interval").glob("market_date=*/data.parquet")
    )


def _files(gold: Path, table: str, days: list[date]) -> list[str]:
    paths = (gold / table / f"market_date={day}" / "data.parquet" for day in days)
    return [str(path) for path in paths if path.exists()]


def _empty(length: int = INTERVALS_PER_DAY) -> list:
    return [None] * length


def _rounded(value: float | None, digits: int | None = None) -> float | None:
    return None if value is None else round(value, digits)


def _regions(
    connection: duckdb.DuckDBPyConnection, gold: Path, days: list[date], latest: datetime
) -> dict:
    """Price, demand, net flow and output by fuel in each region."""
    start = latest - INTERVAL * INTERVALS_PER_DAY
    regions = {
        region: {"price": _empty(), "demand": _empty(), "flow": _empty(), "charging": _empty(),
                 "fuel": {}}
        for region in REGIONS
    }  # fmt: skip
    for end, region, rrp, demand, flow in connection.execute(
        """select interval_end, region_id, rrp, total_demand_mw, net_interchange_mw
           from read_parquet(?) where interval_end > ? and interval_end <= ?""",
        [_files(gold, "region_interval", days), start, latest],
    ).fetchall():
        n = (end - start) // INTERVAL - 1
        regions[region]["price"][n] = _rounded(rrp, 2)
        regions[region]["demand"][n] = _rounded(demand)
        regions[region]["flow"][n] = _rounded(flow)
    for end, region, group, generated, consumed in connection.execute(
        """select interval_end, region_id, fuel_group, generation_mw, consumption_mw
           from read_parquet(?) where interval_end > ? and interval_end <= ?
           order by fuel_group""",
        [_files(gold, "fuel_mix_interval", days), start, latest],
    ).fetchall():
        n = (end - start) // INTERVAL - 1
        regions[region]["fuel"].setdefault(group, _empty())[n] = _rounded(generated)
        if group == "Battery":
            regions[region]["charging"][n] = _rounded(consumed)
    return regions


def _add_link(links: dict, link: str, n: int, values: tuple, kind: str | None) -> None:
    """Fill one interval of a link. `held` lists runs at a limit as [first, count, kind]."""
    entry = links[link]
    for name, value in zip(("flow", "export", "import"), values, strict=True):
        entry[name][n] = _rounded(value)
    if kind is None:
        return
    held = entry["held"]
    if held and held[-1][0] + held[-1][1] == n and held[-1][2] == kind:
        held[-1][1] += 1
    else:
        held.append([n, 1, kind])


def _blank_links(length: int) -> dict:
    return {
        link: {name: _empty(length) for name in ("flow", "export", "import")} | {"held": []}
        for link in INTERCONNECTORS
    }


def _links(
    connection: duckdb.DuckDBPyConnection, gold: Path, days: list[date], latest: datetime
) -> dict:
    """Flow and limits of each interconnector, and when it was at one."""
    start = latest - INTERVAL * INTERVALS_PER_DAY
    links = _blank_links(INTERVALS_PER_DAY)
    for end, link, *values, kind in connection.execute(
        """select interval_end, interconnector_id, flow_mw, export_limit_mw, import_limit_mw,
                  at_limit
           from read_parquet(?) where interval_end > ? and interval_end <= ?
             and interconnector_id = any(?)
           order by interval_end""",
        [_files(gold, "interconnector_interval", days), start, latest, list(INTERCONNECTORS)],
    ).fetchall():
        _add_link(links, link, (end - start) // INTERVAL - 1, values, kind)
    return links


def _forecast(connection: duckdb.DuckDBPyConnection, gold: Path, latest: datetime) -> dict | None:
    """The half hours of AEMO's newest forecast that end after `latest`, up to a day ahead.

    None if no forecast is loaded or the newest has run out.
    """
    files = [gold / f"forecast_{name}" / "data.parquet" for name in ("region", "interconnector")]
    if not all(file.exists() for file in files):
        return None
    window = "interval_end > $latest and interval_end <= $latest + interval 24 hour"
    market = connection.execute(
        f"""select issued_at, interval_end, region_id, rrp, total_demand_mw
            from read_parquet($file) where {window} order by interval_end""",
        {"file": str(files[0]), "latest": latest},
    ).fetchall()
    if not market:
        return None
    first, last = market[0][1], market[-1][1]
    length = (last - first) // HALF_HOUR + 1
    regions = {region: {"price": _empty(length), "demand": _empty(length)} for region in REGIONS}
    for _, end, region, rrp, demand in market:
        n = (end - first) // HALF_HOUR
        regions[region]["price"][n] = _rounded(rrp, 2)
        regions[region]["demand"][n] = _rounded(demand)
    links = _blank_links(length)
    for end, link, *values, kind in connection.execute(
        f"""select interval_end, interconnector_id, flow_mw, export_limit_mw, import_limit_mw,
                   at_limit
            from read_parquet($file) where {window} and interconnector_id = any($links)
            order by interval_end""",
        {"file": str(files[1]), "latest": latest, "links": list(INTERCONNECTORS)},
    ).fetchall():
        _add_link(links, link, (end - first) // HALF_HOUR, values, kind)
    return {
        "issued_at": market[0][0].isoformat(), "first": first.isoformat(),
        "regions": regions, "links": links,
    }  # fmt: skip


def _usual(connection: duckdb.DuckDBPyConnection, gold: Path, today: date) -> dict | None:
    """The usual range at each half hour of the day, over the days before this one.

    Each list runs from the half hour ending 00:30 to the one ending at midnight, as
    [low, middle, high]. The extremes are the least and most of any interval in those days.
    """
    days = [day for day in _loaded(gold) if today - timedelta(days=USUAL_DAYS) <= day < today]
    if len(days) < FEWEST_USUAL_DAYS:
        return None
    regions: dict[str, dict] = {
        region: {"price": _empty(HALF_HOURS_PER_DAY), "demand": _empty(HALF_HOURS_PER_DAY)}
        for region in REGIONS
    }
    for region, n, price, demand in connection.execute(
        f"""select region_id, {HALF_HOUR_OF_DAY} as slot, quantile_cont(rrp, {USUAL_RANGE}),
                   quantile_cont(total_demand_mw, {USUAL_RANGE})
            from read_parquet(?) group by all""",
        [_files(gold, "region_interval", days)],
    ).fetchall():
        regions[region]["price"][n] = [_rounded(value, 1) for value in price]
        regions[region]["demand"][n] = [_rounded(value) for value in demand]
    for region, *extremes in connection.execute(
        """select region_id, min(rrp), max(rrp), min(total_demand_mw), max(total_demand_mw)
           from read_parquet(?) group by 1""",
        [_files(gold, "region_interval", days)],
    ).fetchall():
        low_price, high_price, low_demand, high_demand = extremes
        regions[region]["price_extremes"] = [_rounded(low_price, 2), _rounded(high_price, 2)]
        regions[region]["demand_extremes"] = [_rounded(low_demand), _rounded(high_demand)]
    renewable = _empty(HALF_HOURS_PER_DAY)
    for n, share in connection.execute(
        f"""with share as (
              select interval_end, sum(generation_mw) filter (fuel_group in {RENEWABLE})
                                   / nullif(sum(generation_mw), 0) as share
              from read_parquet(?) where fuel_group <> 'Battery' group by 1)
            select {HALF_HOUR_OF_DAY} as slot, quantile_cont(share, {USUAL_RANGE})
            from share group by 1""",
        [_files(gold, "fuel_mix_interval", days)],
    ).fetchall():
        renewable[n] = [_rounded(value, 3) for value in share]
    demand = _empty(HALF_HOURS_PER_DAY)
    for n, megawatts in connection.execute(
        f"""with market as (
              select interval_end, sum(total_demand_mw) as mw from read_parquet(?) group by 1)
            select {HALF_HOUR_OF_DAY} as slot, quantile_cont(mw, {USUAL_RANGE})
            from market group by 1""",
        [_files(gold, "region_interval", days)],
    ).fetchall():
        demand[n] = [_rounded(value) for value in megawatts]
    return {"days": len(days), "regions": regions, "demand": demand, "renewable": renewable}
