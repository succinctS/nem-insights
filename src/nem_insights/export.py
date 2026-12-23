"""Site data: compact JSON files taken from gold for the static dashboards (ADR 0006)."""

from __future__ import annotations

import json
import logging
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from .config import INTERVALS_PER_DAY, REGIONS, SPIKE_THRESHOLD, price_cap
from .files import write_atomic
from .sql import connect

log = logging.getLogger(__name__)
ATTRIBUTION = "Source: AEMO, NEMWeb Dispatch, Rooftop PV and CDEII reports."


def _dump(path: Path, value: object) -> None:
    write_atomic(path, json.dumps(value, separators=(",", ":"), allow_nan=False).encode())


def _slot(day: date, end: datetime, minutes: int) -> int:
    midnight = datetime(day.year, day.month, day.day)
    return int((end - midnight).total_seconds()) // (60 * minutes) - 1


def _day(gold: Path, day: date) -> dict:
    """Price, demand and net flow every five minutes, and half-hourly average output by fuel.

    Arrays start at the interval ending 00:05 (or 00:30). A null means no data.
    """
    price: dict[str, list] = {r: [None] * INTERVALS_PER_DAY for r in REGIONS}
    demand: dict[str, list] = {r: [None] * INTERVALS_PER_DAY for r in REGIONS}
    flow: dict[str, list] = {r: [None] * INTERVALS_PER_DAY for r in REGIONS}
    fuel: dict[str, dict[str, list]] = {r: {} for r in REGIONS}
    charging: dict[str, list] = {r: [None] * 48 for r in REGIONS}
    partition = f"market_date={day}"
    with connect() as connection:
        rows = connection.execute(
            """select interval_end, region_id, rrp, total_demand_mw, net_interchange_mw
               from read_parquet(?)""",
            [str(gold / "region_interval" / partition / "data.parquet")],
        ).fetchall()
        for end, region, rrp, megawatts, exported in rows:
            slot = _slot(day, end, 5)
            price[region][slot] = round(rrp, 2)
            demand[region][slot] = round(megawatts)
            flow[region][slot] = None if exported is None else round(exported)
        rows = connection.execute(
            """select time_bucket(interval 30 minute, interval_end - interval 5 minute)
                      + interval 30 minute as half_hour, region_id, fuel_group,
                      avg(generation_mw), avg(consumption_mw)
               from read_parquet(?) group by all""",
            [str(gold / "fuel_mix_interval" / partition / "data.parquet")],
        ).fetchall()
        for end, region, group, generated, consumed in rows:
            slot = _slot(day, end, 30)
            fuel[region].setdefault(group, [None] * 48)[slot] = round(generated, 1)
            if group == "Battery":
                charging[region][slot] = round(consumed, 1)
    return {
        "date": day.isoformat(), "price": price, "demand": demand, "flow": flow,
        "fuel": {region: dict(sorted(groups.items())) for region, groups in fuel.items()},
        "charging": charging,
    }  # fmt: skip


def _latest_run(root: Path, day: date) -> dict:
    record = json.loads(max((root / "runs" / f"market_date={day}").glob("*.json")).read_text())
    return {
        "date": day.isoformat(),
        "status": record["status"],
        "passed": sum(check["passed"] for check in record["checks"]),
        "total": len(record["checks"]),
        "notes": [check["name"] for check in record["checks"] if not check["passed"]],
        "finished_at": record["finished_at"],
    }


def export(root: Path, out: Path, days: int = 28) -> list[date]:
    """Write the newest unbroken run of days for the site.

    The index is written last, so it never points at a file that is not there yet.
    """
    gold = root / "gold"
    loaded = sorted(
        date.fromisoformat(path.parent.name.removeprefix("market_date="))
        for path in (gold / "region_interval").glob("market_date=*/data.parquet")
    )
    if not loaded:
        raise FileNotFoundError(f"no gold data under {gold}")
    newest = loaded[-1]
    loaded = [day for n in range(days) if (day := newest - timedelta(days=n)) in loaded]
    loaded = sorted(day for n, day in enumerate(loaded) if day == newest - timedelta(days=n))
    for day in loaded:
        _dump(out / "days" / f"{day}.json", _day(gold, day))
    with connect() as connection:
        spikes = connection.execute(
            """select region_id, start_time, end_time, duration_minutes, peak_rrp, avg_rrp
               from read_parquet(?) where end_time > ? and start_time < ? order by start_time""",
            [
                str(gold / "price_spike_event" / "data.parquet"),
                loaded[0],
                loaded[-1] + timedelta(days=1),
            ],
        ).fetchall()
    _dump(
        out / "index.json",
        {
            "attribution": ATTRIBUTION,
            "exported_at": datetime.now(UTC).isoformat(timespec="seconds"),
            "days": [day.isoformat() for day in loaded],
            "price_cap": price_cap(newest),
            "spike_threshold": SPIKE_THRESHOLD,
            "spikes": [
                {
                    "region": region, "start": start.isoformat(), "end": end.isoformat(),
                    "minutes": minutes, "peak": round(peak, 2), "average": average,
                }
                for region, start, end, minutes, peak, average in spikes
            ],
            "runs": [_latest_run(root, day) for day in loaded],
        },
    )  # fmt: skip
    log.info("exported %d days to %s", len(loaded), out)
    return loaded
