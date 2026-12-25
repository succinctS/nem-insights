"""Silver: typed, de-duplicated tables, one Parquet file per market day.

A partition is a pure function of the bronze files for its day. It is rebuilt whole and
swapped in, so loading a day twice gives the same rows as loading it once.
"""

from __future__ import annotations

import logging
from datetime import date, datetime
from functools import lru_cache
from pathlib import Path

import pyarrow as pa

from . import mms
from .bronze import BronzeFile, BronzeStore, read_reports
from .config import (
    DISPATCH_IS,
    DISPATCH_SCADA,
    FCAS_MARKETS,
    FUEL_GROUPS,
    REGIONS,
    market_date,
)
from .files import write_parquet

log = logging.getLogger(__name__)

_TS, _S, _F, _I = pa.timestamp("s"), pa.string(), pa.float64(), pa.int32()
PRICE = pa.schema(
    [("interval_end", _TS), ("region_id", _S), ("intervention", _I), ("rrp", _F),
     *((f"{market.lower()}_rrp", _F) for market in FCAS_MARKETS), ("source_file", _S)]
)  # fmt: skip
REGION = pa.schema(
    [("interval_end", _TS), ("region_id", _S), ("intervention", _I), ("total_demand_mw", _F),
     ("available_generation_mw", _F), ("dispatchable_generation_mw", _F),
     ("net_interchange_mw", _F), ("wind_available_mw", _F), ("wind_dispatched_mw", _F),
     ("solar_available_mw", _F), ("solar_dispatched_mw", _F), ("battery_stored_mwh", _F),
     ("source_file", _S)]
)  # fmt: skip
INTERCONNECTOR = pa.schema(
    [("interval_end", _TS), ("interconnector_id", _S), ("intervention", _I), ("flow_mw", _F),
     ("metered_flow_mw", _F), ("losses_mw", _F), ("export_limit_mw", _F), ("import_limit_mw", _F),
     ("export_constraint_id", _S), ("import_constraint_id", _S), ("source_file", _S)]
)  # fmt: skip
CONSTRAINT = pa.schema(
    [("interval_end", _TS), ("constraint_id", _S), ("intervention", _I),
     ("marginal_value", _F), ("rhs", _F), ("source_file", _S)]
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


@lru_cache(maxsize=4096)  # A day has 400,000 rows and 288 different times.
def _timestamp(value: str) -> datetime:
    return datetime.strptime(value, "%Y/%m/%d %H:%M:%S")


def _number(value: str) -> float | None:
    return float(value) if value.strip() else None


def _table(rows: dict[tuple, dict], schema: pa.Schema) -> pa.Table:
    return pa.Table.from_pylist([rows[key] for key in sorted(rows)], schema=schema)


def _price(row: dict[str, str]) -> dict:
    fcas = {f"{market.lower()}_rrp": _number(row[f"{market}RRP"]) for market in FCAS_MARKETS}
    return {"region_id": row["REGIONID"], "rrp": _number(row["RRP"]), **fcas}


def _region(row: dict[str, str]) -> dict:
    return {
        "region_id": row["REGIONID"],
        "total_demand_mw": _number(row["TOTALDEMAND"]),
        "available_generation_mw": _number(row["AVAILABLEGENERATION"]),
        "dispatchable_generation_mw": _number(row["DISPATCHABLEGENERATION"]),
        "net_interchange_mw": _number(row["NETINTERCHANGE"]),
        # UIGF is AEMO's forecast of what the weather allows, before any limit or offer.
        "wind_available_mw": _number(row["SS_WIND_UIGF"]),
        "wind_dispatched_mw": _number(row["SS_WIND_CLEAREDMW"]),
        "solar_available_mw": _number(row["SS_SOLAR_UIGF"]),
        "solar_dispatched_mw": _number(row["SS_SOLAR_CLEAREDMW"]),
        "battery_stored_mwh": _number(row["BDU_ENERGY_STORAGE"]),
    }


def _interconnector(row: dict[str, str]) -> dict:
    return {
        "interconnector_id": row["INTERCONNECTORID"],
        "flow_mw": _number(row["MWFLOW"]),
        "metered_flow_mw": _number(row["METEREDMWFLOW"]),
        "losses_mw": _number(row["MWLOSSES"]),
        "export_limit_mw": _number(row["EXPORTLIMIT"]),
        "import_limit_mw": _number(row["IMPORTLIMIT"]),
        "export_constraint_id": row["EXPORTGENCONID"],
        "import_constraint_id": row["IMPORTGENCONID"],
    }


def _constraint(row: dict[str, str]) -> dict | None:
    """A binding constraint. The other 900 or so in each report had no effect on the result."""
    value = _number(row["MARGINALVALUE"])
    if not value:
        return None
    return {
        "constraint_id": row["CONSTRAINTID"], "marginal_value": value, "rhs": _number(row["RHS"]),
    }  # fmt: skip


# Silver table: the AEMO table it comes from, its key beside time and intervention, its reader
# and its schema.
DISPATCH_TABLES = {
    "dispatch_price": ("DISPATCH.PRICE", "region_id", _price, PRICE),
    "dispatch_region": ("DISPATCH.REGIONSUM", "region_id", _region, REGION),
    "dispatch_interconnector": (
        "DISPATCH.INTERCONNECTORRES", "interconnector_id", _interconnector, INTERCONNECTOR,
    ),
    "dispatch_constraint": ("DISPATCH.CONSTRAINT", "constraint_id", _constraint, CONSTRAINT),
}  # fmt: skip


# AEMO's forecast has the same columns as dispatch, so the same readers and schemas serve both.
FORECAST_TABLES = {
    "forecast_price": ("PREDISPATCH.REGION_PRICES", "region_id", _price, PRICE),
    "forecast_region": ("PREDISPATCH.REGION_SOLUTION", "region_id", _region, REGION),
    "forecast_interconnector": (
        "PREDISPATCH.INTERCONNECTOR_SOLN", "interconnector_id", _interconnector, INTERCONNECTOR,
    ),
}  # fmt: skip


def _solutions(
    files: list[BronzeFile], tables: dict, time: str, day: date | None = None
) -> dict[str, pa.Table]:
    """Read several tables from each report. `time` is the column that ends the interval."""
    found: dict[str, dict[tuple, dict]] = {name: {} for name in tables}
    # Reports arrive sorted by name, which ends in AEMO's sequence number. A later file for
    # the same key is a correction, so it wins.
    for file, text in read_reports(files):
        report = mms.parse(text, file)
        for name, (source, key, read, _) in tables.items():
            for row in report.get(source, []):
                end = _timestamp(row[time])
                if (day and market_date(end) != day) or (values := read(row)) is None:
                    continue
                run = int(float(row["INTERVENTION"]))
                found[name][end, values[key], run] = {
                    "interval_end": end, "intervention": run, "source_file": file, **values,
                }  # fmt: skip
    return {name: _table(found[name], spec[3]) for name, spec in tables.items()}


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


def inputs(
    bronze: BronzeStore, generators: BronzeFile, rooftop: list[BronzeFile], day: date
) -> dict[str, list[BronzeFile]]:
    """The bronze files that each silver table of a day is built from."""
    dispatch = bronze.files_for(DISPATCH_IS, day)
    return {
        **dict.fromkeys(DISPATCH_TABLES, dispatch),
        "unit_scada": bronze.files_for(DISPATCH_SCADA, day),
        "rooftop_pv": rooftop,
        "generator": [generators],
    }


def build(root: Path, files: dict[str, list[BronzeFile]], day: date) -> dict[str, Path]:
    """Rebuild every silver table for a day from its inputs."""
    tables = {
        **_solutions(files["dispatch_price"], DISPATCH_TABLES, "SETTLEMENTDATE", day),
        "unit_scada": _scada(files["unit_scada"], day),
        "rooftop_pv": _rooftop(files["rooftop_pv"], day),
        "generator": _generators(*files["generator"]),
    }
    outputs = {}
    for name, table in tables.items():
        path = root / "silver" / name / f"market_date={day}" / "data.parquet"
        write_parquet(path, table)
        outputs[name] = path
        log.info("silver %s %s: %d rows", name, day, table.num_rows)
    return outputs


def build_forecast(root: Path, file: BronzeFile) -> dict[str, Path]:
    """Replace the forecast tables. They hold the newest forecast only."""
    outputs = {}
    for name, table in _solutions([file], FORECAST_TABLES, "DATETIME").items():
        outputs[name] = root / "silver" / name / "data.parquet"
        write_parquet(outputs[name], table)
        log.info("silver %s: %d rows", name, table.num_rows)
    return outputs
