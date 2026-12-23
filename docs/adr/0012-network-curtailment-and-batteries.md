# 0012: Network limits, curtailment, spike evidence and real battery earnings

Status: Proposed, 2026-12-24

## Context

Price and demand say what happened. A trader or a client asks why. The reports already loaded hold
much of the answer: interconnector limits, binding constraints, what the weather allowed, and the
output of every battery. None of this needs another download.

## Decision

**Interconnectors.** A link is at a limit when AEMO's target flow is within 1 MW of its import or
export limit. When the two limits meet, constraints have fixed the flow. When both are zero, the link
carries nothing. Fixed links count as limited, and links with no flow do not.

**Constraints.** Only binding constraints are kept, and those that only set how much frequency
service to buy (names starting `F_`) are left out of the tables. The marginal value ranks them. Values
above $100,000 mean AEMO's solver had to break or nearly break the limit, so they are shown as
"Hard limit" and not as a price.

**Curtailment** is the difference between AEMO's forecast of what wind and sun allowed (`UIGF`) and
what was dispatched. It is split by whether the half-hour price was below zero. Below zero is mostly
generators choosing not to run, and above zero points to the network. The two overlap, and the page
says so.

**Spike evidence.** Each spike is set beside the median of the other loaded days at the same time of
day, with the links, the tightest constraints and the stations that moved 50 MW or more in the hour
before. The page states these as facts around the spike, never as its cause.

**Real batteries.** Energy margin is sales less purchases at the regional price, divided by the highest
power seen and by days. AEMO takes a SCADA reading as its interval starts, so the energy in an
interval is the average of its own reading and the next. This was measured on 22 December 2026 by
comparing readings with dispatch targets:

| SCADA reading used | Average gap from target |
| --- | --- |
| One interval earlier | 123 MW |
| Same interval | 105 MW |
| One interval later | **49 MW** |
| Two intervals later | 108 MW |

**Forecast strategy.** Beside the ceiling in [0009](0009-battery-model.md), the calculator now shows a
battery that cannot see ahead. It expects the day to look like the median of the last three to seven
days, works out what stored energy is worth on that basis, and reacts to each price as it arrives. That
answers the objection in 0009: the forecast is simple enough to state in one sentence.

**Cumulative price** is the sum of the last 2,016 five-minute prices, as in AEMO's
[guide to administered pricing](https://www.aemo.com.au/-/media/files/electricity/nem/security_and_reliability/dispatch/policy_and_process/guide-to-administered-pricing.pdf).
It is compared with the AEMC's
[threshold for 2026-27](https://www.aemc.gov.au/news-centre/media-releases/aemc-updates-market-price-cap-2026-27).

## Where the ideas came from

These sources shaped which questions to answer. No code, data, text or design was copied.

- [Modo Energy](https://modoenergy.com/benchmarks/methodology/spread/tbs): two-hour spread, and earnings as
  a share of what was possible.
- [The AER's reports on significant prices](https://www.aer.gov.au/system/files/2026-12/Significant%20electricity%20prices%20for%20July%20to%20September%202026%20%284%29.pdf):
  the order in which to set out evidence about a spike.
- [WattClarity](https://wattclarity.com.au/?p=20619): how easily interconnector limits are misread.
- [RenewEconomy](https://reneweconomy.com.au/wind-and-solar-curtailment-beneath-the-headline-numbers-from-2025/amp/):
  separating economic from network curtailment.
- [Open Electricity](https://openelectricity.org.au/analysis/open-electricity-dispatch--january-2026): a
  headline number should lead to its evidence.

## Alternatives

- **Load offers and rebids.** They explain more of a spike, but the files are far larger. Left for later.
- **Load every constraint.** About 900 are reported each interval, and only binding ones change the result.
- **Read battery size from the registration list.** It is a spreadsheet with its own upkeep. The highest
  power seen is close for any battery that runs normally.

## Consequences

- AEMO names one constraint for each interconnector limit, even when several are equally tight.
- A battery being tested or repaired looks poor. Frequency income, contracts and loss factors are missing.
- The sum of a region's flows differs from AEMO's net interchange by a median of up to about 30 MW,
  because of losses. A quality check warns above 100 MW.
- AEMC rules change how the cumulative price is calculated from 1 November 2028.
