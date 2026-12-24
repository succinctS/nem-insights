import json
from datetime import datetime, timedelta

import pytest
from fake_nemweb import DAY, dispatch_report, intervals, zipped

from nem_insights import pipeline
from nem_insights.config import DISPATCH_IS
from nem_insights.live import export_live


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
    assert "AEMO" in live["attribution"]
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
