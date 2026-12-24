"""The live page's data: the newest 24 hours in one small JSON file (ADR 0014)."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from pathlib import Path

from .config import INTERVAL, INTERVALS_PER_DAY, REGIONS, SPIKE_THRESHOLD, market_date, price_cap
from .export import ATTRIBUTION, _dump
from .sql import connect

log = logging.getLogger(__name__)


def export_live(root: Path, out: Path) -> datetime:
    """Write live.json and return the end of its newest interval.

    Arrays hold 288 five-minute intervals, oldest first. The last one ends at `latest`, the
    newest interval that every region has. A null means no data. It is never filled in here:
    rooftop solar arrives up to an hour late, and the page has to say so.
    """
    gold = root / "gold"
    newest = sorted((gold / "region_interval").glob("market_date=*/data.parquet"))[-2:]
    if not newest:
        raise FileNotFoundError(f"no gold data under {gold}")
    fuel_files = [gold / "fuel_mix_interval" / path.parent.name / path.name for path in newest]

    with connect() as connection:
        latest = connection.execute(
            """select max(interval_end) from (
                 select interval_end from read_parquet(?) where rrp is not null
                 group by 1 having count(distinct region_id) = ?)""",
            [[str(path) for path in newest], len(REGIONS)],
        ).fetchone()[0]
        if latest is None:
            raise ValueError("no interval has a price for every region")
        start = latest - INTERVAL * INTERVALS_PER_DAY
        market = connection.execute(
            """select interval_end, region_id, rrp, total_demand_mw, net_interchange_mw
               from read_parquet(?) where interval_end > ? and interval_end <= ?""",
            [[str(path) for path in newest], start, latest],
        ).fetchall()
        fuels = connection.execute(
            """select interval_end, region_id, fuel_group, generation_mw, consumption_mw
               from read_parquet(?) where interval_end > ? and interval_end <= ?
               order by fuel_group""",
            [[str(path) for path in fuel_files], start, latest],
        ).fetchall()

    def empty() -> list:
        return [None] * INTERVALS_PER_DAY

    def slot(end: datetime) -> int:
        return (end - start) // INTERVAL - 1

    def rounded(value: float | None) -> int | None:
        return None if value is None else round(value)

    regions = {
        region: {"price": empty(), "demand": empty(), "flow": empty(), "charging": empty(),
                 "fuel": {}}
        for region in REGIONS
    }  # fmt: skip
    for end, region, rrp, demand, flow in market:
        n = slot(end)
        regions[region]["price"][n] = None if rrp is None else round(rrp, 2)
        regions[region]["demand"][n] = rounded(demand)
        regions[region]["flow"][n] = rounded(flow)
    for end, region, group, generated, consumed in fuels:
        n = slot(end)
        regions[region]["fuel"].setdefault(group, empty())[n] = rounded(generated)
        if group == "Battery":
            regions[region]["charging"][n] = rounded(consumed)

    _dump(
        out / "live.json",
        {
            "attribution": ATTRIBUTION,
            "exported_at": datetime.now(UTC).isoformat(timespec="seconds"),
            "latest": latest.isoformat(),
            "price_cap": price_cap(market_date(latest)),
            "spike_threshold": SPIKE_THRESHOLD,
            "regions": regions,
        },
    )
    log.info("exported 24 hours to %s", latest)
    return latest
