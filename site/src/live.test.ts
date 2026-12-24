import { describe, expect, it } from "vitest";
import { REGIONS, type Region } from "./data";
import { BATTERY, ROOFTOP, ROOFTOP_CARRY, SLOTS, age, ago, bar, endOf, headline, mix, parse, renewable, type LiveFile } from "./live";

const flat = (value: number | null) => Array<number | null>(SLOTS).fill(value);
function file(prices: Partial<Record<Region, number>> = {}, fuel: Record<string, (number | null)[]> = {}): LiveFile {
  const regions = Object.fromEntries(REGIONS.map((r) => [r, { price: flat(prices[r] ?? 50), demand: flat(1000), flow: flat(0), charging: flat(0), fuel }]));
  return { attribution: "Source: AEMO", exported_at: "2026-12-21T04:36:00+00:00", latest: "2026-12-21T14:35:00", price_cap: 23200, spike_threshold: 300, regions: regions as LiveFile["regions"] };
}
const LAST = SLOTS - 1;

describe("live data", () => {
  it("ends at the newest interval, in NEM time", () => {
    const live = parse(file());
    expect(new Date(endOf(live, LAST)).toISOString()).toBe("2026-12-21T14:35:00.000Z");
    expect(new Date(endOf(live, 0)).toISOString()).toBe("2026-12-20T14:40:00.000Z");
    expect(age(live, Date.parse("2026-12-21T04:41:30Z"))).toBe(6);
  });

  it("leaves batteries out of the shares", () => {
    const region = parse(file({}, { "Black coal": flat(600), Wind: flat(200), Battery: flat(500), "Rooftop solar": flat(200) })).regions.NSW1;
    const rows = mix(region, LAST);
    expect(rows[BATTERY]).toMatchObject({ mw: 500, share: NaN });
    expect(rows.find((r) => r.name === "Black coal")!.share).toBeCloseTo(0.6);
    expect(renewable(region, LAST)).toBeCloseTo(0.4);
  });

  it("repeats a late rooftop estimate, but not for long", () => {
    const early = (n: number) => flat(300).map((v, i) => (i <= n ? v : null));
    const recent = parse(file({}, { Wind: flat(100), "Rooftop solar": early(LAST - 10) })).regions.NSW1;
    expect(recent.rooftop).toBe(LAST - 10);
    expect(recent.metered).toBe(LAST);
    expect(recent.fuel[ROOFTOP]![LAST]).toBe(300);
    const old = parse(file({}, { Wind: flat(100), "Rooftop solar": early(LAST - ROOFTOP_CARRY - 1) })).regions.NSW1;
    expect(old.fuel[ROOFTOP]![LAST]).toBeNaN();
    expect(renewable(old, LAST)).toBe(1);
  });

  it("joins the two kinds of solar in the bars", () => {
    const parts = (fuel: Record<string, (number | null)[]>) => bar(parse(file({}, fuel)).regions.SA1, LAST).map((p) => [p.label, p.share]);
    expect(parts({ Gas: flat(200), "Liquid fuel": flat(50), "Solar (grid-scale)": flat(250), "Rooftop solar": flat(500) })).toEqual([["Gas", 0.25], ["Solar", 0.75]]);
    expect(parts({ "Rooftop solar": flat(500) })).toEqual([["Solar", 1]]);
    expect(parts({})).toEqual([]);
  });

  it("writes the headline", () => {
    expect(headline(parse(file({ SA1: -32.4, NSW1: 98 })))).toBe("Power is dearest in New South Wales at\u00a0$98 and cheapest in South Australia at\u00a0−$32");
    expect(headline(parse(file()))).toBe("Power is $50 in every region");
  });

  it("states the age in plain words", () => {
    expect([0, 7, 130, 3 * 1440].map(ago)).toEqual(["just now", "7 min ago", "2 h ago", "3 days ago"]);
  });
});
