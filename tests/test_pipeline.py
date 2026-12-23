import json
from datetime import datetime, timedelta

import httpx
import pyarrow.parquet as pq
import pytest
from fake_nemweb import DAY, dispatch_report, intervals

from nem_insights import mms, pipeline
from nem_insights.bronze import BronzeStore
from nem_insights.config import market_date
from nem_insights.gold import build
from nem_insights.nemweb import NemWebClient, NotPublishedError, ThrottledError
from nem_insights.quality import QualityError


def gold(root, name, day=DAY):
    path = root / "gold" / name / f"market_date={day}" / "data.parquet"
    return pq.ParquetFile(path).read().to_pylist()


def spikes(root):
    return pq.ParquetFile(root / "gold" / "price_spike_event" / "data.parquet").read().to_pylist()


def test_loads_a_day_end_to_end(tmp_path, nemweb, client):
    nemweb.publish_archive()
    record = pipeline.run_day(tmp_path, client, DAY)

    assert record["status"] == "published"
    assert all(check["passed"] for check in record["checks"])
    assert len(gold(tmp_path, "region_interval")) == 288 * 5
    day = {row["region_id"]: row for row in gold(tmp_path, "region_day")}
    assert day["NSW1"]["intervals"] == 288
    assert day["NSW1"]["energy_mwh"] == 24_000
    mix = {row["fuel_group"]: row for row in gold(tmp_path, "fuel_mix_interval")[:3]}
    assert mix["Black coal"]["generation_mw"] == 4000
    assert (mix["Battery"]["generation_mw"], mix["Battery"]["consumption_mw"]) == (0, -200)


def test_loading_twice_changes_nothing_and_downloads_nothing(tmp_path, nemweb, client):
    nemweb.publish_archive()
    first = pipeline.run_day(tmp_path, client, DAY)
    nemweb.requests.clear()
    second = pipeline.run_day(tmp_path, client, DAY)

    assert first["outputs"] == second["outputs"]
    assert nemweb.requests == ["/REPORTS/CURRENT/CDEII/"]


def test_damaged_bronze_file_is_fetched_again(tmp_path, nemweb, client):
    nemweb.publish_archive()
    first = pipeline.run_day(tmp_path, client, DAY)
    next((tmp_path / "bronze" / "dispatch_is" / "archive").glob("*.zip")).write_bytes(b"half")
    assert pipeline.run_day(tmp_path, client, DAY)["outputs"] == first["outputs"]


def test_transient_errors_are_retried(tmp_path, nemweb, client):
    nemweb.publish_archive()
    nemweb.failures = [503, 429]
    assert pipeline.run_day(tmp_path, client, DAY)["status"] == "published"


def test_retries_give_up_and_other_errors_are_not_retried(nemweb, client):
    nemweb.failures = [500, 500, 500]
    with pytest.raises(httpx.HTTPStatusError):
        client.get("https://example.test/x")
    assert len(nemweb.requests) == 3
    nemweb.failures = [403]
    with pytest.raises(ThrottledError):
        client.get("https://example.test/x")
    assert len(nemweb.requests) == 4


def test_unpublished_day_is_reported(tmp_path, client):
    with pytest.raises(NotPublishedError):
        pipeline.run_day(tmp_path, client, DAY)


def test_impossible_price_blocks_gold_but_leaves_a_record(tmp_path, nemweb, client):
    end = intervals()[10]
    nemweb.publish_archive(reports={end: dispatch_report(end, {"NSW1": 99_999.0})})
    with pytest.raises(QualityError, match="price within"):
        pipeline.run_day(tmp_path, client, DAY)
    assert not (tmp_path / "gold").exists()
    record = json.loads(next((tmp_path / "runs").rglob("*.json")).read_text())
    assert record["status"] == "blocked"


def test_spike_event_that_crosses_midnight_is_one_event(tmp_path, nemweb, client):
    following = DAY + timedelta(days=1)
    late, early = intervals()[-2:], intervals(following)[:1]
    nemweb.publish_archive(reports={e: dispatch_report(e, {"SA1": 900.0}) for e in late})
    nemweb.publish_archive(following, {e: dispatch_report(e, {"SA1": 1500.0}) for e in early})
    pipeline.run_day(tmp_path, client, DAY)
    pipeline.run_day(tmp_path, client, following)

    (event,) = spikes(tmp_path)
    assert event["region_id"] == "SA1"
    assert event["start_time"] == datetime(2026, 12, 21, 23, 50)
    assert event["duration_minutes"] == 15
    assert (event["peak_rrp"], event["avg_rrp"]) == (1500, 1100)


def test_separate_spikes_stay_separate(tmp_path, nemweb, client):
    ends = [intervals()[10], intervals()[12]]
    nemweb.publish_archive(reports={e: dispatch_report(e, {"SA1": 900.0}) for e in ends})
    pipeline.run_day(tmp_path, client, DAY)
    assert [event["duration_minutes"] for event in spikes(tmp_path)] == [5, 5]


def test_intervention_takes_price_from_run_0_and_megawatts_from_run_1(tmp_path, nemweb, client):
    end = intervals()[0]
    stamp = f"{end:%Y/%m/%d %H:%M:%S}"
    extra = [
        f'D,DISPATCH,REGIONSUM,9,"{stamp}",1,NSW1,1,1,1111,2000,1000,0',
        "I,DISPATCH,PRICE,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,RRP",
        f'D,DISPATCH,PRICE,5,"{stamp}",1,NSW1,1,1,77',
    ]
    nemweb.publish_archive(reports={end: dispatch_report(end, extra=extra)})
    pipeline.run_day(tmp_path, client, DAY)
    row = gold(tmp_path, "region_interval")[0]
    assert (row["rrp"], row["total_demand_mw"], row["is_intervention"]) == (50, 1111, True)


def test_live_day_loads_new_intervals_then_the_archive_replaces_it(tmp_path, nemweb, client):
    nemweb.publish_current(intervals()[:3])
    pipeline.run_day(tmp_path, client, DAY, current=True)
    assert len(gold(tmp_path, "region_interval")) == 15
    nemweb.publish_current(intervals()[:4])
    nemweb.requests.clear()
    pipeline.run_day(tmp_path, client, DAY, current=True)
    assert len(gold(tmp_path, "region_interval")) == 20
    assert sum(path.endswith(".zip") for path in nemweb.requests) == 2

    nemweb.publish_archive()
    pipeline.run_day(tmp_path, client, DAY)
    assert len(gold(tmp_path, "region_interval")) == 288 * 5


def test_throttled_live_load_keeps_what_it_has_and_resumes(tmp_path, nemweb, client):
    nemweb.publish_current(intervals()[:4])
    handler = nemweb.handler
    refused = f"{intervals()[2]:%Y%m%d%H%M}"

    def throttle(request):
        if "DISPATCHIS" in request.url.path and refused in request.url.path:
            return httpx.Response(403)
        return handler(request)

    transport = httpx.MockTransport(throttle)
    with NemWebClient(transport, max_wait=0, request_gap=0) as throttled:
        BronzeStore(tmp_path).land_current(throttled, DAY)
    assert len(list((tmp_path / "bronze").rglob("*.zip"))) == 2
    pipeline.run_day(tmp_path, client, DAY, current=True)
    assert len(gold(tmp_path, "region_interval")) == 20


def test_midnight_belongs_to_the_day_before():
    assert market_date(datetime(2026, 12, 22, 0, 0)) == DAY
    assert market_date(datetime(2026, 12, 21, 0, 5)) == DAY


def test_truncated_report_is_rejected():
    text = dispatch_report(intervals()[0])
    with pytest.raises(mms.MmsFormatError, match="truncated"):
        mms.parse("\n".join(text.splitlines()[:-2]))


def test_rebuild_is_identical_at_the_size_of_a_real_day(tmp_path, nemweb, client, monkeypatch):
    fuels = ("Wind", "Solar", "Hydro", "Black coal")
    # Totals that land on a rounding boundary show any change in the order of the sums.
    units = {f"U{n:03d}": ("NSW1", fuels[n % 4], 0.1 * n + 0.0005) for n in range(500)}
    monkeypatch.setattr("fake_nemweb.UNITS", units)
    nemweb.files = {k: v for k, v in nemweb.files.items() if "CDEII" not in k}
    nemweb.publish_generators()
    nemweb.publish_archive()
    pipeline.run_day(tmp_path, client, DAY)
    path = tmp_path / "gold" / "fuel_mix_interval" / f"market_date={DAY}" / "data.parquet"
    contents = set()
    for _ in range(6):
        build(tmp_path, DAY)
        contents.add(path.read_bytes())
    assert len(contents) == 1
