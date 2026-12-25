"""Write an invented market for the site: `python tests/make_site_data.py [days] [folder]`.

It goes through the real pipeline from reports in AEMO's format, so the browser tests, and anyone
without a download, get every view with something to show. None of the numbers are real.
"""

from __future__ import annotations

import math
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path

import fake_nemweb
import httpx
from fake_nemweb import (
    DAY,
    FakeNemWeb,
    dispatch_report,
    forecast_report,
    intervals,
    scada_report,
)

from nem_insights import pipeline
from nem_insights.config import REGIONS
from nem_insights.export import export
from nem_insights.live import export_live
from nem_insights.nemweb import NemWebClient

SIZE = {"NSW1": 7600, "QLD1": 6400, "SA1": 1500, "TAS1": 1100, "VIC1": 5200}
UNITS = {
    f"{fuel[:4].upper()}{region}": (region, fuel, 0.0)
    for region in REGIONS
    for fuel in ("Black coal", "Hydro", "Wind", "Solar", "Battery Storage")
}


def market(end: datetime, day: int) -> tuple[dict, dict, dict, dict, dict]:
    """One interval's prices, region values, flows, limits that bind, and output by unit.

    Days are windy or calm, with solar in the middle and a peak on either side.
    """
    hour = (end - timedelta(minutes=5)).hour + end.minute / 60
    sun = max(0.0, math.sin((hour - 6) / 12 * math.pi)) if 6 < hour < 18 else 0.0
    peak = math.exp(-(((hour - 18.5) / 1.8) ** 2)) + 0.5 * math.exp(-(((hour - 7.5) / 1.5) ** 2))
    breeze = 0.45 + 0.3 * math.sin(day * 1.7 + hour / 9)
    held = sun > 0.5 or peak > 0.8
    prices, regions, output = {}, {}, {}
    for n, (region, size) in enumerate(SIZE.items()):
        south = region in ("SA1", "TAS1", "VIC1")
        demand = size * (0.8 + 0.45 * peak - 0.25 * sun)
        price = 70 + 60 * peak - (110 if south else 50) * sun * (0.6 + breeze)
        if south and 18.2 < hour < 18.7 and day % 3 == n % 3:
            price = 900 + 400 * n
        spill = 0.3 if south and sun > 0.5 else 0.0
        wind, solar = size * breeze * 0.4, size * sun * 0.3
        battery = size * 0.08 * (peak - 1.1 * sun)
        prices[region] = round(price, 2)
        used = (1 - spill) * wind, (1 - spill) * solar
        regions[region] = {
            "TOTALDEMAND": round(demand, 1), "SS_WIND_UIGF": round(wind, 1),
            "SS_WIND_CLEAREDMW": round(used[0], 1), "SS_SOLAR_UIGF": round(solar, 1),
            "SS_SOLAR_CLEAREDMW": round(used[1], 1),
            "BDU_ENERGY_STORAGE": round(size * 0.1 * (1 + math.sin((hour - 11) / 12 * math.pi))),
        }  # fmt: skip
        rest = demand - sum(used) - battery
        for fuel, mw in (("Blac", 0.8 * rest), ("Hydr", 0.2 * rest), ("Wind", used[0]),
                         ("Sola", used[1]), ("Batt", battery)):  # fmt: skip
            output[f"{fuel.upper()}{region}"] = round(mw, 1)
    flow = 420.0 if held else 150.0
    regions["VIC1"]["NETINTERCHANGE"], regions["NSW1"]["NETINTERCHANGE"] = flow, -flow
    links = {"VIC1-NSW1": (flow, 420.0, -300.0), "V-S-MNSP1": (0, 0, 0)}
    bound = {"V>>N_LINE_A": -30.0} if held else {}
    return prices, regions, links, bound, output


def reports(end: datetime, day: int) -> tuple[str, str]:
    prices, regions, links, bound, output = market(end, day)
    return dispatch_report(end, prices, (), regions, links, bound), scada_report(end, output)


def main(days: int = 8, out: Path = Path("site/public/data")) -> None:
    fake_nemweb.UNITS = UNITS
    web = FakeNemWeb()
    with (
        tempfile.TemporaryDirectory() as folder,
        NemWebClient(httpx.MockTransport(web.handler), max_wait=0, request_gap=0) as client,
    ):
        root = Path(folder)
        for n in range(days):
            day = DAY - timedelta(days=days - 1 - n)
            made = {end: reports(end, n) for end in intervals(day)}
            web.publish_archive(
                day,
                {end: dispatch for end, (dispatch, _) in made.items()},
                {end: scada for end, (_, scada) in made.items()},
            )
            web.publish_rooftop_current(datetime(day.year, day.month, day.day), 50)
            pipeline.run_day(root, client, day)
        # The live page's day ends at midnight, and the forecast covers the 20 hours after it.
        midnight = datetime(DAY.year, DAY.month, DAY.day) + timedelta(days=1)
        ahead = [midnight + timedelta(minutes=30 * n) for n in range(1, 41)]
        report = forecast_report(ahead, market=lambda end: market(end, days)[:2])
        web.publish_forecast(midnight + timedelta(minutes=2), report)
        pipeline.run_forecast(root, client)
        export_live(root, out)
        export(root, out, days)


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 8, *map(Path, sys.argv[2:3]))
