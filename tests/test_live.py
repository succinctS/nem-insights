import json
from datetime import datetime, timedelta

import pytest
from fake_nemweb import DAY, dispatch_report, forecast_report, intervals, zipped

from nem_insights import pipeline
from nem_insights.config import DISPATCH_IS
from nem_insights.live import export_live
from nem_insights.quality import QualityError


def read(path):
    return json.loads((path / "live.json").read_text())


def test_live_window_crosses_midnight_and_ends_at_the_newest_interval(tmp_path, nemweb, client):
    today = DAY + timedelta(days=1)
    nemweb.publish_archive(DAY)
    nemweb.publish_current(intervals(today)[:12])
    nemweb.publish_rooftop_current(datetime(2026, 12, 21, 0, 0), 60)
    pipeline.run_day(tmp_path, client, DAY)
    pipeline.run_day(tmp_path, client, today, current=True)

    assert export_live(tmp_path, tmp_path / "out") == datetime(2026, 12, 22, 1, 0)
    live = read(tmp_path / "out")
    assert live["latest"] == "2026-12-22T01:00:00"
    assert "AEMO" in live["attribution"] and "Pre-dispatch" in live["attribution"]
    assert live["regions"]["NSW1"]["price"] == [50.0] * 288
    assert live["regions"]["NSW1"]["demand"] == [1000] * 288
    assert live["regions"]["NSW1"]["fuel"]["Black coal"] == [4000] * 288
    # The interval ending 23:30 on the 21st. The fake reports ten times the hour, so 230 MW.
    assert live["regions"]["NSW1"]["fuel"]["Rooftop solar"][-19] == 230


def test_live_battery_charging_is_kept_apart_from_generation(tmp_path, nemweb, client):
    nemweb.publish_archive(DAY)
    pipeline.run_day(tmp_path, client, DAY)
    export_live(tmp_path, tmp_path / "out")
    region = read(tmp_path / "out")["regions"]["SA1"]
    assert region["fuel"]["Battery"][-1] == 0
    assert region["charging"][-1] == -200


def test_live_leaves_gaps_empty(tmp_path, nemweb, client):
    ends = intervals()[:4]
    nemweb.publish_current([ends[0], ends[1], ends[3]])
    pipeline.run_day(tmp_path, client, DAY, current=True)
    export_live(tmp_path, tmp_path / "out")
    region = read(tmp_path / "out")["regions"]["VIC1"]
    assert region["price"][-4:] == [50.0, 50.0, None, 50.0]
    assert region["price"][:-4] == [None] * 284
    assert "Rooftop solar" not in region["fuel"]


def test_live_waits_for_every_region(tmp_path, nemweb, client):
    ends = intervals()[:3]
    nemweb.publish_current(ends)
    name = next(n for n in nemweb.files if f"{DISPATCH_IS.prefix}_{ends[2]:%Y%m%d%H%M}" in n)
    text = dispatch_report(ends[2])
    keep = [line for line in text.splitlines() if ",TAS1," not in line]
    keep[-1] = f'C,"END OF REPORT",{len(keep)}'
    nemweb.files[name] = zipped({"report.CSV": "\n".join(keep) + "\n"})
    pipeline.run_day(tmp_path, client, DAY, current=True)
    assert export_live(tmp_path, tmp_path / "out") == ends[1]


def test_live_needs_gold(tmp_path):
    with pytest.raises(FileNotFoundError):
        export_live(tmp_path, tmp_path / "out")


def half_hours(first: datetime, count: int) -> list[datetime]:
    return [first + timedelta(minutes=30 * n) for n in range(count)]


def test_live_links_have_flows_and_say_when_they_were_at_a_limit(tmp_path, nemweb, client):
    held = {"VIC1-NSW1": (420, 420, -300), "V-SA": (-50, -50, -50), "V-S-MNSP1": (0, 0, 0)}
    reports = {end: dispatch_report(end, links=held) for end in intervals()[-6:]}
    nemweb.publish_archive(DAY, reports)
    pipeline.run_day(tmp_path, client, DAY)
    export_live(tmp_path, tmp_path / "out")
    links = read(tmp_path / "out")["links"]
    assert links["VIC1-NSW1"]["flow"][-7:] == [0] + [420] * 6
    assert links["VIC1-NSW1"]["import"][-1] == -300
    assert links["VIC1-NSW1"]["held"] == [[282, 6, "export"]]
    assert links["V-SA"]["held"] == [[282, 6, "fixed"]]
    assert links["V-S-MNSP1"]["held"] == [[282, 6, "closed"]]
    assert links["NSW1-QLD1"]["held"] == []


def test_live_adds_the_newest_forecast_after_the_newest_interval(tmp_path, nemweb, client):
    nemweb.publish_archive(DAY)
    pipeline.run_day(tmp_path, client, DAY)
    midnight = datetime(2026, 12, 22)
    old = forecast_report(half_hours(midnight, 9), {"NSW1": 40.0})
    nemweb.publish_forecast(datetime(2026, 12, 21, 23, 2, 5), old)
    # It starts before the newest interval, and runs more than a day past it.
    new = forecast_report(half_hours(midnight, 60), {"NSW1": 95.5}, links={"V-SA": (500, 500, 0)})
    name = nemweb.publish_forecast(datetime(2026, 12, 21, 23, 32, 6), new)
    record = pipeline.run_forecast(tmp_path, client)
    assert record["forecast"] == name
    assert record["status"] == "published"

    export_live(tmp_path, tmp_path / "out")
    forecast = read(tmp_path / "out")["forecast"]
    assert forecast["issued_at"] == "2026-12-21T23:32:06"
    assert forecast["first"] == "2026-12-22T00:30:00"
    assert forecast["regions"]["NSW1"] == {"price": [95.5] * 48, "demand": [1500] * 48}
    assert forecast["links"]["V-SA"]["flow"] == [500] * 48
    assert forecast["links"]["V-SA"]["held"] == [[0, 48, "export"]]


def test_forecast_made_during_an_intervention_still_has_prices(tmp_path, nemweb, client):
    report = forecast_report(half_hours(datetime(2026, 12, 22, 0, 30), 4), intervention=1)
    nemweb.publish_forecast(datetime(2026, 12, 22, 0, 2), report)
    assert pipeline.run_forecast(tmp_path, client)["status"] == "published"


def test_forecast_with_a_hole_is_not_published(tmp_path, nemweb, client):
    ends = half_hours(datetime(2026, 12, 22, 0, 30), 6)
    nemweb.publish_forecast(datetime(2026, 12, 22, 0, 2), forecast_report(ends[:2] + ends[3:]))
    with pytest.raises(QualityError, match="half hours"):
        pipeline.run_forecast(tmp_path, client)
    assert not (tmp_path / "gold" / "forecast_region").exists()
    record = json.loads(next((tmp_path / "runs" / "forecast").glob("*.json")).read_text())
    assert record["status"] == "blocked"


def test_live_has_no_forecast_once_the_newest_has_run_out(tmp_path, nemweb, client):
    nemweb.publish_archive(DAY)
    pipeline.run_day(tmp_path, client, DAY)
    past = forecast_report(half_hours(datetime(2026, 12, 21, 20), 4))
    nemweb.publish_forecast(datetime(2026, 12, 21, 19, 32), past)
    pipeline.run_forecast(tmp_path, client)
    export_live(tmp_path, tmp_path / "out")
    assert read(tmp_path / "out")["forecast"] is None


def test_live_usual_range_comes_from_the_days_before(tmp_path, nemweb, client):
    days = [DAY - timedelta(days=7 - n) for n in range(8)]
    for n, day in enumerate(days):
        # Each day before today is $10 dearer than the last. Today is far above them all.
        price = 5000.0 if day == DAY else 10.0 * n
        nemweb.publish_archive(
            day, {end: dispatch_report(end, {"TAS1": price}) for end in intervals(day)}
        )
    for n, day in enumerate(days):
        if n == 7:
            export_live(tmp_path, tmp_path / "early")
            assert read(tmp_path / "early")["usual"] is None  # six days are too few
        pipeline.run_day(tmp_path, client, day)
    export_live(tmp_path, tmp_path / "out")
    usual = read(tmp_path / "out")["usual"]
    assert usual["days"] == 7
    assert usual["regions"]["TAS1"]["price"] == [[0, 30, 60]] * 48
    assert usual["regions"]["TAS1"]["price_extremes"] == [0, 60]
    assert usual["regions"]["TAS1"]["demand"][0] == [1000, 1000, 1000]
    assert usual["demand"][47] == [5000, 5000, 5000]
    assert usual["renewable"][0] == [0.231, 0.231, 0.231]  # 1,200 MW of wind beside 4,000 of coal
