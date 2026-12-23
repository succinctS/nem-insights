import { describe, expect, it } from "vitest";
import { REGIONS, type Day, type Region } from "./data";
import { build, duration, profile, quantile, shares, spread, summary } from "./model";

const every = <T,>(value: T) => Object.fromEntries(REGIONS.map((r) => [r, value])) as Record<Region, T>;
/** Solar runs only in the second half of the day, when the price is $20 instead of $100. */
const day = (date: string): Day => ({
  date,
  price: every(Array.from({ length: 288 }, (_, n) => (n < 144 ? 100 : 20))),
  demand: every(Array(288).fill(1000)),
  flow: every(Array(288).fill(-50)),
  fuel: every({
    "Black coal": Array(48).fill(600),
    "Solar (grid-scale)": Array.from({ length: 48 }, (_, n) => (n < 24 ? 0 : 400)),
    Battery: Array(48).fill(100),
  }),
  charging: every(Array(48).fill(-120)),
});
const model = build([day("2026-12-21"), day("2026-12-22")]);
const all = { from: 0, to: model.length };
const { VIC1 } = model.regions;

describe("model", () => {
  it("joins days and works out residual demand", () => {
    expect(model.length).toBe(576);
    expect([VIC1.residual[0], VIC1.residual[24]]).toEqual([1000, 600]);
    expect(VIC1.charging[0]).toBe(-120);
  });

  it("weights capture price by each fuel's own output, and leaves batteries out of shares", () => {
    const rows = Object.fromEntries(shares(VIC1, all).map((r) => [r.name, r]));
    expect(rows["Black coal"]!.capture).toBe(60);
    expect(rows["Grid solar"]!.capture).toBe(20);
    expect(rows["Grid solar"]!.share).toBeCloseTo(0.25);
    expect(rows["Battery"]!.share).toBeNaN();
    expect(rows["Hydro"]).toBeUndefined();
  });

  it("summarises only the chosen span", () => {
    expect(summary(VIC1, { from: 0, to: 144 }, 100)).toMatchObject({ average: 100, spikeHours: 12, below: 0, renewable: 0 });
    expect(summary(VIC1, all, 300)).toMatchObject({ average: 60, weighted: 60, low: 20, high: 100, spikeHours: 0 });
  });

  it("orders the duration curve from dearest to cheapest and skips gaps", () => {
    const curve = duration(Float64Array.from([10, NaN, 30, 20]), 2);
    expect(curve).toEqual([30, 20, 10]);
    expect(quantile(Float64Array.from([0, 10]), 0.25)).toBe(2.5);
  });

  it("groups the profile by time of day", () => {
    const slots = profile(VIC1.halfPrice, all);
    expect(slots).toHaveLength(48);
    expect([slots[0]!.middle, slots[47]!.high]).toEqual([100, 20]);
  });

  it("measures how far apart two regions are", () => {
    expect(spread(Float64Array.from([10, 50, NaN]), Float64Array.from([5, 20, 1]))).toEqual({ average: 17.5, apart: 0.5 });
  });

  it("treats missing data as missing, not zero", () => {
    const gap = day("2026-12-23");
    gap.price.VIC1 = Array(288).fill(null);
    const { regions } = build([day("2026-12-22"), gap]);
    expect(summary(regions.VIC1, { from: 0, to: 576 }, 300).average).toBe(60);
    expect(summary(regions.VIC1, { from: 288, to: 576 }, 300).average).toBeNaN();
  });
});
