"""An in-memory NEMWeb that serves synthetic reports in AEMO's file format."""

from __future__ import annotations

import io
import zipfile
from collections.abc import Callable
from datetime import date, datetime, timedelta

import httpx

from nem_insights.config import (
    DISPATCH_IS,
    DISPATCH_SCADA,
    FCAS_MARKETS,
    FORECAST_PREFIX,
    INTERCONNECTORS,
    REGIONS,
    ROOFTOP_PREFIX,
)
from nem_insights.nemweb import OutOfTimeError

DAY = date(2026, 12, 21)
UNITS = {"COAL1": ("NSW1", "Black coal", 4000.0), "WIND1": ("VIC1", "Wind", 1200.0),
         "BATT1": ("SA1", "Battery Storage", -200.0)}  # fmt: skip


def mms(*rows: str) -> str:
    body = ["C,TEST,REPORT", *rows]
    return "\n".join([*body, f'C,"END OF REPORT",{len(body) + 1}']) + "\n"


def intervals(day: date = DAY) -> list[datetime]:
    start = datetime(day.year, day.month, day.day)
    return [start + timedelta(minutes=5 * n) for n in range(1, 289)]


def table(name: str, version: int, rows: list[dict]) -> list[str]:
    """One AEMO table: a header line that names the columns, then a line for each row."""
    if not rows:
        return []
    report = f"{name},{version}"
    return [f"I,{report},{','.join(rows[0])}"] + [
        f"D,{report},{','.join(str(value) for value in row.values())}" for row in rows
    ]


def price_row(end: datetime, region: str, price: float = 50.0, intervention: int = 0) -> dict:
    row = {"SETTLEMENTDATE": f'"{end:%Y/%m/%d %H:%M:%S}"', "RUNNO": 1, "REGIONID": region,
           "INTERVENTION": intervention, "RRP": price}  # fmt: skip
    return row | {f"{market}RRP": 1.5 for market in FCAS_MARKETS}


def region_row(end: datetime, region: str, intervention: int = 0, **values: float) -> dict:
    row = {"SETTLEMENTDATE": f'"{end:%Y/%m/%d %H:%M:%S}"', "RUNNO": 1, "REGIONID": region,
           "INTERVENTION": intervention, "TOTALDEMAND": 1000, "AVAILABLEGENERATION": 2000,
           "DISPATCHABLEGENERATION": 1000, "NETINTERCHANGE": 0, "SS_WIND_UIGF": 300,
           "SS_WIND_CLEAREDMW": 240, "SS_SOLAR_UIGF": 100, "SS_SOLAR_CLEAREDMW": 100,
           "BDU_ENERGY_STORAGE": 80}  # fmt: skip
    return row | values


def link_row(end: datetime, link: str, flow=0.0, export=500.0, imported=-500.0) -> dict:
    return {"SETTLEMENTDATE": f'"{end:%Y/%m/%d %H:%M:%S}"', "RUNNO": 1, "INTERCONNECTORID": link,
            "INTERVENTION": 0, "METEREDMWFLOW": flow, "MWFLOW": flow, "MWLOSSES": 0,
            "EXPORTLIMIT": export, "IMPORTLIMIT": imported, "EXPORTGENCONID": f"{link}_OUT",
            "IMPORTGENCONID": f"{link}_IN"}  # fmt: skip


def constraint_row(end: datetime, name: str, value: float) -> dict:
    return {"SETTLEMENTDATE": f'"{end:%Y/%m/%d %H:%M:%S}"', "RUNNO": 1, "CONSTRAINTID": name,
            "INTERVENTION": 0, "RHS": 100, "MARGINALVALUE": value}  # fmt: skip


def dispatch_report(
    end: datetime,
    prices: dict[str, float] | None = None,
    extra=(),
    regions: dict[str, dict] | None = None,
    links: dict[str, tuple] | None = None,
    constraints: dict[str, float] | None = None,
) -> str:
    prices, regions, links = prices or {}, regions or {}, links or {}
    constraints = {"SLACK": 0} | (constraints or {})
    return mms(
        *table("DISPATCH,PRICE", 5, [price_row(end, r, prices.get(r, 50.0)) for r in REGIONS]),
        *table("DISPATCH,REGIONSUM", 9,
               [region_row(end, r, **regions.get(r, {})) for r in REGIONS]),
        *table("DISPATCH,INTERCONNECTORRES", 3,
               [link_row(end, name, *links.get(name, ())) for name in INTERCONNECTORS]),
        *table("DISPATCH,CONSTRAINT", 5,
               [constraint_row(end, name, value) for name, value in constraints.items()]),
        *extra,
    )  # fmt: skip


def forecast_report(
    ends: list[datetime],
    prices: dict[str, float] | None = None,
    intervention: int = 0,
    links: dict[str, tuple] | None = None,
    market: Callable[[datetime], tuple[dict[str, float], dict[str, dict]]] | None = None,
) -> str:
    """AEMO's half-hourly forecast. It names its columns as dispatch does, apart from the time.

    `market` gives prices and region values that change from one half hour to the next.
    """

    def renamed(rows: list[dict]) -> list[dict]:
        return [
            {("DATETIME" if key == "SETTLEMENTDATE" else key): value for key, value in row.items()}
            | {"INTERVENTION": intervention}
            for row in rows
        ]

    links = links or {}
    expected = {end: market(end) if market else (prices or {}, {}) for end in ends}
    return mms(
        *table("PREDISPATCH,REGION_PRICES", 2,
               renamed([price_row(end, r, price.get(r, 80.0))
                        for end, (price, _) in expected.items() for r in REGIONS])),
        *table("PREDISPATCH,REGION_SOLUTION", 9,
               renamed([region_row(end, r, **({"TOTALDEMAND": 1500} | regions.get(r, {})))
                        for end, (_, regions) in expected.items() for r in REGIONS])),
        *table("PREDISPATCH,INTERCONNECTOR_SOLN", 3,
               renamed([link_row(end, name, *links.get(name, ()))
                        for end in ends for name in INTERCONNECTORS])),
    )  # fmt: skip


def scada_report(end: datetime, output: dict[str, float] | None = None) -> str:
    stamp = f"{end:%Y/%m/%d %H:%M:%S}"
    output = output or {unit: mw for unit, (_, _, mw) in UNITS.items()}
    return mms(
        "I,DISPATCH,UNIT_SCADA,1,SETTLEMENTDATE,DUID,SCADAVALUE,LASTCHANGED",
        *(f'D,DISPATCH,UNIT_SCADA,1,"{stamp}",{u},{mw},"{stamp}"' for u, mw in output.items()),
    )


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
        self.allowance: int | None = None  # Requests left until a run is out of time.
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

    def publish_archive(
        self,
        day: date = DAY,
        reports: dict[datetime, str] | None = None,
        scada: dict[datetime, str] | None = None,
    ) -> None:
        """A finished day. `reports` and `scada` replace the standard report for an interval."""
        ends = intervals(day)
        special = {DISPATCH_IS: reports or {}, DISPATCH_SCADA: scada or {}}
        for feed, make in ((DISPATCH_IS, dispatch_report), (DISPATCH_SCADA, scada_report)):
            inner = {}
            for n, end in enumerate(ends):
                text = special[feed].get(end)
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

    def publish_forecast(self, issued: datetime, report: str) -> str:
        """A forecast is named after the first half hour it covers, then when it was issued."""
        stem = (
            f"{FORECAST_PREFIX}_{issued + timedelta(minutes=28):%Y%m%d%H%M}_{issued:%Y%m%d%H%M%S}"
        )
        content = zipped({f"{stem}.CSV": report})
        self.files[f"/REPORTS/CURRENT/PredispatchIS_Reports/{stem}.zip"] = content
        return f"{stem}.zip"

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if self.allowance is not None:
            self.allowance -= 1
            if self.allowance < 0:
                raise OutOfTimeError(path)
        self.requests.append(path)
        if self.failures:
            return httpx.Response(self.failures.pop(0))
        if path.endswith("/"):
            links = (f'<A HREF="{name}">x</A><br>' for name in self.files if name.startswith(path))
            return httpx.Response(200, text="".join(links))
        if path in self.files:
            return httpx.Response(200, content=self.files[path])
        return httpx.Response(404)
