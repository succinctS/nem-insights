"""What Azure runs every five minutes: load what is new, then publish the site (ADR 0016)."""

from __future__ import annotations

import logging
import shutil
from collections.abc import Iterator
from datetime import date, datetime, timedelta
from functools import partial
from pathlib import Path

from .bronze import sidecar
from .export import export
from .live import USUAL_DAYS, export_live
from .nemweb import NemWebClient, NotPublishedError, OutOfTimeError, ThrottledError
from .pipeline import BUILD, newest_record, run_day, run_folder, run_forecast
from .storage import Storage

log = logging.getLogger(__name__)
# No download starts after this. A run starts every 300 seconds, and `replicaTimeout` in
# infra/main.bicep ends one before the next, so this leaves time to build, save and publish.
LOADING_SECONDS = 180
# The alert in infra/main.bicep looks for these words, so they are logged only with fresh prices.
PUBLISHED = "site published"
STALE = timedelta(minutes=30)


def run(root: Path, storage: Storage, client: NemWebClient, site: Path, now: datetime) -> int:
    """Carry on from the last run. `now` is in NEM time, and `site` is the built site.

    Returns 0 unless something went wrong, even if it was AEMO that stopped publishing.

    The first load has four weeks to fetch. It takes many turns, and publishes once it has a table
    for every day. After a change to how the tables are made, all of them are made again over many
    turns. Meanwhile the site shows the older ones, so its prices stay fresh.
    """
    days = [now.date() - timedelta(days=n) for n in range(USUAL_DAYS + 1)]
    storage.restore(root)
    failed, more = _load(root, storage, client, days, hourly=now.minute < 5)
    storage.save(root, _needed(root, days))
    if more and not all(newest_record(run_folder(root, day)) for day in days):
        log.info("the site is published when every day is loaded")
        return int(failed)
    out = root / "site"
    shutil.copytree(site, out, dirs_exist_ok=True)
    latest = export_live(root, out / "data")
    export(root, out / "data", USUAL_DAYS)
    storage.publish(out)
    if now.replace(tzinfo=None) - latest > STALE:
        log.error("the site was sent, but its newest prices are from %s NEM time", latest)
        return 1
    log.info("%s, with prices to %s NEM time", PUBLISHED, latest)
    return int(failed)


def _load(
    root: Path, storage: Storage, client: NemWebClient, days: list[date], hourly: bool
) -> tuple[bool, bool]:
    """Load what is new, newest first. Returns whether anything went wrong, and whether there is
    more to load."""
    today, yesterday, *finished = days
    loads = [
        ("yesterday", partial(run_day, root, client, yesterday, current=True)),
        ("today", partial(run_day, root, client, today, current=True)),
        ("forecast", partial(run_forecast, root, client)),
        *(
            (str(day), partial(_finish, root, storage, client, day))
            for day in finished
            if _due(root, day, hourly)
        ),
    ]
    failed = False
    for name, load in loads:
        try:
            load()
        except OutOfTimeError:
            log.info("%s: out of time, so the next run carries on from here", name)
            return failed, True
        except NotPublishedError as error:
            log.warning("%s: not on NEMWeb yet: %s", name, error)
        except ThrottledError as error:
            log.error("%s: NEMWeb refused the request, so no more are made: %s", name, error)
            return True, True
        except Exception:  # One late or damaged file must not hold back the rest.
            log.exception("%s: not loaded", name)
            failed = True
    return failed, False


def _due(root: Path, day: date, hourly: bool) -> bool:
    """Whether to load a finished day from its archive now.

    The archive comes 25 hours after the day ends. Until then the five-minute files will do, so it
    is asked for once an hour. A day that failed its checks is not tried again by the same code.
    """
    record = newest_record(run_folder(root, day))
    if not record or record.get("build") != BUILD:
        return True
    return hourly and not _from_archive(record)


def _from_archive(record: dict) -> bool:
    return "archive" in Path(record["outputs"][0]["inputs"][0]["file"]).parts


def _finish(root: Path, storage: Storage, client: NemWebClient, day: date) -> None:
    """Load a day from its archive, then keep what it was built from and what was built."""
    record = run_day(root, client, day)
    storage.keep(root, sorted(set(_named(root, day, record))))


def _named(root: Path, day: date, record: dict) -> Iterator[Path]:
    """A run's record and the files it names, apart from the tables that cover every day."""
    yield max(run_folder(root, day).glob("*.json"))
    for output in record["outputs"]:
        if f"market_date={day}" in output["file"]:
            yield root / output["file"]
        for source in output["inputs"]:
            if "file" in source:
                yield root / source["file"]
                yield sidecar(root / source["file"])


def _needed(root: Path, days: list[date]) -> Iterator[Path]:
    """What the next run needs: the tables, the newest records, and files that may be read again."""
    yield from root.glob("gold/*/data.parquet")
    yield from root.glob("silver/*/data.parquet")
    for folder in [run_folder(root), *(run_folder(root, day) for day in days)]:
        yield from sorted(folder.glob("*.json"))[-1:]
    for day in days:
        yield from root.glob(f"gold/*/market_date={day}/data.parquet")
        yield from root.glob(f"silver/*/market_date={day}/data.parquet")
        record = newest_record(run_folder(root, day))
        if not record or not _from_archive(record):
            yield from root.glob(f"bronze/*/current/{day}/*")
    for pattern in ("bronze/generators/*.CSV", "bronze/predispatch_is/*/*.zip"):
        # Each name ends with the time it was issued.
        for path in sorted(root.glob(pattern), key=lambda path: path.stem.rsplit("_", 1)[-1])[-1:]:
            yield path
            yield sidecar(path)
