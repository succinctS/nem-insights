# 0005: NEM time, interval ending, and intervention runs

Status: Accepted, 2026-12-23

## Decision

**Time.** Timestamps stay in NEM time, which is UTC+10 all year. `SETTLEMENTDATE` marks the end of a
five-minute interval, so the column is named `interval_end`. A market day here is a calendar day in
NEM time, from 00:05 to 00:00 the next day, 288 intervals. It is not the NEM trading day, which
starts at 04:00.

**Intervention.** When AEMO intervenes in the market there are two dispatch runs. AEMO's
[intervention pricing methodology](https://www.aemo.com.au/-/media/files/electricity/nem/security_and_reliability/dispatch/policy_and_process/intervention-pricing-methodology.pdf)
flags the pricing run as 0 and the run that set dispatch targets as 1. Silver keeps both. Gold takes
price from run 0, and demand and flows from run 1 when it exists.

**SCADA.** AEMO documents unit readings as taken at the start of the interval. They are joined on
the published timestamp without shifting.

## Alternatives

- **Storing UTC.** Common practice, but every AEMO report and market reader uses NEM time, and with
  no daylight saving there is no ambiguity to remove.
- **Trading days.** They match settlement, but a public audience expects a day to start at midnight.

## Consequences

- Daily averages will differ slightly from reports that use the trading day.
- Regions that observe daylight saving are an hour ahead of the charts in summer. The site must label
  its axis "NEM time (AEST)".
