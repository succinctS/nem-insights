import { describe, expect, it } from "vitest";
import { LINKS, REGIONS, station, type Day, type LinkId, type NetworkDay, type Region } from "./data";
import { build, buildNetwork, csv, cumulative, departures, duration, limitedBy, linkUse, profile, quantile, shares, spill, spread, summary, topBottom } from "./model";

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
  weather: every({
    wind_available: Array(48).fill(0),
    wind_used: Array(48).fill(0),
    solar_available: Array.from({ length: 48 }, (_, n) => (n < 24 ? 0 : 500)),
    solar_used: Array.from({ length: 48 }, (_, n) => (n < 24 ? 0 : 400)),
    stored: Array(48).fill(null),
  }),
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

describe("spill", () => {
  it("counts what was available but not dispatched, and how much of it met a negative price", () => {
    expect(spill(VIC1, all)).toMatchObject({ available: 12_000, solar: 2400, wind: 0, belowZero: 0, share: 0.2 });
    const cheap = day("2026-12-21");
    cheap.price.VIC1 = Array(288).fill(-10);
    expect(spill(build([cheap]).regions.VIC1, { from: 0, to: 288 }).belowZero).toBe(1200);
  });
});

describe("topBottom", () => {
  it("compares the dearest and cheapest hours", () => {
    const price = Float64Array.from({ length: 288 }, (_, n) => Math.floor(n / 12));
    expect(topBottom(price, 2)).toBe(22);
  });
});

describe("network", () => {
  const link = (held: NetworkDay["links"][LinkId]["held"]) => ({ flow: Array(288).fill(100), export: Array(288).fill(100), import: Array(288).fill(-100), held });
  const network = buildNetwork([{ date: "2026-12-21", links: Object.fromEntries(LINKS.map(({ id }) => [id, link([[0, 72, "export", "A"], [72, 72, "fixed", "B"], [144, 12, "closed", null]])])) as NetworkDay["links"] }]);
  const span = { from: 0, to: 288 };

  it("splits prices by whether the link was at a limit", () => {
    const from = new Float64Array(288).fill(50);
    const to = Float64Array.from({ length: 288 }, (_, n) => (n < 72 ? 90 : n < 144 ? 30 : 52));
    const use = linkUse(network["V-SA"], from, to, span);
    expect(use).toMatchObject({ average: 100, limited: 0.5, against: 0.25, gapLimited: 30, gapFree: 2 });
    expect(use.closed).toBeCloseTo(12 / 288);
  });

  it("adds up the constraints named, inside the span only", () => {
    expect(limitedBy(network["V-SA"], span)).toEqual([{ name: "A", hours: 6 }, { name: "B", hours: 6 }]);
    expect(limitedBy(network["V-SA"], { from: 60, to: 84 })).toEqual([{ name: "A", hours: 1 }, { name: "B", hours: 1 }]);
  });
});

describe("departures", () => {
  it("compares an event with the other days at the same time", () => {
    const hot = day("2026-12-23");
    hot.demand.VIC1 = Array(288).fill(1500);
    const { regions } = build([day("2026-12-21"), day("2026-12-22"), hot]);
    const rows = Object.fromEntries(departures(regions.VIC1, { from: 576 + 200, to: 576 + 204 }).map((r) => [r.name, r]));
    expect(rows["Grid demand"]).toMatchObject({ during: 1500, usual: 1000, change: 500 });
    expect(rows["Net import"]).toMatchObject({ during: 50, change: 0 });
    expect(rows["Hydro"]).toBeUndefined();
  });
});

describe("station", () => {
  it("tidies AEMO's names", () => {
    expect(station("DARTMOUTH POWER STATION")).toBe("Dartmouth");
    expect(station("Western Downs Battery Energy Storage System (BESS)")).toBe("Western Downs Battery");
    expect(station("TERANG BESS")).toBe("Terang BESS");
  });
});

describe("cumulative", () => {
  it("adds up a moving window and says nothing until it is full", () => {
    expect([...cumulative(Float64Array.of(1, 2, -3, 10), 3)]).toEqual([NaN, NaN, 0, 9]);
  });
});

describe("csv", () => {
  it("credits the source and leaves a gap empty", () => {
    const model = build([day("2026-12-21")]);
    model.regions.SA1.price[1] = NaN;
    const lines = csv(model, ["SA1"], { from: 0, to: 2 }, "Source: AEMO.").trim().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("AEMO");
    expect(lines[3]).toMatch(/^2026-12-21T00:05,SA1,,/);
  });
});
