# 0016: Load every five minutes, and keep the data in one file between runs

Status: Proposed, 2026-12-25. Written and rehearsed. Nothing is deployed, and creating it needs the owner's
go-ahead on cost. Changes [0004](0004-australia-east-hosting.md), [0014](0014-live-page.md) and
[0015](0015-forecast-and-usual-range.md).

## Context

[0004](0004-australia-east-hosting.md) chose a scheduled Container Apps job and one storage account, with a
load every 15 minutes. Two facts shaped the rest:

- **The container starts each run with an empty disk.** What one run learns must be stored for the next.
- **Azure charges for storage by the request.** Two days of five-minute files are about 1,200 files, and
  as many sidecars. Reading them one by one was most of the estimated bill, and grew with every extra load.

## Decision

**One file holds everything the next run needs.** `state.tar` has the tables for 29 days, the newest run
records, and the five-minute files of days that have no archive yet. A run fetches it in one request and
replaces it in one. That makes a load every five minutes cheaper than one every 15 was.

- Azure replaces the file only if it is still the one this run started from. If two runs overlap, the second to
  finish stops before it publishes anything.
- When a day's archive arrives, its files, tables and run record are copied to the `lake` container for good.
- A run record names the code that made it. A day is made again only when its files or that code change.

**The job runs at minutes 3, 8, 13 and so on.** Over a day of AEMO's files, the price for an interval was on
NEMWeb by its third minute 97% of the time, and the output of generators 57%. The next run picks up the rest.

**A load that is too long takes turns.** No download starts after three minutes, and Azure ends a run after
four and a half. The first load, about 1,500 files one second apart, needs about 13 runs, and the site appears
when it has every day. After a change to how the tables are made, the site shows the older tables until the new
ones are ready.

**The site is sent as differences.** Files are stored compressed and compared by hash, so an ordinary run sends
six. Scripts and styles go first and pages last, so a page never names a file that is not there.

**One alert covers every failure.** Azure writes to the owner when no run has published fresh prices for an
hour. A job that does not start, a crash, a changed file and an outage at AEMO all look the same from there.
Application Insights is dropped. It follows requests through running services, and there are none.

**Two templates, by who may run them.** `infra/setup.bicep` is run once by the owner. It makes the identities,
the budget and the address for alerts, and is free. `infra/main.bicep` makes what costs money, and is run by
GitHub, whose identity can change this one resource group and cannot give anyone access.

**There are no secrets.** GitHub signs in with a token that Azure accepts only from the `main` branch of this
repository, by its number and not just its name. The job signs in with a managed identity. The storage account
accepts no keys.

**Deploying is started by hand.** Merging changes nothing in Azure. The workflow previews by default.

**The rehearsal runs the real container.** `tests/rehearse_azure.py` runs the image with the processor and memory it
has in Azure, against Microsoft's storage emulator and an invented NEMWeb, on every pull request.

## Alternatives

- **One blob for each file, as on a laptop.** Simple to look through. At five-minute loads the reads alone would
  cost about AUD 10 a month.
- **A shared disk** (Azure Files). No storage code to write. But Container Apps mounts the cheap kind with the
  account's key, which would be a secret to keep, and the other kind needs a private network.
- **A container that never stops.** It would keep files on its own disk until Azure restarts it, for AUD 10 to 30
  a month.
- **A private image.** GitHub then needs a token stored as a secret, which expires and must be replaced.
  Azure's own registry needs none and costs AUD 7.63 a month, several times everything else here.
- **Deploy on every merge.** Less to remember, but a merge could then change the bill.

## Consequences

- The container image must be public, so anyone can read the Python code inside it. It holds no data and no
  passwords.
- `state.tar` can be deleted at any time. The next runs start again from the beginning.
- Nothing reads the lake yet. It is there to rebuild from, and for questions about more than four weeks.
- AEMO's forecasts are no longer kept, contrary to 0015. AEMO archives its own for a year, so how good they were
  can still be measured.
- A day that AEMO never archives is asked for on every run until it leaves the four weeks. That is one small
  request.
- The first real deployment is the first time Azure itself checks the templates. The preview does part of that
  without creating anything.
