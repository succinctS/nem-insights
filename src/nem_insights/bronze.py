"""Bronze: files exactly as AEMO published them, each with a provenance sidecar.

The sidecar is written after the file, so it is the commit marker. A file without a
matching sidecar is an interrupted download and is fetched again.
"""

from __future__ import annotations

import hashlib
import io
import json
import logging
import re
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from .config import (
    FEEDS,
    FORECAST_PREFIX,
    FORECAST_URL,
    GENERATORS_URL,
    HALF_HOUR,
    HALF_HOURS_PER_DAY,
    ROOFTOP_ARCHIVE_URL,
    ROOFTOP_CURRENT_URL,
    ROOFTOP_PREFIX,
    Feed,
    market_date,
)
from .files import write_atomic
from .nemweb import NemWebClient, NotPublishedError, ThrottledError

log = logging.getLogger(__name__)
_INTERVAL = re.compile(r"_(\d{12})_")
_ROOFTOP_CURRENT = re.compile(rf"/{ROOFTOP_PREFIX}_(\d{{14}})_\d+\.zip$", re.IGNORECASE)
_ROOFTOP_ARCHIVE = re.compile(rf"/{ROOFTOP_PREFIX}_(\d{{8}})\.zip$", re.IGNORECASE)
# Named after the first half hour it covers, then when it was issued.
_FORECAST = re.compile(rf"/{FORECAST_PREFIX}_\d{{12}}_(\d{{14}})\.zip$", re.IGNORECASE)
_GENERATORS = re.compile(r"/CO2EII_AVAILABLE_GENERATORS_\d{4}_\d+_(\d{14})\.CSV$", re.IGNORECASE)


@dataclass(frozen=True)
class BronzeFile:
    path: Path
    sha256: str
    url: str


def _sidecar(path: Path) -> Path:
    return path.with_name(path.name + ".meta.json")


def _committed(path: Path) -> BronzeFile | None:
    if not (path.exists() and _sidecar(path).exists()):
        return None
    meta = json.loads(_sidecar(path).read_text())
    if hashlib.sha256(path.read_bytes()).hexdigest() != meta["sha256"]:
        log.warning("%s does not match its recorded hash; fetching it again", path)
        return None
    return BronzeFile(path, meta["sha256"], meta["url"])


class BronzeStore:
    def __init__(self, root: Path) -> None:
        self.root = root / "bronze"

    def _archive_path(self, feed: Feed, day: date) -> Path:
        return self.root / feed.name / "archive" / feed.archive_name(day)

    def _current_dir(self, feed: Feed, day: date) -> Path:
        return self.root / feed.name / "current" / day.isoformat()

    def fetch(self, client: NemWebClient, url: str, path: Path) -> BronzeFile:
        """Land one file. Does nothing, not even a request, if it is already landed."""
        if existing := _committed(path):
            return existing
        response = client.get(url)
        content = response.content
        if path.suffix.lower() == ".zip":
            with zipfile.ZipFile(io.BytesIO(content)) as archive:
                if bad := archive.testzip():
                    raise zipfile.BadZipFile(f"{url}: {bad} is corrupt")
        digest = hashlib.sha256(content).hexdigest()
        meta = {
            "url": url,
            "sha256": digest,
            "bytes": len(content),
            "last_modified": response.headers.get("last-modified"),
            "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
        }
        write_atomic(path, content)
        write_atomic(_sidecar(path), json.dumps(meta, indent=2).encode())
        log.info("landed %s (%d bytes)", path.name, len(content))
        return BronzeFile(path, digest, url)

    def land_archive(self, client: NemWebClient, day: date) -> None:
        for feed in FEEDS:
            self.fetch(client, feed.archive_url(day), self._archive_path(feed, day))

    def land_current(self, client: NemWebClient, day: date) -> None:
        """Land the five-minute files published so far for a day."""
        for feed in FEEDS:
            for url in client.list_files(feed.current_url):
                name = url.rsplit("/", 1)[-1]
                if not name.startswith(f"{feed.prefix}_") or _day_of(name) != day:
                    continue
                try:
                    self.fetch(client, url, self._current_dir(feed, day) / name)
                except NotPublishedError:
                    log.warning("%s aged out between listing and download", name)
                except ThrottledError:
                    log.warning("NEMWeb is refusing requests; the next run resumes at %s", name)
                    return

    def land_generators(self, client: NemWebClient) -> BronzeFile:
        """Land the newest weekly generator list. Its versioned name never changes content."""
        versions = [
            (match.group(1), url)
            for url in client.list_files(GENERATORS_URL)
            if (match := _GENERATORS.search(url))
        ]
        if not versions:
            raise NotPublishedError(f"no versioned generator list under {GENERATORS_URL}")
        url = max(versions)[1]
        return self.fetch(client, url, self.root / "generators" / url.rsplit("/", 1)[-1])

    def land_forecast(self, client: NemWebClient) -> BronzeFile:
        """Land AEMO's newest forecast."""
        issues = [
            (match.group(1), url)
            for url in client.list_files(FORECAST_URL)
            if (match := _FORECAST.search(url))
        ]
        if not issues:
            raise NotPublishedError(f"no forecast under {FORECAST_URL}")
        issued, url = max(issues)
        day = datetime.strptime(issued[:8], "%Y%m%d").date()
        folder = self.root / "predispatch_is" / day.isoformat()
        return self.fetch(client, url, folder / url.rsplit("/", 1)[-1])

    def land_rooftop(self, client: NemWebClient, day: date) -> list[BronzeFile]:
        """Land a day of rooftop solar estimates and return the files that hold it.

        Takes the weekly zips once they cover the day, and half-hourly files until then.
        """
        midnight = datetime(day.year, day.month, day.day)
        stamps = [midnight + HALF_HOUR * n for n in range(2, HALF_HOURS_PER_DAY + 2)]
        folder = self.root / "rooftop_pv"
        weekly = []
        for url in client.list_files(ROOFTOP_ARCHIVE_URL):
            if match := _ROOFTOP_ARCHIVE.search(url):
                start = datetime.strptime(match.group(1), "%Y%m%d")
                covered = [stamp for stamp in stamps if start <= stamp < start + timedelta(days=7)]
                weekly.append((url, covered))
        if sum(len(covered) for _, covered in weekly) == len(stamps):
            wanted = [url for url, covered in weekly if covered]
            folder /= "archive"
        else:
            names = {f"{stamp:%Y%m%d%H%M%S}" for stamp in stamps}
            wanted = [
                url
                for url in client.list_files(ROOFTOP_CURRENT_URL)
                if (match := _ROOFTOP_CURRENT.search(url)) and match.group(1) in names
            ]
            folder = folder / "current" / day.isoformat()
        landed = []
        for url in wanted:
            try:
                landed.append(self.fetch(client, url, folder / url.rsplit("/", 1)[-1]))
            except NotPublishedError:
                log.warning("%s aged out between listing and download", url)
            except ThrottledError:
                log.warning("NEMWeb is refusing requests; the next run resumes at %s", url)
                break
        return landed

    def landed_generators(self) -> BronzeFile:
        """The newest generator list already on disk."""
        found = [
            (match.group(1), path)
            for path in (self.root / "generators").glob("*")
            if (match := _GENERATORS.search(path.as_posix())) and _committed(path)
        ]
        if not found:
            raise FileNotFoundError("no generator list is landed; load a day first")
        return _committed(max(found)[1])

    def landed_rooftop(self, day: date) -> list[BronzeFile]:
        """Rooftop files already on disk for a day: half-hourly files if any, else weekly zips."""
        folder = self.root / "rooftop_pv"
        paths = sorted((folder / "current" / day.isoformat()).glob("*.zip"))
        if not paths:
            for path in sorted((folder / "archive").glob("*.zip")):
                start = datetime.strptime(
                    _ROOFTOP_ARCHIVE.search(path.as_posix()).group(1), "%Y%m%d"
                )
                # Files are stamped half an hour late, so a day can end in the next week's zip.
                if start.date() - timedelta(days=1) <= day < start.date() + timedelta(days=7):
                    paths.append(path)
        return [found for path in paths if (found := _committed(path))]

    def has_archive(self, day: date) -> bool:
        return all(_committed(self._archive_path(feed, day)) for feed in FEEDS)

    def files_for(self, feed: Feed, day: date) -> list[BronzeFile]:
        """The daily archive if it is landed, otherwise the five-minute files."""
        if archive := _committed(self._archive_path(feed, day)):
            return [archive]
        paths = sorted(self._current_dir(feed, day).glob("*.zip"))
        return [found for path in paths if (found := _committed(path))]


def _day_of(name: str) -> date | None:
    match = _INTERVAL.search(name)
    return market_date(datetime.strptime(match.group(1), "%Y%m%d%H%M")) if match else None


def read_reports(files: list[BronzeFile]) -> Iterator[tuple[str, str]]:
    """Yield (name, text) of every CSV, opening the zips nested in a daily archive."""
    for file in files:
        if file.path.suffix.lower() == ".zip":
            yield from _read_zip(file.path.read_bytes())
        else:
            yield file.path.name, file.path.read_text("utf-8-sig")


def _read_zip(content: bytes) -> Iterator[tuple[str, str]]:
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        for name in sorted(archive.namelist()):
            if name.lower().endswith(".zip"):
                yield from _read_zip(archive.read(name))
            elif name.lower().endswith(".csv"):
                yield name, archive.read(name).decode("utf-8-sig")
