"""An in-memory stand-in for the parts of Azure Blob Storage that the job uses."""

from __future__ import annotations

import io
import itertools
import tarfile
from types import SimpleNamespace

from azure.core import MatchConditions
from azure.core.exceptions import ResourceExistsError, ResourceModifiedError, ResourceNotFoundError
from azure.storage.blob import ContentSettings


class FakeContainer:
    def __init__(self) -> None:
        self.blobs: dict[str, SimpleNamespace] = {}
        self.sent: list[str] = []
        self._etags = itertools.count(1)

    def upload_blob(
        self, name, data, length=None, overwrite=False, content_settings=None, etag=None,
        match_condition=None,
    ):  # fmt: skip
        found = self.blobs.get(name)
        if match_condition is MatchConditions.IfNotModified and (not found or found.etag != etag):
            raise ResourceModifiedError(name)
        if found and not overwrite:
            raise ResourceExistsError(name)
        self.sent.append(name)
        self.blobs[name] = SimpleNamespace(
            name=name, content=data if isinstance(data, bytes) else data.read(length),
            etag=str(next(self._etags)), content_settings=content_settings or ContentSettings(),
        )  # fmt: skip

    def download_blob(self, name):
        if name not in self.blobs:
            raise ResourceNotFoundError(name)
        blob = self.blobs[name]
        return SimpleNamespace(properties=blob, readinto=lambda file: file.write(blob.content))

    def list_blobs(self):
        return list(self.blobs.values())

    def delete_blob(self, name):
        del self.blobs[name]

    def files(self, name) -> list[str]:
        """What is inside a tar file."""
        with tarfile.open(fileobj=io.BytesIO(self.blobs[name].content)) as tar:
            return tar.getnames()


class FakeService:
    def __init__(self) -> None:
        self.lake, self.site = FakeContainer(), FakeContainer()

    def get_container_client(self, name) -> FakeContainer:
        return {"lake": self.lake, "$web": self.site}[name]
