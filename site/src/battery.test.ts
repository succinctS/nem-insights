import { describe, expect, it } from "vitest";
import { HISTORY, total, trade, tradeOnForecast, type Battery } from "./battery";

const battery: Battery = { power: 12, hours: 1 / 12, efficiency: 1, wear: 0 };
const run = (prices: number[], b: Battery) => {
  const trading = trade(prices, b);
  return { ...trading, ...total(trading, b) };
};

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
    const result = run([10, 100, 20, 80], battery);
    expect([...result.action]).toEqual([1, -1, 1, -1]);
    expect([result.margin, result.buyPrice, result.sellPrice, result.cycles]).toEqual([150, 15, 90, 2]);
  });

  it("matches a brute-force search", () => {
    const prices = [50, -30, 20, 300, 10, 90, 45, 60, -5, 120];
    for (const b of [
      { power: 60, hours: 2 / 12, efficiency: 0.85, wear: 0 },
      { power: 60, hours: 3 / 12, efficiency: 0.8, wear: 25 },
    ])
      expect(run(prices, b).margin).toBeCloseTo(bruteForce(prices, b), 6);
  });

  it("does nothing when losses or wear outweigh the spread", () => {
    expect(run([50, 55], { ...battery, efficiency: 0.8 }).sold).toBe(0);
    expect(run([50, 55], { ...battery, wear: 10 }).sold).toBe(0);
    expect(run([50, 55], { ...battery, wear: 10 }).sellPrice).toBeNaN();
  });

  it("never trades in a gap and stays within its limits", () => {
    const result = run([10, NaN, 500, 20, 400], battery);
    expect(result.action[1]).toBe(0);
    expect(Math.min(...result.stored)).toBe(0);
    expect(Math.max(...result.stored)).toBe(1);
  });

  it("splits into parts that add up to the whole", () => {
    const prices = [10, 100, 20, 80, 5, 60];
    const b = { ...battery, wear: 3 };
    const trading = trade(prices, b);
    expect(total(trading, b, 0, 3).margin + total(trading, b, 3).margin).toBeCloseTo(total(trading, b).margin);
  });
});

describe("tradeOnForecast", () => {
  const b: Battery = { power: 12, hours: 2, efficiency: 0.85, wear: 5 };
  const day = (low: number, high: number) => Array.from({ length: 288 }, (_, n) => (n >= 120 && n < 180 ? low : n >= 216 && n < 252 ? high : 60));
  const same = Float64Array.from(Array.from({ length: 8 }, () => day(10, 200)).flat());

  it("waits for enough history, then matches the best result when days repeat", () => {
    const forecast = tradeOnForecast(same, b);
    const start = HISTORY.least * 288;
    expect(forecast.action.subarray(0, start).every((a) => a === 0)).toBe(true);
    expect(total(forecast, b, start, 7 * 288).margin).toBeCloseTo(total(trade(same, b), b, start, 7 * 288).margin, 6);
  });

  it("never uses a later price", () => {
    const surprise = same.slice();
    surprise.fill(9000, 5 * 288 + 200, 5 * 288 + 210);
    const [a, c] = [tradeOnForecast(same, b), tradeOnForecast(surprise, b)];
    expect(c.action.subarray(0, 5 * 288 + 200)).toEqual(a.action.subarray(0, 5 * 288 + 200));
    // It still sells into the spike once it is there.
    expect(c.action.subarray(5 * 288 + 200, 5 * 288 + 210).every((x) => x === -1)).toBe(true);
  });

  it("cannot beat perfect foresight", () => {
    const wild = same.map((p, n) => p + 80 * Math.sin(n * 1.7) * Math.cos(n / 37));
    expect(total(tradeOnForecast(wild, b), b).margin).toBeLessThan(total(trade(wild, b), b).margin);
  });
});
