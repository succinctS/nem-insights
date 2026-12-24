# 0014: A live page, fed by one small file

Status: Proposed, 2026-12-25. Built, and run by hand until deployment.

Numbers 0012 and 0013 are used by a pull request that was open when this was written.

## Context

The first public goal is one page that anyone can read: price, demand and fuel mix in each region,
now. The analysis site answers deeper questions, but it loads 28 days of data and assumes the reader
knows the market.

## Decision

- **A separate page**, `live.html`, in the same Vite project. It shares the analysis site's colours,
  font and axis code, and loads none of its data. When the site is deployed, `live.html` is set as the
  storage account's index document, so it is what the bare address shows.
- **One file**, `live.json`, holds the newest 24 hours at five-minute steps. `nem export` writes it from
  gold, so the live page has passed the same quality checks as everything else.
- **The page asks for that file once a minute** while it is on screen. The request is conditional, so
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
  across four reports and need cleaning, and every visitor would add load to AEMO's free service.
- **A second, faster pipeline for live data.** Fresher and cheap to run, but the same number could then
  differ between two pages.
- **An API or a push connection.** Something would have to run all the time, for data that changes every
  five minutes at most.
- **Replacing the analysis site.** It is built and tested. A link between the two costs nothing.

## Consequences

- Data is up to about 20 minutes old. Loading every five minutes would bring that to about 10 and add
  about AUD 7 a month. See the [cost estimate](../cost-estimate.md).
- `live.json` is about 63 KB, or 21 KB compressed. The static website feature does not compress
  files itself.
- Battery output is shown beside the fuels but never in the shares, because it was generated earlier by
  something else.
