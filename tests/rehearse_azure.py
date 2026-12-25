"""Run the container as Azure would, with nothing in Azure: `python tests/rehearse_azure.py IMAGE`.

Everything around the container is a stand-in. Microsoft's storage emulator is the storage account,
and accepts the job's managed identity. An invented NEMWeb has files in AEMO's format, up to now.
The container is the real one, with the processor and memory it has in Azure. Needs Docker.
"""

from __future__ import annotations

import base64
import json
import re
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import fake_nemweb
import httpx
from azure.core.credentials import AccessToken
from azure.core.exceptions import AzureError, ResourceNotFoundError
from azure.storage.blob import BlobServiceClient
from fake_nemweb import FakeNemWeb, forecast_report, intervals, zipped
from make_site_data import UNITS, market, reports

from nem_insights.config import DISPATCH_IS, DISPATCH_SCADA, NEM_TZ

EMULATOR = "mcr.microsoft.com/azure-storage/azurite"
STORAGE = "https://localhost:10000/devstoreaccount1"
LIMITS = ["--cpus", "0.25", "--memory", "512m"]  # The same as in infra/main.bicep.
CLIENT_ID = "00000000-0000-0000-0000-000000000001"


def token() -> str:
    """What a managed identity is given, but unsigned. The emulator checks all but the signature."""
    now = int(time.time())
    issuer = "https://sts.windows.net/00000000-0000-0000-0000-000000000000/"
    claims = {"aud": "https://storage.azure.com", "iss": issuer, "iat": now, "nbf": now - 60,
              "exp": now + 3600, "oid": CLIENT_ID}  # fmt: skip
    parts = ({"alg": "RS256", "typ": "JWT"}, claims, "unsigned")
    encoded = (base64.urlsafe_b64encode(json.dumps(part).encode()).decode() for part in parts)
    return ".".join(part.rstrip("=") for part in encoded)


def serve(answer) -> str:
    """Answer GET requests on a free port. `answer` takes the request, and gives status, headers
    and content."""

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self) -> None:
            status, headers, content = answer(self)
            self.send_response(status)
            for name, value in {**headers, "Content-Length": len(content)}.items():
                self.send_header(name, str(value))
            self.end_headers()
            self.wfile.write(content)

        def log_message(self, *_: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://localhost:{server.server_port}"


class Azure:
    """A storage account and a place to run the job, until the `with` block ends."""

    def __enter__(self) -> Azure:
        self._folder = tempfile.TemporaryDirectory()
        folder = Path(self._folder.name)
        folder.chmod(0o755)
        subprocess.run(
            ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
             "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
             "-keyout", folder / "key.pem", "-out", folder / "cert.pem"],
            check=True, capture_output=True,
        )  # fmt: skip
        (folder / "key.pem").chmod(0o644)
        self._certificate = ["-v", f"{folder}:/tls:ro"]
        self._emulator = self._docker(
            "run", "-d", "--rm", "--network", "host", *self._certificate, EMULATOR, "azurite-blob",
            "--oauth", "basic", "--cert", "/tls/cert.pem", "--key", "/tls/key.pem",
            "--skipApiVersionCheck", "--inMemoryPersistence", "--silent",
        )  # fmt: skip
        self.service = BlobServiceClient(
            STORAGE, credential=self, connection_verify=str(folder / "cert.pem"), retry_total=0
        )
        # The two containers that infra/main.bicep makes.
        for name in ("$web", "lake"):
            self._until_ready(lambda name=name: self.service.create_container(name))
        self._identity = serve(self._sign_in)
        self.site = serve(self._visit)
        return self

    def __exit__(self, *_: object) -> None:
        self._docker("stop", "--time", "1", self._emulator)
        self._folder.cleanup()

    def get_token(self, *_: str, **__: object) -> AccessToken:
        return AccessToken(token(), int(time.time()) + 3600)

    def run_job(self, image: str, *options: str) -> tuple[int, str]:
        """One run, as Container Apps starts it. Returns its exit code and what it logged."""
        settings = {
            "NEM_STORAGE_URL": STORAGE, "AZURE_CLIENT_ID": CLIENT_ID,
            "IDENTITY_ENDPOINT": f"{self._identity}/msi/token", "IDENTITY_HEADER": "secret",
            "REQUESTS_CA_BUNDLE": "/tls/cert.pem", "NO_PROXY": "localhost",
        }  # fmt: skip
        environment = [part for item in settings.items() for part in ("-e", "=".join(item))]
        done = subprocess.run(
            ["docker", "run", "--rm", "--network", "host", *LIMITS, *self._certificate,
             *environment, *options, image],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )  # fmt: skip
        return done.returncode, done.stdout

    def _sign_in(self, request: BaseHTTPRequestHandler) -> tuple[int, dict, bytes]:
        """The address that gives a managed identity its token inside Azure."""
        if request.headers["X-IDENTITY-HEADER"] != "secret" or CLIENT_ID not in request.path:
            return 401, {}, b""
        answer = {"access_token": token(), "expires_on": str(int(time.time()) + 3600),
                  "resource": "https://storage.azure.com", "token_type": "Bearer"}  # fmt: skip
        return 200, {"Content-Type": "application/json"}, json.dumps(answer).encode()

    def _visit(self, request: BaseHTTPRequestHandler) -> tuple[int, dict, bytes]:
        """The public address of a static website, which the emulator does not have."""
        name = request.path.split("?")[0].lstrip("/") or "live.html"
        try:
            blob = self.service.get_blob_client("$web", name).download_blob(decompress=False)
        except ResourceNotFoundError:
            return 404, {}, b""
        kind = blob.properties.content_settings
        headers = {"ETag": blob.properties.etag, "Content-Type": kind.content_type,
                   "Cache-Control": kind.cache_control}  # fmt: skip
        if request.headers["If-None-Match"] == blob.properties.etag:
            return 304, headers, b""
        if kind.content_encoding:
            headers["Content-Encoding"] = kind.content_encoding
        return 200, headers, blob.readall()

    @staticmethod
    def _docker(*arguments: str) -> str:
        return subprocess.run(
            ["docker", *arguments], check=True, capture_output=True, text=True
        ).stdout.strip()

    @staticmethod
    def _until_ready(attempt) -> None:
        for _ in range(60):
            try:
                return attempt()
            except AzureError as error:
                failure = error
                time.sleep(0.5)
        raise failure


def nemweb(now: datetime, days: int) -> FakeNemWeb:
    """An invented market that ends now: finished days in archives, then five-minute files.

    To be quick, the last two days have only their last hour.
    """
    fake_nemweb.UNITS = UNITS
    web = FakeNemWeb()
    midnight = datetime(now.year, now.month, now.day)
    for n in range(days):
        day = (midnight - timedelta(days=days - 1 - n)).date()
        made = {end: reports(end, n) for end in intervals(day) if end <= now}
        if n < days - 2:
            dispatch, scada = ({end: pair[k] for end, pair in made.items()} for k in (0, 1))
            web.publish_archive(day, dispatch, scada)
        else:
            publish(web, dict(list(made.items())[-12:]))
        web.publish_rooftop_current(datetime(day.year, day.month, day.day), 50)
    first = midnight + timedelta(minutes=30 * (1 + (now - midnight) // timedelta(minutes=30)))
    ahead = [first + timedelta(minutes=30 * n) for n in range(40)]
    report = forecast_report(ahead, market=lambda end: market(end, days)[:2])
    web.publish_forecast(first - timedelta(minutes=28), report)
    return web


def publish(web: FakeNemWeb, made: dict[datetime, tuple[str, str]]) -> None:
    for end, pair in made.items():
        for feed, text in zip((DISPATCH_IS, DISPATCH_SCADA), pair, strict=True):
            stem = f"{feed.prefix}_{end:%Y%m%d%H%M}_{0:016d}"
            path = f"/REPORTS/CURRENT/{feed.directory}/{stem}.zip"
            web.files[path] = zipped({f"{stem}.CSV": text})


def main(image: str) -> None:
    now = datetime.now(NEM_TZ).replace(tzinfo=None)
    web = nemweb(now, days=5)

    def answer(request: BaseHTTPRequestHandler) -> tuple[int, dict, bytes]:
        given = web.handler(httpx.Request("GET", f"http://nemweb.test{request.path}"))
        return given.status_code, {}, given.content

    options = ["-e", f"NEM_BASE_URL={serve(answer)}", "-e", "NEM_REQUEST_GAP_SECONDS=0"]
    with Azure() as azure:
        for run in ("the first run", "the run after it"):
            web.requests.clear()
            began = time.monotonic()
            code, log = azure.run_job(image, *options)
            print(*log.splitlines()[-12:], sep="\n")
            print(f"{run}: {time.monotonic() - began:.0f} s, {len(web.requests)} requests\n")
            assert code == 0 and "site published" in log, "the site was not published"
        # Nothing was new to the second run. Azure charges for each file fetched or sent.
        assert not [path for path in web.requests if "CURRENT/Dispatch" in path and ".zip" in path]
        sent = int(re.search(r"sent (\d+) of", log)[1])
        assert sent <= 2, f"{sent} files were sent again, though nothing was new"

        page = httpx.get(azure.site)
        assert page.status_code == 200 and "NEM live" in page.text
        assert page.headers["content-encoding"] == "gzip"
        live = httpx.get(f"{azure.site}/data/live.json")
        assert live.headers["cache-control"] == "no-cache"
        age = now - datetime.fromisoformat(live.json()["latest"])
        assert age < timedelta(minutes=6), f"the newest price is {age} old"
        again = httpx.get(live.url, headers={"If-None-Match": live.headers["etag"]})
        assert again.status_code == 304
        kept = [blob.name for blob in azure.service.get_container_client("lake").list_blobs()]
        assert sum("dispatch_is/archive" in name for name in kept) == 6, "3 days and their sidecars"
        print(f"published to {live.json()['latest']}, with {len(kept)} files in the lake")


if __name__ == "__main__":
    main(sys.argv[1])
