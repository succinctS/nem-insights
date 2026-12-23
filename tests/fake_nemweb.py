"""An in-memory NEMWeb that serves synthetic reports in AEMO's file format."""

from __future__ import annotations

import io
import zipfile
from datetime import date, datetime, timedelta

import httpx

from nem_insights.config import DISPATCH_IS, DISPATCH_SCADA, REGIONS, ROOFTOP_PREFIX

DAY = date(2026, 12, 21)
UNITS = {"COAL1": ("NSW1", "Black coal", 4000.0), "WIND1": ("VIC1", "Wind", 1200.0),
         "BATT1": ("SA1", "Battery Storage", -200.0)}  # fmt: skip


def mms(*rows: str) -> str:
    body = ["C,TEST,REPORT", *rows]
    return "\n".join([*body, f'C,"END OF REPORT",{len(body) + 1}']) + "\n"


def intervals(day: date = DAY) -> list[datetime]:
    start = datetime(day.year, day.month, day.day)
    return [start + timedelta(minutes=5 * n) for n in range(1, 289)]


def dispatch_report(end: datetime, prices: dict[str, float] | None = None, extra=()) -> str:
    stamp = f"{end:%Y/%m/%d %H:%M:%S}"
    prices = prices or {}
    return mms(
        "I,DISPATCH,PRICE,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,RRP",
        *(f'D,DISPATCH,PRICE,5,"{stamp}",1,{r},1,0,{prices.get(r, 50.0)}' for r in REGIONS),
        "I,DISPATCH,REGIONSUM,9,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,"
        "TOTALDEMAND,AVAILABLEGENERATION,DISPATCHABLEGENERATION,NETINTERCHANGE",
        *(f'D,DISPATCH,REGIONSUM,9,"{stamp}",1,{r},1,0,1000,2000,1000,0' for r in REGIONS),
        *extra,
    )


def scada_report(end: datetime) -> str:
    stamp = f"{end:%Y/%m/%d %H:%M:%S}"
    return mms(
        "I,DISPATCH,UNIT_SCADA,1,SETTLEMENTDATE,DUID,SCADAVALUE,LASTCHANGED",
        *(f'D,DISPATCH,UNIT_SCADA,1,"{stamp}",{u},{mw},"{stamp}"'
          for u, (_, _, mw) in UNITS.items()),
    )  # fmt: skip


def rooftop_report(end: datetime) -> str:
    return mms(
        "I,ROOFTOP,ACTUAL,2,INTERVAL_DATETIME,REGIONID,POWER,QI,TYPE,LASTCHANGED",
        *(f'D,ROOFTOP,ACTUAL,2,"{end:%Y/%m/%d %H:%M:%S}",{r},{end.hour * 10},1,MEASUREMENT,""'
          for r in (*REGIONS, "QLDC")),
    )  # fmt: skip


def rooftop_files(first: datetime, count: int) -> dict[str, bytes]:
    """Half-hourly files. Each is stamped half an hour after the interval it holds."""
    files = {}
    for n in range(count):
        stamp = first + timedelta(minutes=30 * n)
        stem = f"{ROOFTOP_PREFIX}_{stamp:%Y%m%d%H%M%S}_{n:016d}"
        report = rooftop_report(stamp - timedelta(minutes=30))
        files[f"{stem}.zip"] = zipped({f"{stem}.csv": report})
    return files


def generator_report() -> str:
    return mms(
        "I,CO2EII,PUBLISHING,1,STATIONNAME,DUID,GENSETID,REGIONID,CO2E_EMISSIONS_FACTOR,"
        "CO2E_ENERGY_SOURCE,CO2E_DATA_SOURCE",
        *(f'D,CO2EII,PUBLISHING,1,"{u} station",{u},{u}-{n},{region},0,"{fuel}",TEST'
          for u, (region, fuel, _) in UNITS.items() for n in (1, 2)),
    )  # fmt: skip


def zipped(files: dict[str, str | bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return buffer.getvalue()


class FakeNemWeb:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}
        self.requests: list[str] = []
        self.failures: list[int] = []
        self.publish_generators()

    def publish_generators(self) -> None:
        name = "CO2EII_AVAILABLE_GENERATORS_2026_51_20261223091933.CSV"
        self.files[f"/REPORTS/CURRENT/CDEII/{name}"] = generator_report().encode()

    def publish_rooftop_current(self, first: datetime, count: int) -> None:
        for name, content in rooftop_files(first, count).items():
            self.files[f"/REPORTS/CURRENT/ROOFTOP_PV/ACTUAL/{name}"] = content

    def publish_rooftop_week(self, start: datetime) -> None:
        name = f"{ROOFTOP_PREFIX}_{start:%Y%m%d}.zip"
        content = zipped(rooftop_files(start, 7 * 48))
        self.files[f"/REPORTS/ARCHIVE/ROOFTOP_PV/ACTUAL/{name}"] = content

    def publish_archive(self, day: date = DAY, reports: dict[datetime, str] | None = None) -> None:
        ends = intervals(day)
        reports = reports or {}
        for feed, make in ((DISPATCH_IS, dispatch_report), (DISPATCH_SCADA, scada_report)):
            inner = {}
            for n, end in enumerate(ends):
                text = reports.get(end) if feed is DISPATCH_IS else None
                stem = f"{feed.prefix}_{end:%Y%m%d%H%M}_{n:016d}"
                inner[f"{stem}.zip"] = zipped({f"{stem}.CSV": text or make(end)})
            path = f"/REPORTS/ARCHIVE/{feed.directory}/{feed.archive_name(day)}"
            self.files[path] = zipped(inner)

    def publish_current(self, ends: list[datetime]) -> None:
        for feed, make in ((DISPATCH_IS, dispatch_report), (DISPATCH_SCADA, scada_report)):
            for n, end in enumerate(ends):
                stem = f"{feed.prefix}_{end:%Y%m%d%H%M}_{n:016d}"
                self.files[f"/REPORTS/CURRENT/{feed.directory}/{stem}.zip"] = zipped(
                    {f"{stem}.CSV": make(end)}
                )

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.requests.append(path)
        if self.failures:
            return httpx.Response(self.failures.pop(0))
        if path.endswith("/"):
            links = (f'<A HREF="{name}">x</A><br>' for name in self.files if name.startswith(path))
            return httpx.Response(200, text="".join(links))
        if path in self.files:
            return httpx.Response(200, content=self.files[path])
        return httpx.Response(404)
