import { describe, expect, it } from "vitest";
import { LINKS, REGIONS, nem, type LinkId, type Region } from "./data";
import {
  BATTERY,
  CORRIDORS,
  LAST,
  ROOFTOP,
  ROOFTOP_CARRY,
  SLOTS,
  age,
  ago,
  bar,
  endOf,
  headline,
  mix,
  moments,
  narration,
  nearest,
  parse,
  records,
  renewable,
  slotOf,
  snap,
  step,
  story,
  sunAt,
  tense,
  trade,
  usual,
  type LiveFile,
  type Range,
} from "./live";

type Values = (number | null)[];
type Held = [number, number, "export" | "import" | "fixed" | "closed"][];
const flat = (value: number | null, length = SLOTS): Values => Array<number | null>(length).fill(value);
const all = <T>(value: (r: Region) => T) => Object.fromEntries(REGIONS.map((r) => [r, value(r)])) as Record<Region, T>;
const link = (length: number, flow = 0, limits: [number, number] = [500, -500], held: Held = []) => ({ flow: flat(flow, length), export: flat(limits[0], length), import: flat(limits[1], length), held });

interface Sample {
  price?: Partial<Record<Region, number | Values>>;
  demand?: Partial<Record<Region, number | Values>>;
  fuel?: Record<string, Values>;
  links?: Partial<Record<LinkId, ReturnType<typeof link>>>;
  /** Forecast prices by half hour. */
  ahead?: Partial<Record<Region, Values>>;
  aheadDemand?: Values;
  usual?: boolean;
}
/** A day ending at 14:35. A forecast, when there is one, covers the half hours ending 15:00, 15:30 and 16:00. */
function file({ price = {}, demand = {}, fuel = {}, links = {}, ahead, aheadDemand = flat(1100, 3), usual: ranges }: Sample = {}): LiveFile {
  const series = (value: number | Values | undefined, otherwise: number) => (Array.isArray(value) ? value : flat(value ?? otherwise));
  const day = (value: number): Range[] => Array.from({ length: 48 }, () => [value - 20, value, value + 20]);
  return {
    attribution: "Source: AEMO",
    exported_at: "2026-12-21T04:36:00+00:00",
    latest: "2026-12-21T14:35:00",
    price_cap: 23200,
    spike_threshold: 300,
    regions: all((r) => ({ price: series(price[r], 50), demand: series(demand[r], 1000), flow: flat(0), charging: flat(0), fuel })),
    links: Object.fromEntries(LINKS.map(({ id }) => [id, links[id] ?? link(SLOTS)])) as LiveFile["links"],
    forecast: ahead
      ? {
          issued_at: "2026-12-21T14:32:00",
          first: "2026-12-21T15:00:00",
          regions: all((r) => ({ price: ahead[r] ?? flat(60, 3), demand: aheadDemand })),
          links: Object.fromEntries(LINKS.map(({ id }) => [id, id === "V-SA" ? link(3, -200, [500, -200], [[1, 2, "import"]]) : link(3)])) as LiveFile["links"],
        }
      : null,
    usual: ranges ? { days: 28, demand: day(5000), renewable: day(0.5), regions: all(() => ({ price: day(50), demand: day(1000), price_extremes: [-60, 900], demand_extremes: [700, 1500] })) } : null,
  };
}
const corridor = (id: string) => CORRIDORS.find((c) => c.id === id)!;
/** A flat series with one value changed. */
const but = (value: number, n: number, other: number) => flat(value).map((v, i) => (i === n ? other : v));

describe("the time axis", () => {
  const live = parse(file({ ahead: { SA1: [-10, -20, -30] } }));

  it("ends its history at the newest interval, in NEM time", () => {
    expect(new Date(endOf(live, LAST)).toISOString()).toBe("2026-12-21T14:35:00.000Z");
    expect(new Date(endOf(live, 0)).toISOString()).toBe("2026-12-20T14:40:00.000Z");
    expect(age(live, Date.parse("2026-12-21T04:41:30Z"))).toBe(6);
  });

  it("runs on into the forecast, each half hour filling the steps it covers", () => {
    expect(new Date(endOf(live, live.length - 1)).toISOString()).toBe("2026-12-21T16:00:00.000Z");
    const ahead = Array.from(live.regions.SA1.price.slice(SLOTS));
    // 14:40 to 15:00 is five steps, then two whole half hours.
    expect(ahead).toEqual([...Array(5).fill(-10), ...Array(6).fill(-20), ...Array(6).fill(-30)]);
    expect(live.regions.SA1.price[LAST]).toBe(50);
    expect(parse(file()).length).toBe(SLOTS);
  });

  it("stops at intervals in the history and at half hours in the forecast", () => {
    const at = (n: number) => new Date(endOf(live, n)).toISOString().slice(11, 16);
    expect([1, 2, 6, 7, 99].map((past) => at(snap(live, LAST + past)))).toEqual(["15:00", "15:00", "15:30", "15:30", "16:00"]);
    expect(snap(live, -4)).toBe(0);
    let n = LAST - 1;
    const seen = [];
    for (let i = 0; i < 5; i++) seen.push(at((n = step(live, n, 1))));
    expect(seen).toEqual(["14:35", "15:00", "15:30", "16:00", "16:00"]);
    const back = [];
    for (let i = 0; i < 4; i++) back.push(at((n = step(live, n, -1))));
    expect(back).toEqual(["15:30", "15:00", "14:35", "14:30"]);
    expect(at(slotOf(live, nem("2026-12-21T15:30:00")))).toBe("15:30");
    expect([LAST - 1, LAST, SLOTS].map(tense)).toEqual(["then", "now", "ahead"]);
  });

  it("gives a forecast link its limits too", () => {
    const held = live.links["V-SA"].held;
    expect(held[SLOTS + 4]).toBeUndefined();
    expect([held[SLOTS + 5], held[live.length - 1], held.length]).toEqual(["import", "import", live.length]);
  });
});

describe("output by fuel", () => {
  const region = (fuel: Record<string, Values>) => parse(file({ fuel })).regions.NSW1;

  it("leaves batteries out of the shares", () => {
    const output = region({ "Black coal": flat(600), Wind: flat(200), Battery: flat(500), "Rooftop solar": flat(200) });
    const rows = mix(output, LAST);
    expect(rows[BATTERY]).toMatchObject({ mw: 500, share: NaN });
    expect(rows.find((r) => r.name === "Black coal")!.share).toBeCloseTo(0.6);
    expect(renewable(output, LAST)).toBeCloseTo(0.4);
  });

  it("repeats a late rooftop estimate, but not for long", () => {
    const early = (n: number) => flat(300).map((v, i) => (i <= n ? v : null));
    const recent = region({ Wind: flat(100), "Rooftop solar": early(LAST - 10) });
    expect([recent.rooftop, recent.metered]).toEqual([LAST - 10, LAST]);
    expect(recent.fuel[ROOFTOP]![LAST]).toBe(300);
    const old = region({ Wind: flat(100), "Rooftop solar": early(LAST - ROOFTOP_CARRY - 1) });
    expect(old.fuel[ROOFTOP]![LAST]).toBeNaN();
    expect(renewable(old, LAST)).toBe(1);
  });

  it("joins the two kinds of solar in the bars", () => {
    const parts = (fuel: Record<string, Values>) => bar(region(fuel), LAST).map((p) => [p.label, p.share]);
    expect(parts({ Gas: flat(200), "Liquid fuel": flat(50), "Solar (grid-scale)": flat(250), "Rooftop solar": flat(500) })).toEqual([["Gas", 0.25], ["Solar", 0.75]]);
    expect(parts({ "Rooftop solar": flat(500) })).toEqual([["Solar", 1]]);
    expect(parts({})).toEqual([]);
  });
});

describe("trade between regions", () => {
  const both = (heywood: ReturnType<typeof link>, murraylink: ReturnType<typeof link>) => trade(parse(file({ links: { "V-SA": heywood, "V-S-MNSP1": murraylink } })), corridor("VIC1-SA1"), LAST);
  const limited = (kind: Held[number][2]): Held => [[0, SLOTS, kind]];

  it("adds up the links between two regions, and points the way the power goes", () => {
    expect(both(link(SLOTS, 300, [600, -500]), link(SLOTS, 100, [220, -200]))).toMatchObject({ from: "VIC1", to: "SA1", mw: 400, limit: 820, state: "free" });
    expect(both(link(SLOTS, -300, [600, -500]), link(SLOTS, 100, [220, -200]))).toMatchObject({ from: "SA1", to: "VIC1", mw: 200, limit: 700, state: "free", backwards: true });
  });

  it("calls a pair full only when every working link is at its limit", () => {
    const full = link(SLOTS, 600, [600, -500], limited("export"));
    expect(both(full, link(SLOTS, 100, [220, -200])).state).toBe("free");
    expect(both(full, link(SLOTS, 220, [220, -200], limited("export"))).state).toBe("full");
    expect(both(full, link(SLOTS, 0, [0, 0], limited("closed"))).state).toBe("full");
  });

  it("never calls a fixed flow or a closed link full", () => {
    const [fixed, closed] = [link(SLOTS, 50, [50, 50], limited("fixed")), link(SLOTS, 0, [0, 0], limited("closed"))];
    expect(both(fixed, fixed).state).toBe("fixed");
    expect(both(closed, closed).state).toBe("closed");
    // At a limit the other way: more could go this way.
    expect(both(link(SLOTS, 100, [600, 100], limited("import")), closed).state).toBe("free");
  });
});

describe("the headline", () => {
  const says = (price: Sample["price"], n = LAST, ahead?: Sample["ahead"]) => headline(parse(file({ price, ahead })), n);

  it("compares the regions on an ordinary day", () => {
    expect(says({ SA1: 32.4, NSW1: 98 })).toBe("Power is dearest in New South Wales at\u00a0$98 and cheapest in South Australia at\u00a0$32");
    expect(says({})).toBe("Power is about $50 in every region");
  });

  it("leads with a price below zero", () => {
    expect(says({ SA1: -32, VIC1: -4 })).toBe("Power prices are below zero in South Australia and Victoria");
    expect(says({ SA1: -32, VIC1: -4, TAS1: -4, QLD1: -1 })).toBe("Power prices are below zero everywhere except New South Wales");
    // Minus 40 cents is shown as $0, so it is not called below zero.
    expect(says({ SA1: -0.4 })).toContain("cheapest in South Australia at\u00a0$0");
  });

  it("leads with a price spike, before anything else", () => {
    expect(says({ SA1: 15000, VIC1: -4 })).toBe("South Australia is in a price spike, at\u00a0$15,000");
    expect(says({ SA1: 15000, VIC1: 400 })).toBe("South Australia and Victoria are in a price spike, up to\u00a0$15,000");
  });

  it("uses the tense of the time shown, and credits a forecast to AEMO", () => {
    const ahead = { SA1: [-10, 400, -30] };
    expect(says({ SA1: -5 }, 3, ahead)).toBe("Power prices were below zero in South Australia");
    expect(says({}, SLOTS, ahead)).toBe("AEMO expects power prices below zero in South Australia");
    expect(says({}, SLOTS + 5, ahead)).toBe("AEMO expects a price spike in South Australia, at\u00a0$400");
  });
});

describe("the story", () => {
  const fuel = { "Black coal": flat(600), Wind: flat(300), Battery: flat(5000), "Rooftop solar": flat(100) };

  it("names the biggest source and the renewable share, without batteries", () => {
    expect(story(parse(file({ fuel, usual: true })))).toEqual(["Coal is the biggest source, at 60% of generation.", "Hydro, wind and solar make up 40%, against a usual 50% for the time of day."]);
  });

  it("states a full link and never says why", () => {
    const links = { "NSW1-QLD1": link(SLOTS, -900, [600, -900], [[0, SLOTS, "import"]]), "N-Q-MNSP1": link(SLOTS, 0, [0, 0], [[0, SLOTS, "closed"]]) };
    expect(story(parse(file({ links })))).toEqual(["Queensland is sending 900\u00a0MW to New South Wales, the most the lines between them are allowed to carry."]);
  });

  it("calls demand a record only when nothing in the weeks or the page itself beats it", () => {
    const now = (demand: Values) => parse(file({ demand: { SA1: demand }, usual: true }));
    expect(records(now(but(1000, LAST, 600)), "demand", "lowest", LAST)).toEqual(["SA1"]);
    expect(story(now(but(1000, LAST, 600)))).toContain("Demand in South Australia is the lowest in 28 days, 600\u00a0MW.");
    expect(records(now(but(600, LAST, 610)), "demand", "lowest", LAST)).toEqual([]);
    expect(records(now(but(1000, LAST, 700)), "demand", "lowest", LAST)).toEqual([]);
    expect(records(parse(file({ demand: { SA1: 1 } })), "demand", "lowest", LAST)).toEqual([]);
  });

  it("says a forecast is what AEMO expects, and gives no fuel mix for it", () => {
    const live = parse(file({ fuel, usual: true, ahead: {} }));
    expect(story(live, SLOTS)).toEqual(["It expects 5,500\u00a0MW of demand in all, 10% above usual for the time of day.", "South Australia would send 200\u00a0MW to Victoria."]);
  });
});

describe("the usual range", () => {
  it("follows the half hour that an interval falls in", () => {
    const sample = file({ usual: true });
    // 14:30 to 15:00 is the 30th half hour of the day. An interval is named by its end.
    sample.usual!.regions.SA1.price[29] = [1, 2, 3];
    const live = parse(sample);
    const at = (time: string) => usual(live, "SA1", "price", slotOf(live, nem(`2026-12-21T${time}:00`)))![1];
    expect([at("14:30"), at("14:35")]).toEqual([50, 2]);
    expect(usual(parse(file()), "SA1", "price", LAST)).toBeNull();
  });
});

describe("the turning points", () => {
  const live = parse(
    file({
      price: { SA1: but(50, 20, 420), VIC1: but(50, 100, -80) },
      demand: { NSW1: but(1000, 150, 2500) },
      fuel: { "Black coal": flat(100), Wind: but(50, 200, 900), "Rooftop solar": flat(0) },
      ahead: { TAS1: [60, 90, 60], QLD1: [60, 60, -15] },
    }),
  );
  const found = moments(live);

  it("lists them in order of time", () => {
    expect(found.map((m) => [m.n, m.title, m.detail])).toEqual([
      [20, "Highest price", "$420 in SA"],
      [100, "Lowest price", "−$80 in VIC"],
      [150, "Highest demand", "6,500\u00a0MW"],
      [200, "Most renewable", "90% of generation"],
      [SLOTS + 10, "Forecast high", "$90 in TAS"],
      [SLOTS + 16, "Forecast low", "−$15 in QLD"],
    ]);
  });

  it("tells a replay the last one it passed, with its time, and never a past one as a forecast", () => {
    const at = (n: number) => narration(live, found, n);
    expect(at(0)).toBe("The last 24 hours, five minutes at a time");
    expect(at(60)).toBe("At 16:20 South Australia had the highest price in 24 hours, $420");
    expect(at(LAST - 1)).toBe("At 07:20 hydro, wind and solar made 90% of generation, their best in 24 hours");
    expect(at(LAST)).toBe(headline(live));
    expect(at(SLOTS + 4)).toBe("What AEMO expects next");
    expect(at(SLOTS + 10)).toBe("AEMO expects Tasmania to reach $90 at 15:30");
  });
});

describe("small things", () => {
  it("puts the sun overhead where it is", () => {
    // It crosses the equator at the March equinox, 14:46 UTC on 20 March 2026, and turns back at the solstice.
    expect(sunAt(nem("2026-03-21T00:46:00"))[1]).toBeCloseTo(0, 1);
    expect(sunAt(nem("2026-12-22T06:50:00"))[1]).toBeCloseTo(-23.44, 1);
    // In early November the sun runs 16.4 minutes ahead of the clock, which is 4.1 degrees.
    expect(sunAt(nem("2026-11-03T22:00:00"))[0]).toBeCloseTo(-4.1, 1);
  });

  it("opens on the region a visitor's clock points to", () => {
    expect(["Australia/Brisbane", "Australia/Adelaide", "Australia/Sydney", "Europe/London", "UTC"].map(nearest)).toEqual(["QLD1", "SA1", "NSW1", "NSW1", "NSW1"]);
  });

  it("states the age in plain words", () => {
    expect([0, 7, 130, 3 * 1440].map(ago)).toEqual(["just now", "7 min ago", "2 h ago", "3 days ago"]);
  });
});
