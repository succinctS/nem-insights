"""Command line: `nem run` loads data, `nem show` prints a day, `nem export` feeds the site.

`nem job` is what Azure runs. It does all of it, and keeps the data in a storage account.
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
from datetime import date, datetime, timedelta
from functools import partial
from pathlib import Path

from . import pipeline
from .config import DATA_DIR, LISTING_LIFE_SECONDS, NEM_TZ, nem_today
from .export import export
from .live import export_live
from .nemweb import NemWebClient, NotPublishedError, ThrottledError
from .quality import QualityError
from .sql import connect


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="nem", description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=DATA_DIR)
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="load one day, a range of days, or the live day")
    run.add_argument(
        "--date",
        type=date.fromisoformat,
        help="default: two days ago, or with --current, yesterday and today",
    )
    run.add_argument("--to", type=date.fromisoformat, help="last day of a backfill")
    run.add_argument("--current", action="store_true", help="use the live 5-minute files")
    rebuild = commands.add_parser("rebuild", help="rebuild days from bronze, without a download")
    rebuild.add_argument("--date", type=date.fromisoformat, required=True)
    rebuild.add_argument("--to", type=date.fromisoformat, help="last day")
    show = commands.add_parser("show", help="print the summary of a loaded day")
    show.add_argument("--date", type=date.fromisoformat, required=True)
    site = commands.add_parser("export", help="write the newest days as JSON for the site")
    site.add_argument("--out", type=Path, default=Path("site/public/data"))
    site.add_argument("--days", type=int, default=28)
    job = commands.add_parser("job", help="load what is new and publish the site to Azure")
    job.add_argument("--storage", default=os.environ.get("NEM_STORAGE_URL"),
                     help="address of the storage account, default: NEM_STORAGE_URL")  # fmt: skip
    job.add_argument("--site", type=Path, default=os.environ.get("NEM_SITE_DIR", "site/dist"),
                     help="the built site, default: NEM_SITE_DIR or site/dist")  # fmt: skip
    return parser


def _days(args: argparse.Namespace) -> list[date]:
    if args.current and not args.date:
        return [nem_today() - timedelta(days=1), nem_today()]
    first = args.date or nem_today() - timedelta(days=2)
    last = args.to or first
    return [first + timedelta(days=n) for n in range((last - first).days + 1)]


def _run(args: argparse.Namespace) -> int:
    failed = False
    with NemWebClient(listing_life=LISTING_LIFE_SECONDS) as client:
        loads = {
            str(day): partial(pipeline.run_day, args.data_dir, client, day, current=args.current)
            for day in _days(args)
        }
        if args.current:
            loads["forecast"] = partial(pipeline.run_forecast, args.data_dir, client)
        for name, load in loads.items():
            try:
                record = load()
            except NotPublishedError as error:
                print(f"{name}: not on NEMWeb: {error}", file=sys.stderr)
                failed = True
            except ThrottledError as error:
                print(
                    f"{name}: NEMWeb refused the request, try again later: {error}", file=sys.stderr
                )
                return 1
            except QualityError as error:
                print(error, file=sys.stderr)
                failed = True
            else:
                passed = sum(check["passed"] for check in record["checks"])
                print(f"{name}: published, {passed} of {len(record['checks'])} checks passed")
    return int(failed)


def _rebuild(args: argparse.Namespace) -> int:
    failed = False
    for day in [
        args.date + timedelta(days=n) for n in range(((args.to or args.date) - args.date).days + 1)
    ]:
        try:
            pipeline.run_day(args.data_dir, None, day)
            print(f"{day}: rebuilt")
        except (QualityError, FileNotFoundError) as error:
            print(f"{day}: {error}", file=sys.stderr)
            failed = True
    return int(failed)


def _show(args: argparse.Namespace) -> int:
    gold = args.data_dir / "gold"
    partition = f"market_date={args.date}"
    if not (gold / "region_day" / partition).exists():
        print(f"{args.date} is not loaded. Run: nem run --date {args.date}", file=sys.stderr)
        return 1
    with connect() as connection:
        print("Price ($/MWh) and demand (MW) by region")
        connection.sql(
            f"""select region_id, intervals, avg_rrp, min_rrp, max_rrp, negative_intervals,
                spike_intervals, avg_demand_mw, max_demand_mw
                from read_parquet('{gold}/region_day/{partition}/data.parquet')"""
        ).show(max_width=160)
        print("NEM energy by fuel (GWh). Rooftop solar is an AEMO estimate.")
        connection.sql(
            f"""select fuel_group, round(sum(generation_mw) / 12000, 2) as generated_gwh,
                round(-sum(consumption_mw) / 12000, 2) + 0 as consumed_gwh,
                round(100 * sum(generation_mw) / sum(sum(generation_mw)) over (), 1) as share_pct
                from read_parquet('{gold}/fuel_mix_interval/{partition}/data.parquet')
                group by 1 order by 2 desc"""
        ).show(max_width=160)
        print("Price spike events")
        connection.sql(
            f"""select region_id, start_time, end_time, duration_minutes, peak_rrp, avg_rrp
                from read_parquet('{gold}/price_spike_event/data.parquet')
                where start_time >= '{args.date}' and start_time < date '{args.date}' + 1"""
        ).show(max_width=160)
    return 0


def _job(args: argparse.Namespace) -> int:
    from . import job, storage  # These need the packages in the `azure` extra.

    if not args.storage:
        print("Say which storage account, with --storage or NEM_STORAGE_URL", file=sys.stderr)
        return 2
    client = NemWebClient(
        attempts=3, seconds=job.LOADING_SECONDS, listing_life=LISTING_LIFE_SECONDS
    )
    with client:
        try:
            return job.run(args.data_dir, storage.Storage.at(args.storage), client, args.site,
                           datetime.now(NEM_TZ))  # fmt: skip
        except storage.ConflictError as error:
            print(error, file=sys.stderr)
            return 1


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    for noisy in ("httpx", "azure"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    args = _parser().parse_args(argv)
    if args.command == "export":
        latest = export_live(args.data_dir, args.out)
        print(f"exported the live page's data to {latest:%Y-%m-%d %H:%M} NEM time")
        days = export(args.data_dir, args.out, args.days)
        print(f"exported {days[0]} to {days[-1]} to {args.out}")
        return 0
    return {"run": _run, "rebuild": _rebuild, "show": _show, "job": _job}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
