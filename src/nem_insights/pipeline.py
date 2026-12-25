"""Runs one market day from NEMWeb to gold and records what happened."""

from __future__ import annotations

import hashlib
import json
import logging
import uuid
from datetime import UTC, date, datetime
from pathlib import Path

import pyarrow.parquet as pq

from . import __version__, config, gold, mms, quality, silver, sql
from .bronze import BronzeFile, BronzeStore
from .files import write_atomic
from .nemweb import NemWebClient, NotPublishedError
from .sql import silver_day, silver_forecast

log = logging.getLogger(__name__)

# Changes with the code that makes silver and gold, so a day made by older code is made again.
BUILD = hashlib.sha256(
    b"".join(Path(module.__file__).read_bytes() for module in (config, mms, silver, gold, sql))
).hexdigest()[:12]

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
    "forecast_region": ["silver.forecast_price", "silver.forecast_region"],
    "forecast_interconnector": ["silver.forecast_interconnector"],
}


def run_day(root: Path, client: NemWebClient | None, day: date, *, current: bool = False) -> dict:
    """Load one day. Safe to repeat: finished downloads are skipped, partitions replaced.

    With nothing new to read, nothing is rebuilt and the last run's record is returned. With no
    client, silver and gold are always rebuilt, from the files already in bronze.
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

    inputs = silver.inputs(bronze, generators, rooftop, day)
    if not inputs["dispatch_price"]:
        raise (NotPublishedError if client else FileNotFoundError)(f"no dispatch files for {day}")
    if client and (last := _repeated(root, run_folder(root, day), inputs)):
        return last
    silver_outputs = silver.build(root, inputs, day)
    with silver_day(root, day) as connection:
        checks = quality.run(connection, day, complete=bronze.has_archive(day))
    gold_outputs = {} if quality.failures(checks) else gold.build(root, day)
    return _record(
        root, run_folder(root, day), {"market_date": day.isoformat()}, started,
        checks, silver_outputs, inputs, gold_outputs,
    )  # fmt: skip


def run_forecast(root: Path, client: NemWebClient) -> dict:
    """Load AEMO's newest forecast, in place of the one before it."""
    started = datetime.now(UTC)
    file = BronzeStore(root).land_forecast(client)
    inputs = {name: [file] for name in silver.FORECAST_TABLES}
    if last := _repeated(root, run_folder(root), inputs):
        return last
    silver_outputs = silver.build_forecast(root, file)
    with silver_forecast(root) as connection:
        checks = quality.run_forecast(connection)
    gold_outputs = {} if quality.failures(checks) else gold.build_forecast(root)
    return _record(
        root, run_folder(root), {"forecast": file.path.name}, started,
        checks, silver_outputs, inputs, gold_outputs,
    )  # fmt: skip


def run_folder(root: Path, day: date | None = None) -> Path:
    """Where the records of a day's runs are kept, or of the forecast's."""
    return root / "runs" / (f"market_date={day}" if day else "forecast")


def newest_record(folder: Path) -> dict | None:
    records = sorted(folder.glob("*.json"))
    return json.loads(records[-1].read_text()) if records else None


def _repeated(root: Path, folder: Path, inputs: dict[str, list[BronzeFile]]) -> dict | None:
    """The newest record, if running again would only repeat what it published."""
    last = newest_record(folder)
    if not last or last["status"] != "published" or last.get("build") != BUILD:
        return None
    read = {source.get("sha256") for output in last["outputs"] for source in output["inputs"]}
    if read - {None} != {file.sha256 for files in inputs.values() for file in files}:
        return None
    if not all((root / output["file"]).exists() for output in last["outputs"]):
        return None
    log.info("%s: nothing new", folder.name)
    return last


def _record(
    root: Path,
    folder: Path,
    subject: dict[str, str],
    started: datetime,
    checks: list[quality.Check],
    silver_outputs: dict[str, Path],
    inputs: dict[str, list[BronzeFile]],
    gold_outputs: dict[str, Path],
) -> dict:
    """Write down what a run checked and built, then raise if it was not fit to publish."""
    failures = quality.failures(checks)
    outputs = [
        _output(root, f"silver.{name}", path, [_source(root, file) for file in inputs[name]])
        for name, path in silver_outputs.items()
    ] + [
        _output(root, f"gold.{name}", path, [{"dataset": source} for source in GOLD_INPUTS[name]])
        for name, path in gold_outputs.items()
    ]
    record = {
        "run_id": str(uuid.uuid4()),
        **subject,
        "status": "blocked" if failures else "published",
        "code_version": __version__,
        "build": BUILD,
        "started_at": started.isoformat(timespec="seconds"),
        "finished_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "checks": quality.as_dicts(checks),
        "outputs": outputs,
    }
    path = folder / f"{started:%Y%m%dT%H%M%S%f}.json"
    write_atomic(path, json.dumps(record, indent=2).encode())

    for check in checks:
        if not check.passed:
            log.warning("%s failed (%s): %s, expected %s",
                        check.name, check.severity, check.observed, check.expected)  # fmt: skip
    if failures:
        names = "; ".join(check.name for check in failures)
        what = " ".join(subject.values())
        raise quality.QualityError(f"{what}: gold not published. Failed: {names}. See {path}")
    return record


def _source(root: Path, file: BronzeFile) -> dict:
    return {"file": str(file.path.relative_to(root)), "sha256": file.sha256, "url": file.url}


def _output(root: Path, dataset: str, path: Path, inputs: list[dict]) -> dict:
    return {
        "dataset": dataset,
        "file": str(path.relative_to(root)),
        "rows": pq.read_metadata(path).num_rows,
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "inputs": inputs,
    }
