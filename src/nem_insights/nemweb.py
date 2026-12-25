"""HTTP client for NEMWeb: directory listings and downloads, with retries."""

from __future__ import annotations

import logging
import math
import re
import time
from urllib.parse import urljoin

import httpx
from tenacity import (
    Retrying,
    before_sleep_log,
    retry_if_exception,
    stop_after_attempt,
    wait_random_exponential,
)

from . import config

log = logging.getLogger(__name__)
_HREF = re.compile(r'href="([^"]+)"', re.IGNORECASE)


class NotPublishedError(Exception):
    """NEMWeb answered 404: the file is not there yet, or has aged out."""


class ThrottledError(Exception):
    """NEMWeb answered 403, which it does when requests come too fast.

    Not retried: the client backs off by stopping, and the next run resumes.
    """


class OutOfTimeError(Exception):
    """The time allowed for downloads is used up. The next run carries on from here."""


def _is_transient(error: BaseException) -> bool:
    if isinstance(error, httpx.HTTPStatusError):
        return error.response.status_code == 429 or error.response.status_code >= 500
    # A proxy refusal is a policy decision, so repeating the request cannot help.
    return isinstance(error, httpx.TransportError) and not isinstance(error, httpx.ProxyError)


class NemWebClient:
    """Makes one request at a time, to stay a polite user of a free public service.

    After `seconds`, a new request raises OutOfTimeError. A directory listing is used again until it
    is `listing_life` seconds old, because yesterday and today are read from the same ones.
    """

    def __init__(
        self,
        transport: httpx.BaseTransport | None = None,
        attempts: int = 5,
        max_wait: float = 60,
        request_gap: float = config.REQUEST_GAP_SECONDS,
        seconds: float = math.inf,
        listing_life: float = 0,
    ) -> None:
        self._http = httpx.Client(
            transport=transport,
            timeout=httpx.Timeout(60, connect=15),
            follow_redirects=True,
            headers={"User-Agent": config.USER_AGENT},
        )
        self._attempts = attempts
        self._max_wait = max_wait
        self._request_gap = request_gap
        self._next_request = 0.0
        self._deadline = time.monotonic() + seconds
        self._listing_life = listing_life
        self._listings: dict[str, tuple[float, list[str]]] = {}

    def __enter__(self) -> NemWebClient:
        return self

    def __exit__(self, *_: object) -> None:
        self._http.close()

    def get(self, url: str) -> httpx.Response:
        retrying = Retrying(
            retry=retry_if_exception(_is_transient),
            stop=stop_after_attempt(self._attempts),
            wait=wait_random_exponential(multiplier=1, max=self._max_wait),
            before_sleep=before_sleep_log(log, logging.WARNING),
            reraise=True,
        )
        return retrying(self._get_once, url)

    def _get_once(self, url: str) -> httpx.Response:
        time.sleep(max(0.0, self._next_request - time.monotonic()))
        if time.monotonic() > self._deadline:
            raise OutOfTimeError(f"no time left to ask for {url}")
        self._next_request = time.monotonic() + self._request_gap
        response = self._http.get(url)
        if response.status_code == 404:
            raise NotPublishedError(url)
        if response.status_code == 403:
            raise ThrottledError(url)
        response.raise_for_status()
        return response

    def list_files(self, url: str) -> list[str]:
        """Absolute URLs of the files in a NEMWeb directory, sorted by name."""
        read_at, files = self._listings.get(url, (-math.inf, []))
        if time.monotonic() - read_at >= self._listing_life:
            links = (urljoin(url, href) for href in _HREF.findall(self.get(url).text))
            files = sorted(link for link in links if link.lower().endswith((".zip", ".csv")))
            self._listings[url] = (time.monotonic(), files)
        return files
