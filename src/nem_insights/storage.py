"""The Azure storage account that keeps the data between runs and serves the site (ADR 0016)."""

from __future__ import annotations

import gzip
import hashlib
import logging
import tarfile
import tempfile
from collections.abc import Iterable
from pathlib import Path

from azure.core import MatchConditions
from azure.core.exceptions import ResourceExistsError, ResourceModifiedError, ResourceNotFoundError
from azure.identity import DefaultAzureCredential
from azure.storage.blob import BlobServiceClient, ContentSettings

log = logging.getLogger(__name__)
STATE = "state.tar"
# Azure charges for each request, so a file is sent or fetched in one unless it is bigger than this.
ONE_REQUEST = 256 * 1024 * 1024
# How each kind of file on the site is served, and whether it is stored compressed. A static website
# sends files as they are stored.
KINDS = {
    ".html": ("text/html; charset=utf-8", True),
    ".js": ("text/javascript; charset=utf-8", True),
    ".css": ("text/css; charset=utf-8", True),
    ".json": ("application/json", True),
    ".svg": ("image/svg+xml", True),
    ".woff2": ("font/woff2", False),
}


class ConflictError(Exception):
    """Another run saved after this one began, so what this one holds may be older."""


class Storage:
    def __init__(self, service: BlobServiceClient) -> None:
        self._lake = service.get_container_client("lake")
        self._site = service.get_container_client("$web")
        self._etag: str | None = None

    @classmethod
    def at(cls, url: str) -> Storage:
        """In Azure this signs in as the job's managed identity, and on a laptop as its user."""
        return cls(
            BlobServiceClient(
                url,
                credential=DefaultAzureCredential(),
                max_single_put_size=ONE_REQUEST,
                max_single_get_size=ONE_REQUEST,
            )
        )

    def restore(self, root: Path) -> None:
        """Put back what the last run saved. The first run finds nothing."""
        try:
            blob = self._lake.download_blob(STATE)
        except ResourceNotFoundError:
            log.info("nothing is saved yet, so this starts from the beginning")
            return
        with tempfile.TemporaryFile() as file:
            blob.readinto(file)
            file.seek(0)
            with tarfile.open(fileobj=file) as tar:
                tar.extractall(root, filter="data")
        self._etag = blob.properties.etag

    def save(self, root: Path, files: Iterable[Path]) -> None:
        """Save these files for the next run, in place of what was saved before."""
        with tempfile.TemporaryFile() as file:
            with tarfile.open(fileobj=file, mode="w") as tar:
                for path in files:
                    tar.add(path, path.relative_to(root))
            size = file.tell()
            file.seek(0)
            unchanged = {"etag": self._etag, "match_condition": MatchConditions.IfNotModified}
            try:
                self._lake.upload_blob(
                    STATE, file, length=size,
                    overwrite=bool(self._etag), **(unchanged if self._etag else {}),
                )  # fmt: skip
            except (ResourceExistsError, ResourceModifiedError) as error:
                raise ConflictError("another run saved first, so this one stops") from error
        log.info("saved %.0f MB for the next run", size / 1e6)

    def keep(self, root: Path, files: Iterable[Path]) -> None:
        """Copy a finished day's files to the lake, for good."""
        for path in files:
            name = path.relative_to(root).as_posix()
            self._lake.upload_blob(name, path.read_bytes(), overwrite=True)

    def publish(self, folder: Path) -> None:
        """Make the site match a folder, sending only what changed."""
        there = {blob.name: _served(blob.content_settings) for blob in self._site.list_blobs()}
        files = (path for path in folder.rglob("*") if path.is_file())
        names = sorted((path.relative_to(folder).as_posix() for path in files), key=_turn)
        sent = 0
        for name in names:
            kind, compressed = KINDS[Path(name).suffix]
            content = (folder / name).read_bytes()
            if compressed:
                content = gzip.compress(content, mtime=0)
            settings = ContentSettings(
                content_type=kind,
                content_encoding="gzip" if compressed else None,
                # Vite names an asset after its content, so it never changes. The rest is asked for
                # again on each visit, and Azure answers "not modified" if it is the same.
                cache_control="public, max-age=31536000, immutable"
                if name.startswith("assets/")
                else "no-cache",
                content_md5=bytearray(hashlib.md5(content, usedforsecurity=False).digest()),
            )
            if there.get(name) != _served(settings):
                self._site.upload_blob(name, content, overwrite=True, content_settings=settings)
                sent += 1
        # Days that are no longer shown. Old assets stay, for pages that are still open.
        for name in sorted(there.keys() - set(names)):
            if name.startswith("data/"):
                self._site.delete_blob(name)
        log.info("sent %d of %d site files", sent, len(names))


def _served(settings: ContentSettings) -> tuple:
    """What a visitor gets. A file is sent again only if this differs from what is on the site."""
    return (
        settings.content_type,
        settings.content_encoding or None,
        settings.cache_control,
        settings.content_md5,
    )


def _turn(name: str) -> tuple[bool, bool, str]:
    """The order to send files in, so nothing on the site names a file that is not there yet."""
    return name.endswith(".html"), name in ("data/index.json", "data/live.json"), name
