"""Site data: compact JSON files taken from gold for the static dashboards (ADR 0006)."""

from __future__ import annotations

import json
import logging
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from .config import (
    INTERCONNECTORS,
    INTERVALS_PER_DAY,
    REGIONS,
    SPIKE_THRESHOLD,
    cumulative_price_threshold,
    price_cap,
)
from .files import write_atomic
from .sql import connect

log = logging.getLogger(__name__)
ATTRIBUTION = "Source: AEMO, NEMWeb Dispatch, Rooftop PV and CDEII reports."
HALF_HOUR_END = (
    "time_bucket(interval 30 minute, interval_end - interval 5 minute) + interval 30 minute"
)
# Half-hourly averages: what the weather allowed, what was dispatched, and stored energy.
WEATHER = {
    "wind_available": "wind_available_mw", "wind_used": "wind_dispatched_mw",
    "solar_available": "solar_available_mw", "solar_used": "solar_dispatched_mw",
    "stored": "battery_stored_mwh",
}  # fmt: skip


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
    weather: dict[str, dict[str, list]] = {
        r: {name: [None] * 48 for name in WEATHER} for r in REGIONS
    }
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
        averages = ", ".join(f"avg({column})" for column in WEATHER.values())
        rows = connection.execute(
            f"""select {HALF_HOUR_END}, region_id, {averages}
               from read_parquet(?) group by all""",
            [str(gold / "region_interval" / partition / "data.parquet")],
        ).fetchall()
        for end, region, *values in rows:
            for name, value in zip(WEATHER, values, strict=True):
                weather[region][name][_slot(day, end, 30)] = None if value is None else round(value)
        rows = connection.execute(
            f"""select {HALF_HOUR_END} as half_hour, region_id, fuel_group,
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
        "charging": charging, "weather": weather,
    }  # fmt: skip


def _network(gold: Path, day: date) -> dict:
    """Each interconnector's flow and limits every five minutes, and what held it.

    `held` lists runs of intervals at a limit as [first, count, kind, constraint].
    """
    links = {
        link: {name: [None] * INTERVALS_PER_DAY for name in ("flow", "export", "import")}
        | {"held": []}
        for link in INTERCONNECTORS
    }
    with connect() as connection:
        rows = connection.execute(
            """select interval_end, interconnector_id, flow_mw, export_limit_mw, import_limit_mw,
                      at_limit, limited_by
               from read_parquet(?) order by interconnector_id, interval_end""",
            [str(gold / "interconnector_interval" / f"market_date={day}" / "data.parquet")],
        ).fetchall()
    for end, link, *values, kind, constraint in rows:
        slot = _slot(day, end, 5)
        for name, value in zip(("flow", "export", "import"), values, strict=True):
            links[link][name][slot] = None if value is None else round(value)
        held = links[link]["held"]
        if kind is None:
            continue
        if held and held[-1][0] + held[-1][1] == slot and held[-1][2:] == [kind, constraint]:
            held[-1][1] += 1
        else:
            held.append([slot, 1, kind, constraint])
    return {"date": day.isoformat(), "links": links}


def _daily(gold: Path, days: list[date]) -> dict:
    """Daily results that need no finer detail: frequency prices, constraints and batteries."""
    paths = {
        name: [str(gold / name / f"market_date={day}" / "data.parquet") for day in days]
        for name in ("fcas_day", "constraint_day", "battery_day")
    }
    with connect() as connection:
        fcas = connection.execute(
            """select market_date::varchar, region_id, replace(market, '_rrp', ''), avg_price,
                      round(max_price, 2)
               from read_parquet(?, hive_partitioning = true) order by all""",
            [paths["fcas_day"]],
        ).fetchall()
        constraints = connection.execute(
            """select market_date::varchar, constraint_id, intervals, avg_marginal_value
               from read_parquet(?, hive_partitioning = true)
               qualify row_number() over (partition by market_date
                                          order by intervals desc, constraint_id) <= 40
               order by market_date, intervals desc, constraint_id""",
            [paths["constraint_day"]],
        ).fetchall()
        batteries = connection.execute(
            """select station_name, region_id, market_date::varchar, round(sold_mwh, 1),
                      round(bought_mwh, 1), round(sales), round(purchases), peak_mw
               from read_parquet(?, hive_partitioning = true) order by all""",
            [paths["battery_day"]],
        ).fetchall()
    stations: dict[tuple, dict] = {}
    for name, region, day, *values in batteries:
        station = stations.setdefault((name, region), {"name": name, "region": region, "days": {}})
        station["days"][day] = values
    return {"fcas": fcas, "constraints": constraints, "batteries": list(stations.values())}


def _spikes(gold: Path, days: list[date]) -> list[dict]:
    """Spike events, with the stations that moved and the constraints that bound."""
    files = [
        str(gold / name / "data.parquet")
        for name in ("price_spike_event", "price_spike_station", "price_spike_constraint")
    ]
    with connect() as connection:
        events = connection.execute(
            """select region_id, start_time, end_time, duration_minutes, peak_rrp, avg_rrp
               from read_parquet(?) where end_time > ? and start_time < ? order by start_time""",
            [files[0], days[0], days[-1] + timedelta(days=1)],
        ).fetchall()
        stations = connection.execute("from read_parquet(?)", [files[1]]).fetchall()
        constraints = connection.execute("from read_parquet(?)", [files[2]]).fetchall()
    moved: dict[tuple, list] = {}
    for region, start, name, fuel, before, after, _ in stations:
        moved.setdefault((region, start), []).append([name, fuel, round(before), round(after)])
    bound: dict[tuple, list] = {}
    for region, start, constraint, intervals, value in constraints:
        found = bound.setdefault((region, start), [])
        if len(found) < 5:
            found.append([constraint, intervals, round(value)])
    return [
        {
            "region": region, "start": start.isoformat(), "end": end.isoformat(),
            "minutes": minutes, "peak": round(peak, 2), "average": average,
            "stations": moved.get((region, start), []),
            "constraints": bound.get((region, start), []),
        }
        for region, start, end, minutes, peak, average in events
    ]  # fmt: skip


def _latest_run(root: Path, day: date) -> dict:
    return json.loads(max((root / "runs" / f"market_date={day}").glob("*.json")).read_text())


def _run_summary(record: dict) -> dict:
    return {
        "date": record["market_date"],
        "status": record["status"],
        "passed": sum(check["passed"] for check in record["checks"]),
        "total": len(record["checks"]),
        "notes": [check["name"] for check in record["checks"] if not check["passed"]],
        "finished_at": record["finished_at"],
    }


def _run_detail(record: dict) -> dict:
    """Every check and the lineage of every table, with bronze files grouped by report."""
    tables = []
    for output in record["outputs"]:
        inputs: dict[str, dict] = {}
        for source in output["inputs"]:
            # Bronze files are named one by one. Tables are named as datasets.
            name = source.get("dataset") or ".".join(Path(source["file"]).parts[:2])
            found = inputs.setdefault(name, {"files": 0, "url": source.get("url")})
            found["files"] += 1
        tables.append(
            {
                "name": output["dataset"],
                "rows": output["rows"],
                "sha256": output["sha256"],
                "inputs": [{"name": name, **found} for name, found in inputs.items()],
            }
        )
    keys = ("run_id", "code_version", "started_at", "finished_at", "checks")
    return {"date": record["market_date"], **{key: record[key] for key in keys}, "tables": tables}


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
    runs = {day: _latest_run(root, day) for day in loaded}
    for day in loaded:
        _dump(out / "days" / f"{day}.json", _day(gold, day))
        _dump(out / "network" / f"{day}.json", _network(gold, day))
        _dump(out / "runs" / f"{day}.json", _run_detail(runs[day]))
    _dump(out / "daily.json", _daily(gold, loaded))
    _dump(
        out / "index.json",
        {
            "attribution": ATTRIBUTION,
            "exported_at": datetime.now(UTC).isoformat(timespec="seconds"),
            "days": [day.isoformat() for day in loaded],
            "price_cap": price_cap(newest),
            "cumulative_price_threshold": cumulative_price_threshold(newest),
            "spike_threshold": SPIKE_THRESHOLD,
            "spikes": _spikes(gold, loaded),
            "runs": [_run_summary(record) for record in runs.values()],
        },
    )  # fmt: skip
    log.info("exported %d days to %s", len(loaded), out)
    return loaded
