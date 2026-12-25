import gzip
import json
from datetime import datetime, timedelta

import httpx
import pytest
from fake_nemweb import DAY, dispatch_report, forecast_report, intervals
from fake_storage import FakeService

from nem_insights import job, pipeline
from nem_insights.config import NEM_TZ
from nem_insights.nemweb import NemWebClient, OutOfTimeError
from nem_insights.storage import STATE, ConflictError, Storage

# A Wednesday morning. Monday and the day before it are finished, and have an archive.
TODAY = DAY + timedelta(days=2)
NOW = datetime(TODAY.year, TODAY.month, TODAY.day, 0, 23, tzinfo=NEM_TZ)


@pytest.fixture
def azure() -> FakeService:
    return FakeService()


@pytest.fixture
def run(tmp_path, client, azure, monkeypatch):
    """Run the job as Azure does: each time in a new container, with nothing on its disk.

    It looks back three days here, not 28, because that is all the market has.
    """
    monkeypatch.setattr(job, "USUAL_DAYS", 3)
    site = tmp_path / "built"
    (site / "assets").mkdir(parents=True)
    for name in ("live.html", "index.html", "assets/live-abc.js", "assets/font.woff2"):
        (site / name).write_text(f"{name} " * 50)
    count = iter(range(1000))

    def start(now=NOW):
        folder = tmp_path / f"container-{next(count)}"
        folder.mkdir()
        return job.run(folder, Storage(azure), client, site, now)

    return start


@pytest.fixture
def market(nemweb):
    """Two finished days, yesterday, and the first 15 minutes of today."""
    for day in (DAY - timedelta(days=1), DAY):
        nemweb.publish_archive(day)
    nemweb.publish_current(intervals(TODAY - timedelta(days=1)) + intervals(TODAY)[:3])
    ahead = [datetime(TODAY.year, TODAY.month, TODAY.day, 0, 30) + timedelta(minutes=30 * n)
             for n in range(6)]  # fmt: skip
    nemweb.publish_forecast(datetime(TODAY.year, TODAY.month, TODAY.day, 0, 2),
                            forecast_report(ahead))  # fmt: skip
    return nemweb


def served(azure, name):
    return json.loads(gzip.decompress(azure.site.blobs[f"data/{name}.json"].content))


def zips(nemweb):
    return [path.rsplit("/", 1)[-1] for path in nemweb.requests if path.endswith(".zip")]


def test_the_first_load_takes_turns_and_publishes_once_it_has_everything(run, market, azure):
    turns = 0
    while not azure.site.blobs:
        market.allowance = 250
        assert run() == 0
        turns += 1
        assert STATE in azure.lake.blobs
    assert turns == 3
    assert served(azure, "live")["latest"] == f"{TODAY}T00:15:00"
    assert served(azure, "live")["forecast"]
    assert served(azure, "index")["days"] == [str(TODAY - timedelta(days=n)) for n in (2, 1, 0)]
    # No file was asked for twice, although every turn began on an empty disk.
    assert len(zips(market)) == len(set(zips(market)))


def test_a_later_run_asks_only_for_what_is_new(run, market, azure):
    run()
    market.requests.clear()
    azure.site.sent.clear()
    market.publish_current(intervals(TODAY)[3:4])
    assert run(NOW + timedelta(minutes=5)) == 0
    assert len(zips(market)) == 2
    assert served(azure, "live")["latest"] == f"{TODAY}T00:20:00"
    changed = [f"data/{kind}/{TODAY}.json" for kind in ("days", "network", "runs")]
    assert azure.site.sent == ["data/daily.json", *changed, "data/index.json", "data/live.json"]


def test_a_finished_day_moves_to_the_lake_when_its_archive_comes(run, market, azure):
    run()
    tomorrow = TODAY + timedelta(days=1)
    yesterday = TODAY - timedelta(days=1)
    market.publish_current(intervals(TODAY)[3:] + intervals(tomorrow)[:20])
    live = f"bronze/dispatch_is/current/{yesterday}"
    archive = "bronze/dispatch_is/archive/PUBLIC_DISPATCHIS_20261222.zip"

    market.requests.clear()
    assert run(NOW + timedelta(days=1)) == 0
    assert not any("ARCHIVE/Dispatch" in path for path in market.requests)
    assert any(name.startswith(live) for name in azure.lake.files(STATE))
    assert archive not in azure.lake.blobs

    market.publish_archive(yesterday)
    assert run(NOW + timedelta(days=1, minutes=40)) == 0
    kept = {archive, f"{archive}.meta.json"}
    for table in ("silver/unit_scada", "gold/region_interval"):
        kept.add(f"{table}/market_date={yesterday}/data.parquet")
    assert kept <= azure.lake.blobs.keys()
    assert any(name.startswith(f"runs/market_date={yesterday}/") for name in azure.lake.blobs)
    assert not any(name.startswith("gold/price_spike") for name in azure.lake.blobs)
    saved = azure.lake.files(STATE)
    assert not any(name.startswith(live) or "archive" in name for name in saved)
    assert f"gold/region_interval/market_date={yesterday}/data.parquet" in saved


def test_two_runs_at_once_cannot_replace_newer_data(run, market, azure, tmp_path):
    run()
    late = Storage(azure)
    late.restore(tmp_path / "late")
    run(NOW + timedelta(minutes=5))
    azure.site.sent.clear()
    with pytest.raises(ConflictError):
        late.save(tmp_path / "late", [])
    assert "gold/region_interval" in " ".join(azure.lake.files(STATE))

    # Two first runs: neither found anything saved.
    empty = FakeService()
    one, two = Storage(empty), Storage(empty)
    one.restore(tmp_path / "one")
    two.restore(tmp_path / "two")
    one.save(tmp_path, [])
    with pytest.raises(ConflictError):
        two.save(tmp_path, [])


def test_one_damaged_file_does_not_hold_back_the_rest(run, market, azure):
    path = next(path for path in market.files if "Predispatch" in path)
    market.files[path] = b"not a zip"
    assert run() == 1
    assert served(azure, "live")["latest"] == f"{TODAY}T00:15:00"
    assert served(azure, "live")["forecast"] is None


def test_when_nemweb_refuses_the_run_stops_asking_and_publishes_what_it_has(run, market, azure):
    market.failures = [403]
    assert run() == 1
    assert not azure.site.blobs  # The first load has nothing to show yet.
    assert run() == 0
    market.requests.clear()
    market.failures = [403]
    assert run(NOW + timedelta(minutes=5)) == 1
    assert len(market.requests) == 1
    assert served(azure, "live")["latest"] == f"{TODAY}T00:15:00"


def test_a_day_that_fails_its_checks_is_not_asked_for_again(run, market, azure):
    end = intervals()[10]
    market.publish_archive(reports={end: dispatch_report(end, {"NSW1": 99_999.0})})
    assert run() == 1
    market.requests.clear()
    market.publish_current(intervals(TODAY)[3:12])
    assert run(NOW + timedelta(minutes=40)) == 0
    assert not [name for name in zips(market) if "20261221" in name]


def test_old_prices_do_not_count_as_a_success(run, market, azure, caplog):
    caplog.set_level("INFO")
    assert run() == 0
    assert job.PUBLISHED in caplog.text
    caplog.clear()
    assert run(NOW + timedelta(hours=1)) == 1
    assert job.PUBLISHED not in caplog.text
    assert "newest prices are from 2026-12-23 00:15:00" in caplog.text


def test_yesterday_stays_up_until_today_has_a_file(run, market, azure):
    early = datetime(TODAY.year, TODAY.month, TODAY.day, 0, 3, tzinfo=NEM_TZ)
    stamps = [f"{end:_%Y%m%d%H%M_}" for end in intervals(TODAY)[:3]]
    new = [path for path in market.files if any(stamp in path for stamp in stamps)]
    held = {path: market.files.pop(path) for path in new if "/CURRENT/Dispatch" in path}
    assert run(early) == 0
    assert served(azure, "live")["latest"] == f"{TODAY}T00:00:00"
    # The generation reading often comes a few minutes after the price.
    price = next(path for path in held if "DISPATCHIS" in path and "0005_" in path)
    market.files[price] = held[price]
    assert run(early + timedelta(minutes=5)) == 0
    assert served(azure, "live")["latest"] == f"{TODAY}T00:05:00"
    assert served(azure, "live")["regions"]["NSW1"]["fuel"]["Black coal"][-1] is None


def test_new_code_makes_every_day_again_while_the_prices_stay_fresh(
    run, market, azure, monkeypatch
):
    run()
    for module in (job, pipeline):
        monkeypatch.setattr(module, "BUILD", "new")
    archives = {"PUBLIC_DISPATCHIS_20261220.zip", "PUBLIC_DISPATCHIS_20261221.zip"}
    market.requests.clear()
    market.publish_current(intervals(TODAY)[3:4])
    market.allowance = 15  # Enough for yesterday, today and the forecast.
    assert run(NOW + timedelta(minutes=5)) == 0
    assert served(azure, "live")["latest"] == f"{TODAY}T00:20:00"
    assert not archives <= set(zips(market))
    market.allowance = None
    assert run(NOW + timedelta(minutes=10)) == 0
    assert archives <= set(zips(market))


def test_the_site_is_sent_in_order_and_served_well(run, market, azure):
    azure.site.upload_blob("data/days/2026-10-01.json", b"old")
    azure.site.upload_blob("assets/live-old.js", b"still open somewhere")
    azure.site.sent.clear()
    run()
    sent = azure.site.sent
    assert sent[:2] == ["assets/font.woff2", "assets/live-abc.js"]
    assert sent[-4:] == ["data/index.json", "data/live.json", "index.html", "live.html"]
    assert "data/days/2026-10-01.json" not in azure.site.blobs
    assert "assets/live-old.js" in azure.site.blobs

    def headers(name):
        settings = azure.site.blobs[name].content_settings
        return settings.content_type, settings.content_encoding, settings.cache_control

    forever = "public, max-age=31536000, immutable"
    assert headers("live.html") == ("text/html; charset=utf-8", "gzip", "no-cache")
    assert headers("data/live.json") == ("application/json", "gzip", "no-cache")
    assert headers("assets/live-abc.js") == ("text/javascript; charset=utf-8", "gzip", forever)
    assert headers("assets/font.woff2") == ("font/woff2", None, forever)


def test_no_download_starts_when_the_time_is_up(nemweb):
    with (
        NemWebClient(httpx.MockTransport(nemweb.handler), seconds=-1) as client,
        pytest.raises(OutOfTimeError),
    ):
        client.get("https://example.test/x")
    assert not nemweb.requests


def test_a_listing_is_read_once_for_every_day_that_needs_it(nemweb):
    with NemWebClient(
        httpx.MockTransport(nemweb.handler), request_gap=0, listing_life=60
    ) as client:
        for _ in range(3):
            client.list_files("https://example.test/REPORTS/CURRENT/CDEII/")
    assert len(nemweb.requests) == 1
