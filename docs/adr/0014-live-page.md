# 0014: A live page, fed by one small file

Status: Proposed, 2026-12-25. Built, and run by hand until deployment. With
[0016](0016-azure-deployment.md) it loads every five minutes, and says "Delayed" after 15.

## Context

The first public goal is one page that anyone can read: price, demand and fuel mix in each region,
now. The analysis site answers deeper questions, but it loads 28 days of data and assumes the reader
knows the market.

## Decision

- **A separate page**, `live.html`, in the same Vite project. It shares the analysis site's colours,
  font and axis code, and loads none of its data. When the site is deployed, `live.html` is set as the
  storage account's index document, so it is what the bare address shows.
- **One file**, `live.json`, holds the newest 24 hours at five-minute steps, AEMO's forecast and the usual
  range ([0015](0015-forecast-and-usual-range.md)). `nem export` writes it from gold, so the live page has
  passed the same quality checks as everything else.
- **One time for the whole page.** A slider runs through the last 24 hours and on into the forecast. The
  headline, map, table and charts all show the time it is at. Until someone moves it, that is the newest
  interval.
- **A replay** plays the day in under a minute. It rests at each turning point, such as the highest price,
  because a sentence that flashes past cannot be read. Nothing plays until it is asked to.
- **A map, not a diagram.** Region shapes come from Natural Earth's public domain boundaries, simplified and
  projected once by `site/scripts/make_map.py` into a file of 25 KB. Curves show how much the regions trade.
  They are not cable routes, and the page says so. The globe is lit from where the sun is at the time shown.
- **Sentences are written by rules** in `site/src/live.ts`, not by a language model. They state what the data
  shows and give no causes.
- **The page asks for the file once a minute** while it is on screen. The request is conditional, so
  an unchanged file is not sent again.
- **The page states its age.** It shows the time of its newest interval and how long ago that was, and
  changes from "Live" to "Delayed" after 30 minutes. If a check fails it keeps the last data and says so.
- **Late rooftop solar is repeated, and shown as repeated.** AEMO's estimate arrives up to an hour after
  the price. Leaving it out would make solar seem to vanish at the right of the chart. The last estimate
  is carried for at most 90 minutes, drawn paler and labelled with its time. The file itself holds a
  gap, not an invented value.
- **Generation bars name their fuels.** With coal or hydro missing from a region, some fuel colours meet
  that are too alike for colour-blind readers. The bars join the two kinds of solar and print each name.
- **The load stays at every 15 minutes**, as in [0004](0004-australia-east-hosting.md).

## Alternatives

- **The browser reading NEMWeb directly.** No hosting for data at all, but the files are zipped, split
  across five reports and need cleaning, and every visitor would add load to AEMO's free service.
- **A second, faster pipeline for live data.** Fresher and cheap to run, but the same number could then
  differ between two pages.
- **An API or a push connection.** Something would have to run all the time, for data that changes every
  five minutes at most.
- **A map service or a 3D library.** A service means requests to another host, terms and perhaps a bill.
  A library would more than double the script, for one fixed view.
- **Replacing the analysis site.** It is built and tested. A link between the two costs nothing.

## Consequences

- Data is up to about 20 minutes old. Loading every five minutes would bring that to about 10 and add
  about AUD 7 a month. See the [cost estimate](../cost-estimate.md).
- A first visit downloads about 180 KB if the files are compressed. On a slowed phone over slow 4G it can be
  read in under two seconds. The static website feature does not compress files itself, so the upload
  must store them compressed and set `Content-Encoding`. The data and HTML need `Cache-Control: no-cache`.
- The map is fixed. A sixth region would need the script to run again and new label positions.
- The motion stops for a reader whose device asks for less of it. The replay then jumps between frames, but
  still plays if asked.
- The page also works inside a frame on another site.
- Battery output is shown beside the fuels but never in the shares, because it was generated earlier by
  something else.
