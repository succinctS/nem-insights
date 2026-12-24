"""Small helpers for running DuckDB over the Parquet layers."""

from __future__ import annotations

from datetime import date
from pathlib import Path

import duckdb
import pyarrow as pa

SILVER_TABLES = (
    "dispatch_price", "dispatch_region", "dispatch_interconnector", "dispatch_constraint",
    "unit_scada", "rooftop_pv", "generator",
)  # fmt: skip


def connect() -> duckdb.DuckDBPyConnection:
    """One thread, because parallel sums of floats differ in the last digit between runs."""
    return duckdb.connect(":memory:", config={"threads": 1})


def silver_day(root: Path, day: date) -> duckdb.DuckDBPyConnection:
    """A connection with one day of silver loaded under the plain table names."""
    connection = connect()
    for name in SILVER_TABLES:
        path = root / "silver" / name / f"market_date={day}" / "data.parquet"
        connection.execute(
            f"create table {name} as select * from read_parquet(?, hive_partitioning = false)",
            [str(path)],
        )
    return connection


def silver_forecast(root: Path) -> duckdb.DuckDBPyConnection:
    """A connection with the newest forecast loaded under the names of the dispatch tables.

    The two have the same columns, so the same SQL shapes both. AEMO marks a forecast made during an
    intervention, but may give one run for it, so its lowest run sets the price.
    """
    connection = connect()
    connection.execute(
        """create table dispatch_price as
           select * replace (0 as intervention) from read_parquet(?)
           qualify intervention = min(intervention) over (partition by interval_end, region_id)""",
        [str(root / "silver" / "forecast_price" / "data.parquet")],
    )
    for name in ("region", "interconnector"):
        connection.execute(
            f"create table dispatch_{name} as from read_parquet(?)",
            [str(root / "silver" / f"forecast_{name}" / "data.parquet")],
        )
    return connection


def arrow(
    connection: duckdb.DuckDBPyConnection, query: str, parameters: list | None = None
) -> pa.Table:
    return connection.sql(query, params=parameters or None).to_arrow_table()
