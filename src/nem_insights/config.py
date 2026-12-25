"""Constants that describe the source, the market and the fuel groups."""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

# NEM time is AEST all year. It never observes daylight saving (ADR 0005).
NEM_TZ = timezone(timedelta(hours=10), "AEST")
INTERVAL = timedelta(minutes=5)
INTERVALS_PER_DAY = 288
REGIONS = ("NSW1", "QLD1", "SA1", "TAS1", "VIC1")

BASE_URL = os.environ.get("NEM_BASE_URL", "https://www.nemweb.com.au")
USER_AGENT = os.environ.get("NEM_USER_AGENT", "python-nemweb-client/0.1")
# NEMWeb refused requests with 403 after about 490 downloads at three a second.
REQUEST_GAP_SECONDS = float(os.environ.get("NEM_REQUEST_GAP_SECONDS", "1"))
# A run reads the same directory for more than one day. It can use one listing for all of them.
LISTING_LIFE_SECONDS = 300.0
DATA_DIR = Path(os.environ.get("NEM_DATA_DIR", "data"))

MARKET_FLOOR_PRICE = -1000.0
# Market price cap by financial year start, from the AEMC's annual schedule.
MARKET_PRICE_CAPS = {
    date(2024, 7, 1): 17_500.0,
    date(2025, 7, 1): 20_300.0,
    date(2026, 7, 1): 23_200.0,
}
# Cumulative price threshold, from the same schedule. When a region's prices over seven days add up
# to more than this, AEMO caps them.
CUMULATIVE_PRICE_THRESHOLDS = {date(2026, 7, 1): 2_225_900.0}
SPIKE_THRESHOLD = 300.0  # $/MWh, the strike of a standard cap contract (ADR 0008)


@dataclass(frozen=True)
class Feed:
    """One NEMWeb report that is published every five minutes and archived daily."""

    name: str
    directory: str
    prefix: str

    def archive_name(self, day: date) -> str:
        return f"{self.prefix}_{day:%Y%m%d}.zip"

    def archive_url(self, day: date) -> str:
        return f"{BASE_URL}/REPORTS/ARCHIVE/{self.directory}/{self.archive_name(day)}"

    @property
    def current_url(self) -> str:
        return f"{BASE_URL}/REPORTS/CURRENT/{self.directory}/"


DISPATCH_IS = Feed("dispatch_is", "DispatchIS_Reports", "PUBLIC_DISPATCHIS")
DISPATCH_SCADA = Feed("dispatch_scada", "Dispatch_SCADA", "PUBLIC_DISPATCHSCADA")
FEEDS = (DISPATCH_IS, DISPATCH_SCADA)
# Half-hourly estimates. A file is stamped half an hour after the interval it holds. Recent files
# are in CURRENT for two weeks, then in weekly zips named after their first day.
ROOFTOP_PREFIX = "PUBLIC_ROOFTOP_PV_ACTUAL_MEASUREMENT"
ROOFTOP_CURRENT_URL = f"{BASE_URL}/REPORTS/CURRENT/ROOFTOP_PV/ACTUAL/"
ROOFTOP_ARCHIVE_URL = f"{BASE_URL}/REPORTS/ARCHIVE/ROOFTOP_PV/ACTUAL/"
HALF_HOUR = timedelta(minutes=30)
HALF_HOURS_PER_DAY = 48
# AEMO's half-hourly forecast to the end of a trading day, 4:00. A new one comes every half hour.
FORECAST_URL = f"{BASE_URL}/REPORTS/CURRENT/PredispatchIS_Reports/"
FORECAST_PREFIX = "PUBLIC_PREDISPATCHIS"

# Frequency control services, by the column prefix AEMO uses in DISPATCH.PRICE.
FCAS_MARKETS = tuple(f"{way}{speed}" for way in ("RAISE", "LOWER")
                     for speed in ("1SEC", "6SEC", "60SEC", "5MIN", "REG"))  # fmt: skip

# Each interconnector's regions. A positive flow goes from the first to the second.
INTERCONNECTORS = {
    "N-Q-MNSP1": ("NSW1", "QLD1"),
    "NSW1-QLD1": ("NSW1", "QLD1"),
    "NSW1-SA1": ("NSW1", "SA1"),
    "T-V-MNSP1": ("TAS1", "VIC1"),
    "V-S-MNSP1": ("VIC1", "SA1"),
    "V-SA": ("VIC1", "SA1"),
    "VIC1-NSW1": ("VIC1", "NSW1"),
}

GENERATORS_URL = f"{BASE_URL}/REPORTS/CURRENT/CDEII/"

# AEMO's CO2E_ENERGY_SOURCE values, lower-cased, to the groups shown on the site.
FUEL_GROUPS = {
    "black coal": "Black coal",
    "brown coal": "Brown coal",
    "natural gas (pipeline)": "Gas",
    "coal seam methane": "Gas",
    "coal mine waste gas": "Gas",
    "ethane": "Gas",
    "diesel oil": "Liquid fuel",
    "kerosene - non aviation": "Liquid fuel",
    "hydro": "Hydro",
    "wind": "Wind",
    "solar": "Solar (grid-scale)",
    "battery storage": "Battery",
    "bagasse": "Bioenergy",
    "landfill biogas methane": "Bioenergy",
    "biomass and industrial materials": "Bioenergy",
    "other biofuels": "Bioenergy",
}


def market_date(interval_end: datetime) -> date:
    """Calendar day, in NEM time, that an interval-ending timestamp belongs to."""
    return (interval_end - INTERVAL).date()


def price_cap(day: date) -> float:
    """Market price cap in force on a day. Later years reuse the last known cap."""
    starts = [start for start in MARKET_PRICE_CAPS if start <= day]
    if not starts:
        raise ValueError(f"no market price cap configured for {day}")
    return MARKET_PRICE_CAPS[max(starts)]


def cumulative_price_threshold(day: date) -> float | None:
    """Threshold in force on a day, or None before the first one listed."""
    starts = [start for start in CUMULATIVE_PRICE_THRESHOLDS if start <= day]
    return CUMULATIVE_PRICE_THRESHOLDS[max(starts)] if starts else None


def nem_today() -> date:
    return datetime.now(NEM_TZ).date()
