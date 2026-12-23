"""Silver: typed, de-duplicated tables, one Parquet file per market day.

A partition is a pure function of the bronze files for its day. It is rebuilt whole and
swapped in, so loading a day twice gives the same rows as loading it once.
"""

from __future__ import annotations

import logging
from datetime import date, datetime
from pathlib import Path

import pyarrow as pa

from . import mms
from .bronze import BronzeFile, BronzeStore, read_reports
from .config import DISPATCH_IS, DISPATCH_SCADA, FUEL_GROUPS, REGIONS, market_date
from .files import write_parquet

log = logging.getLogger(__name__)

_TS, _S, _F, _I = pa.timestamp("s"), pa.string(), pa.float64(), pa.int32()
PRICE = pa.schema(
    [("interval_end", _TS), ("region_id", _S), ("intervention", _I), ("rrp", _F),
     ("source_file", _S)]
)  # fmt: skip
REGION = pa.schema(
    [("interval_end", _TS), ("region_id", _S), ("intervention", _I), ("total_demand_mw", _F),
     ("available_generation_mw", _F), ("dispatchable_generation_mw", _F),
     ("net_interchange_mw", _F), ("source_file", _S)]
)  # fmt: skip
SCADA = pa.schema(
    [("interval_end", _TS), ("duid", _S), ("scada_mw", _F), ("source_file", _S)]
)  # fmt: skip
ROOFTOP = pa.schema(
    [("half_hour_end", _TS), ("region_id", _S), ("rooftop_mw", _F), ("source_file", _S)]
)  # fmt: skip
GENERATOR = pa.schema(
    [("duid", _S), ("station_name", _S), ("region_id", _S), ("energy_source", _S),
     ("fuel_group", _S), ("source_file", _S)]
)  # fmt: skip


def _timestamp(value: str) -> datetime:
    return datetime.strptime(value, "%Y/%m/%d %H:%M:%S")


def _number(value: str) -> float | None:
    return float(value) if value.strip() else None


def _table(rows: dict[tuple, dict], schema: pa.Schema) -> pa.Table:
    return pa.Table.from_pylist([rows[key] for key in sorted(rows)], schema=schema)


def _dispatch(files: list[BronzeFile], day: date) -> tuple[pa.Table, pa.Table]:
    prices: dict[tuple, dict] = {}
    regions: dict[tuple, dict] = {}
    # Reports arrive sorted by name, which ends in AEMO's sequence number. A later file for
    # the same key is a correction, so it wins.
    for name, text in read_reports(files):
        tables = mms.parse(text, name)
        for row in tables.get("DISPATCH.PRICE", []):
            end = _timestamp(row["SETTLEMENTDATE"])
            if market_date(end) != day:
                continue
            key = (end, row["REGIONID"], int(float(row["INTERVENTION"])))
            prices[key] = {
                "interval_end": key[0], "region_id": key[1], "intervention": key[2],
                "rrp": _number(row["RRP"]), "source_file": name,
            }  # fmt: skip
        for row in tables.get("DISPATCH.REGIONSUM", []):
            end = _timestamp(row["SETTLEMENTDATE"])
            if market_date(end) != day:
                continue
            key = (end, row["REGIONID"], int(float(row["INTERVENTION"])))
            regions[key] = {
                "interval_end": key[0], "region_id": key[1], "intervention": key[2],
                "total_demand_mw": _number(row["TOTALDEMAND"]),
                "available_generation_mw": _number(row["AVAILABLEGENERATION"]),
                "dispatchable_generation_mw": _number(row["DISPATCHABLEGENERATION"]),
                "net_interchange_mw": _number(row["NETINTERCHANGE"]), "source_file": name,
            }  # fmt: skip
    return _table(prices, PRICE), _table(regions, REGION)


def _scada(files: list[BronzeFile], day: date) -> pa.Table:
    rows: dict[tuple, dict] = {}
    for name, text in read_reports(files):
        for row in mms.parse(text, name).get("DISPATCH.UNIT_SCADA", []):
            end = _timestamp(row["SETTLEMENTDATE"])
            if market_date(end) == day:
                rows[(end, row["DUID"])] = {
                    "interval_end": end, "duid": row["DUID"],
                    "scada_mw": _number(row["SCADAVALUE"]), "source_file": name,
                }  # fmt: skip
    return _table(rows, SCADA)


def _rooftop(files: list[BronzeFile], day: date) -> pa.Table:
    rows: dict[tuple, dict] = {}
    for name, text in read_reports(files):
        for row in mms.parse(text, name).get("ROOFTOP.ACTUAL", []):
            end = _timestamp(row["INTERVAL_DATETIME"])
            # The feed also has sub-regions such as QLDC. They would count the same panels twice.
            if market_date(end) == day and row["REGIONID"] in REGIONS:
                rows[(end, row["REGIONID"])] = {
                    "half_hour_end": end, "region_id": row["REGIONID"],
                    "rooftop_mw": _number(row["POWER"]), "source_file": name,
                }  # fmt: skip
    return _table(rows, ROOFTOP)


def _generators(file: BronzeFile) -> pa.Table:
    """One row per DUID. AEMO lists a row per physical generating set."""
    rows: dict[tuple, dict] = {}
    for name, text in read_reports([file]):
        for row in mms.parse(text, name).get("CO2EII.PUBLISHING", []):
            source = row["CO2E_ENERGY_SOURCE"].strip()
            rows.setdefault(
                (row["DUID"],),
                {
                    "duid": row["DUID"], "station_name": row["STATIONNAME"],
                    "region_id": row["REGIONID"], "energy_source": source,
                    "fuel_group": FUEL_GROUPS.get(source.lower(), "Other"), "source_file": name,
                },
            )  # fmt: skip
    return _table(rows, GENERATOR)


def build(
    root: Path,
    bronze: BronzeStore,
    generators: BronzeFile,
    rooftop: list[BronzeFile],
    day: date,
) -> tuple[dict[str, Path], dict[str, list[BronzeFile]]]:
    """Rebuild every silver table for a day. Returns the outputs and their bronze inputs."""
    dispatch_files = bronze.files_for(DISPATCH_IS, day)
    scada_files = bronze.files_for(DISPATCH_SCADA, day)
    prices, regions = _dispatch(dispatch_files, day)
    tables = {
        "dispatch_price": (prices, dispatch_files),
        "dispatch_region": (regions, dispatch_files),
        "unit_scada": (_scada(scada_files, day), scada_files),
        "rooftop_pv": (_rooftop(rooftop, day), rooftop),
        "generator": (_generators(generators), [generators]),
    }
    outputs = {}
    for name, (table, _) in tables.items():
        path = root / "silver" / name / f"market_date={day}" / "data.parquet"
        write_parquet(path, table)
        outputs[name] = path
        log.info("silver %s %s: %d rows", name, day, table.num_rows)
    return outputs, {name: files for name, (_, files) in tables.items()}
