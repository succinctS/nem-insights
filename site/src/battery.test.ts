import { describe, expect, it } from "vitest";
import { trade, type Battery } from "./battery";

const battery: Battery = { power: 12, hours: 1 / 12, efficiency: 1, wear: 0 };

/** Try every sequence of actions, for prices short enough to do so. */
function bruteForce(prices: number[], b: Battery): number {
  const full = Math.round(b.hours * 12);
  const block = b.power / 12;
  const step = (t: number, s: number): number => {
    if (t === prices.length) return 0;
    const price = prices[t]!;
    let best = step(t + 1, s);
    if (s < full) best = Math.max(best, step(t + 1, s + 1) - price * block);
    if (s > 0) best = Math.max(best, step(t + 1, s - 1) + (price - b.wear) * b.efficiency * block);
    return best;
  };
  return step(0, 0);
}

describe("trade", () => {
  it("buys low, sells high and repeats", () => {
    const result = trade([10, 100, 20, 80], battery);
    expect([...result.action]).toEqual([1, -1, 1, -1]);
    expect(result.revenue).toBe(150);
    expect([result.buyPrice, result.sellPrice, result.cycles]).toEqual([15, 90, 2]);
  });

  it("matches a brute-force search", () => {
    const prices = [50, -30, 20, 300, 10, 90, 45, 60, -5, 120];
    for (const b of [
      { power: 60, hours: 2 / 12, efficiency: 0.85, wear: 0 },
      { power: 60, hours: 3 / 12, efficiency: 0.8, wear: 25 },
    ]) {
      const result = trade(prices, b);
      expect(result.revenue - result.wearCost).toBeCloseTo(bruteForce(prices, b), 6);
    }
  });

  it("does nothing when losses or wear outweigh the spread", () => {
    expect(trade([50, 55], { ...battery, efficiency: 0.8 }).sold).toBe(0);
    expect(trade([50, 55], { ...battery, wear: 10 }).sold).toBe(0);
    expect(trade([50, 55], { ...battery, wear: 10 }).sellPrice).toBeNull();
  });

  it("never trades in a gap and stays within its limits", () => {
    const result = trade([10, null, 500, 20, 400], battery);
    expect(result.action[1]).toBe(0);
    expect(Math.min(...result.stored)).toBe(0);
    expect(Math.max(...result.stored)).toBe(1);
  });
});
