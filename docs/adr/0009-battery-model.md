# 0009: The battery calculator finds the best possible result with hindsight

Status: Accepted, 2026-12-23. The rejection of a forecast strategy is superseded by [0012](0012-network-curtailment-and-batteries.md).

## Decision

The calculator answers one question: what is the most this battery could have earned from energy
trading at these prices? It uses dynamic programming over every five-minute price and runs in the
browser.

- In each interval the battery charges at full power, discharges at full power, or waits.
- It starts empty. Energy left at the end is worth nothing.
- All round-trip losses are taken on discharge.
- Wear is a cost per MWh sold. It stops trades that barely pay, and sets how hard the battery cycles.

Within these rules the answer is exact. A test compares it with a search of every possible sequence.

## Alternatives

- **Buy the cheapest hours, sell the dearest.** Simple to explain, but it can sell energy the battery
  does not yet hold.
- **A linear programming solver.** The same answer, with a large library to download.
- **A forecast-based strategy.** Closer to real earnings, but the result would depend on a forecast
  that visitors cannot see or judge.

## Consequences

- The result is a ceiling, and the page says so. Real earnings from arbitrage are lower.
- Frequency services, network charges, bidding limits, the battery's own effect on price and its
  capital cost are left out.
- Taking all losses on discharge slightly understates the power a battery can sell.
