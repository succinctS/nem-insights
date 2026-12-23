"""Runs one market day from NEMWeb to gold and records what happened."""

from __future__ import annotations

import hashlib
import json
import logging
import uuid
from datetime import UTC, date, datetime
from pathlib import Path

import pyarrow.parquet as pq

from . import __version__, gold, quality, silver
from .bronze import BronzeStore
from .files import write_atomic
from .nemweb import NemWebClient
from .sql import silver_day

log = logging.getLogger(__name__)

GOLD_INPUTS = {
    "region_interval": ["silver.dispatch_price", "silver.dispatch_region"],
    "fuel_mix_interval": ["silver.unit_scada", "silver.rooftop_pv", "silver.generator"],
    "region_day": ["gold.region_interval"],
    "interconnector_interval": ["silver.dispatch_interconnector"],
    "constraint_day": ["silver.dispatch_constraint"],
    "fcas_day": ["silver.dispatch_price"],
    "battery_day": ["silver.unit_scada", "silver.generator", "gold.region_interval"],
    "price_spike_event": ["gold.region_interval"],
    "price_spike_constraint": ["gold.price_spike_event", "silver.dispatch_constraint"],
    "price_spike_station": ["gold.price_spike_event", "silver.unit_scada", "silver.generator"],
}


def run_day(root: Path, client: NemWebClient | None, day: date, *, current: bool = False) -> dict:
    """Load one day. Safe to repeat: finished downloads are skipped, partitions replaced.

    With no client, silver and gold are rebuilt from the files already in bronze.
    """
    started = datetime.now(UTC)
    bronze = BronzeStore(root)
    if client is None:
        generators, rooftop = bronze.landed_generators(), bronze.landed_rooftop(day)
    else:
        if current and not bronze.has_archive(day):
            bronze.land_current(client, day)
        else:
            bronze.land_archive(client, day)
        generators = bronze.land_generators(client)
        rooftop = bronze.land_rooftop(client, day)

    silver_outputs, inputs = silver.build(root, bronze, generators, rooftop, day)
    with silver_day(root, day) as connection:
        checks = quality.run(connection, day, complete=bronze.has_archive(day))
    failures = [check for check in checks if not check.passed and check.severity == "error"]
    gold_outputs = {} if failures else gold.build(root, day)

    outputs = [
        _output(root, f"silver.{name}", path, [_source(root, file) for file in inputs[name]])
        for name, path in silver_outputs.items()
    ] + [
        _output(root, f"gold.{name}", path, [{"dataset": source} for source in GOLD_INPUTS[name]])
        for name, path in gold_outputs.items()
    ]
    record = {
        "run_id": str(uuid.uuid4()),
        "market_date": day.isoformat(),
        "status": "blocked" if failures else "published",
        "code_version": __version__,
        "started_at": started.isoformat(timespec="seconds"),
        "finished_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "checks": quality.as_dicts(checks),
        "outputs": outputs,
    }
    path = root / "runs" / f"market_date={day}" / f"{started:%Y%m%dT%H%M%S%f}.json"
    write_atomic(path, json.dumps(record, indent=2).encode())

    for check in checks:
        if not check.passed:
            log.warning("%s failed (%s): %s, expected %s",
                        check.name, check.severity, check.observed, check.expected)  # fmt: skip
    if failures:
        names = "; ".join(check.name for check in failures)
        raise quality.QualityError(f"{day}: gold not published. Failed: {names}. See {path}")
    return record


def _source(root: Path, file) -> dict:
    return {"file": str(file.path.relative_to(root)), "sha256": file.sha256, "url": file.url}


def _output(root: Path, dataset: str, path: Path, inputs: list[dict]) -> dict:
    return {
        "dataset": dataset,
        "file": str(path.relative_to(root)),
        "rows": pq.read_metadata(path).num_rows,
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "inputs": inputs,
    }
