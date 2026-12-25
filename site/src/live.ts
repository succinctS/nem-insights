import { FUELS, LINKS, MINUTE, REGIONS, REGION_NAMES, clock, code, dollars, nem, percent, whole, type LinkId, type Region } from "./data";

/** Five-minute intervals of history in the live file. */
export const SLOTS = 288;
export const LAST = SLOTS - 1;
const STEP = 5 * MINUTE;
/** Intervals in one half hour, the step of AEMO's forecast. */
const HALF = 6;

type Values = (number | null)[];
/** Low, middle and high of the usual range at one half hour of the day. */
export type Range = [number, number, number];
/** Which limit a link was at. The two can meet, which fixes the flow, or both be zero, which closes it. */
type Held = "export" | "import" | "fixed" | "closed";
interface LinkFile {
  flow: Values;
  export: Values;
  import: Values;
  held: [number, number, Held][];
}
interface UsualRegion {
  price: (Range | null)[];
  demand: (Range | null)[];
  price_extremes: [number, number];
  demand_extremes: [number, number];
}

/** One file, written by `nem export`. History runs oldest to newest and ends at `latest`. */
export interface LiveFile {
  attribution: string;
  exported_at: string;
  latest: string;
  price_cap: number;
  spike_threshold: number;
  regions: Record<Region, { price: Values; demand: Values; flow: Values; charging: Values; fuel: Record<string, Values> }>;
  links: Record<LinkId, LinkFile>;
  /** Half hours. `first` is the end of the first one. */
  forecast: { issued_at: string; first: string; regions: Record<Region, { price: Values; demand: Values }>; links: Record<LinkId, LinkFile> } | null;
  usual: { days: number; demand: (Range | null)[]; renewable: (Range | null)[]; regions: Record<Region, UsualRegion> } | null;
}

/** Output by fuel over the history. Missing values are NaN. */
export interface Output {
  /** One array per entry in FUELS. */
  fuel: Float64Array[];
  /** The newest interval with metered output. -1 if there is none. */
  metered: number;
  /** The newest interval with a rooftop solar estimate of its own. Later ones repeat it. -1 if there is none. */
  rooftop: number;
}
export interface LiveRegion extends Output {
  /** Price and demand run on into the forecast. */
  price: Float64Array;
  demand: Float64Array;
  flow: Float64Array;
  /** Zero or negative. */
  charging: Float64Array;
}
export interface LiveLink {
  flow: Float64Array;
  export: Float64Array;
  import: Float64Array;
  held: (Held | undefined)[];
}
export interface Live {
  /** End of the newest interval, in NEM time carried as UTC. */
  latest: number;
  exported: string;
  attribution: string;
  threshold: number;
  /** Five-minute steps on the page's time axis: the history, then the forecast. */
  length: number;
  /** Steps from the newest interval to the end of the first forecast half hour. */
  first: number;
  /** When AEMO made the forecast, or null without one. */
  issued: number | null;
  regions: Record<Region, LiveRegion>;
  /** All five regions together. */
  market: Output & { demand: Float64Array };
  links: Record<LinkId, LiveLink>;
  usual: LiveFile["usual"];
}

export const BATTERY = FUELS.findIndex((f) => f.name === "Battery");
export const ROOFTOP = FUELS.findIndex((f) => f.name === "Rooftop solar");
const SOLAR = FUELS.findIndex((f) => f.name === "Grid solar");
const RENEWABLE = new Set(["Hydro", "Wind", "Grid solar", "Rooftop solar"]);
/** AEMO's estimate is up to about an hour behind. Past an hour and a half it is too old to repeat. */
export const ROOFTOP_CARRY = 18;

const newest = (values: Float64Array) => {
  let n = values.length - 1;
  while (n >= 0 && Number.isNaN(values[n]!)) n--;
  return n;
};
/** Adds several series. A gap counts as nothing, unless all of them have it. */
const total = (series: Float64Array[]) =>
  Float64Array.from({ length: series[0]!.length }, (_, n) => {
    const known = series.map((s) => s[n]!).filter((v) => !Number.isNaN(v));
    return known.length ? known.reduce((a, b) => a + b) : NaN;
  });

export function parse(file: LiveFile): Live {
  const latest = nem(file.latest);
  const { forecast } = file;
  const first = forecast ? Math.round((nem(forecast.first) - latest) / STEP) : 0;
  const halves = forecast ? forecast.regions.NSW1.price.length : 0;
  const length = SLOTS + (halves ? first + (halves - 1) * HALF : 0);
  /** Which forecast half hour a step past the history falls in. */
  const half = (n: number) => Math.ceil((n - LAST - first) / HALF);
  const past = (values: Values | undefined) => Float64Array.from({ length: SLOTS }, (_, n) => values?.[n] ?? NaN);
  const both = (values: Values | undefined, ahead: Values | undefined) => Float64Array.from({ length }, (_, n) => (n < SLOTS ? values?.[n] : ahead?.[half(n)]) ?? NaN);

  const regions = {} as Record<Region, LiveRegion>;
  for (const r of REGIONS) {
    const source = file.regions[r];
    const ahead = forecast?.regions[r];
    const fuel = FUELS.map((f) => total(f.groups.map((g) => past(source.fuel[g]))));
    const metered = Math.max(...fuel.filter((_, i) => i !== ROOFTOP).map(newest));
    const rooftop = newest(fuel[ROOFTOP]!);
    if (rooftop >= 0) fuel[ROOFTOP]!.fill(fuel[ROOFTOP]![rooftop]!, rooftop + 1, Math.min(SLOTS, rooftop + 1 + ROOFTOP_CARRY));
    regions[r] = { price: both(source.price, ahead?.price), demand: both(source.demand, ahead?.demand), flow: past(source.flow), charging: past(source.charging), fuel, metered, rooftop };
  }
  const all = REGIONS.map((r) => regions[r]);
  const market = {
    demand: total(all.map((r) => r.demand)),
    fuel: FUELS.map((_, i) => total(all.map((r) => r.fuel[i]!))),
    // A total is only right once every region has reported.
    metered: Math.min(...all.map((r) => r.metered)),
    rooftop: Math.min(...all.map((r) => r.rooftop)),
  };
  const links = {} as Record<LinkId, LiveLink>;
  for (const { id } of LINKS) {
    const [source, ahead] = [file.links[id], forecast?.links[id]];
    const held: (Held | undefined)[] = Array(length);
    for (const [from, count, kind] of source.held) held.fill(kind, from, from + count);
    for (const [from, count, kind] of ahead?.held ?? []) held.fill(kind, Math.max(SLOTS, SLOTS + first + (from - 1) * HALF), SLOTS + first + (from + count - 1) * HALF);
    links[id] = { flow: both(source.flow, ahead?.flow), export: both(source.export, ahead?.export), import: both(source.import, ahead?.import), held };
  }
  return { latest, exported: file.exported_at, attribution: file.attribution, threshold: file.spike_threshold, length, first, issued: forecast && nem(forecast.issued_at), regions, market, links, usual: file.usual };
}

/** End of step n, in NEM time carried as UTC. */
export const endOf = (live: Live, n: number) => live.latest + (n - LAST) * STEP;

/** The nearest step the page can show. A forecast holds for half an hour, so it is shown at the end of one. */
export function snap(live: Live, n: number) {
  if (n <= LAST) return Math.max(0, Math.round(n));
  return Math.min(live.length - 1, LAST + live.first + HALF * Math.max(0, Math.ceil((n - LAST - live.first) / HALF)));
}
export const slotOf = (live: Live, time: number) => snap(live, LAST + (time - live.latest) / STEP);
/** Move along the axis: five minutes at a time in the history, half an hour in the forecast. */
export function step(live: Live, n: number, by: number) {
  const to = n + by;
  if (to <= LAST || by > 0) return snap(live, to);
  const halves = Math.floor((to - LAST - live.first) / HALF);
  return halves < 0 ? LAST : LAST + live.first + HALF * halves;
}

export type Tense = "now" | "then" | "ahead";
export const tense = (n: number): Tense => (n === LAST ? "now" : n < LAST ? "then" : "ahead");

/**
 * Output by fuel at one interval, with each fuel's share of generation.
 * Battery output was generated earlier by something else, so it has no share.
 */
export function mix(output: Output, n: number) {
  const rows = FUELS.map((f, i) => ({ name: f.name, colour: f.colour, mw: output.fuel[i]![n] ?? NaN }));
  const generated = rows.reduce((sum, r, i) => sum + (i === BATTERY ? 0 : r.mw || 0), 0);
  return rows.map((r, i) => ({ ...r, share: i === BATTERY || !generated ? NaN : r.mw / generated }));
}

/** Grid and rooftop solar together. */
export const solar = (output: Output, n: number) => output.fuel[SOLAR]![n]! + output.fuel[ROOFTOP]![n]!;

/** Share of generation from hydro, wind and solar. NaN when nothing is known. */
export const renewable = (output: Output, n: number) => {
  const rows = mix(output, n).filter((r) => !Number.isNaN(r.share));
  return rows.length ? rows.filter((r) => RENEWABLE.has(r.name)).reduce((sum, r) => sum + r.share, 0) : NaN;
};

/** The same shares in fewer parts, for the narrow bars: one coal, one solar. */
export function bar(output: Output, n: number) {
  const parts: { key: string; label: string; share: number }[] = [];
  for (const { name, share } of mix(output, n)) {
    if (!(share > 0)) continue;
    const solar = parts.find((p) => p.key === "solar");
    if (name === "Rooftop solar" && solar) solar.share += share;
    else {
      const [key, label] = BAR[name] ?? [name, name];
      parts.push({ key, label, share });
    }
  }
  return parts;
}
const BAR: Record<string, [string, string]> = {
  "Brown coal": ["brown", "Coal"],
  "Black coal": ["black", "Coal"],
  "Gas and other": ["gas", "Gas"],
  Hydro: ["hydro", "Hydro"],
  Wind: ["wind", "Wind"],
  "Grid solar": ["solar", "Solar"],
  "Rooftop solar": ["solar", "Solar"],
};

/** Neighbouring regions and the links between them. */
export const CORRIDORS = [
  { id: "NSW1-QLD1", from: "NSW1", to: "QLD1" },
  { id: "VIC1-NSW1", from: "VIC1", to: "NSW1" },
  { id: "VIC1-SA1", from: "VIC1", to: "SA1" },
  { id: "NSW1-SA1", from: "NSW1", to: "SA1" },
  { id: "TAS1-VIC1", from: "TAS1", to: "VIC1" },
] as const satisfies readonly { id: string; from: Region; to: Region }[];
export type Corridor = (typeof CORRIDORS)[number];

export interface Trade {
  /** The region sending power, and the one taking it. */
  from: Region;
  to: Region;
  /** Zero or more. NaN when unknown. */
  mw: number;
  /** The most the links could have carried that way. */
  limit: number;
  /** "full" when every working link is at its limit, "fixed" when AEMO's limits leave no choice of flow. */
  state: "free" | "full" | "fixed" | "closed";
  backwards: boolean;
}

/** What moves between two neighbours at one step, all their links together. */
export function trade(live: Live, corridor: Corridor, n: number): Trade {
  const links = LINKS.filter((l) => l.from === corridor.from && l.to === corridor.to).map((l) => live.links[l.id]);
  const net = links.reduce((sum, l) => sum + (l.flow[n] ?? NaN), 0);
  const backwards = net < 0;
  const limit = links.reduce((sum, l) => sum + (backwards ? -l.import[n]! : l.export[n]!), 0);
  const open = links.map((l) => l.held[n]).filter((held) => held !== "closed");
  const way = backwards ? "import" : "export";
  const state = !open.length ? "closed" : open.every((h) => h === "fixed") ? "fixed" : open.every((h) => h === way || h === "fixed") ? "full" : "free";
  const { from, to } = corridor;
  return { ...(backwards ? { from: to, to: from } : { from, to }), mw: Math.abs(net), limit, state, backwards };
}

/** The half hour of the day that step n falls in, for the usual ranges. */
const halfHour = (live: Live, n: number) => {
  const start = new Date(endOf(live, n) - STEP);
  return Math.floor((60 * start.getUTCHours() + start.getUTCMinutes()) / 30);
};
/** The middle of the usual range of demand in all five regions together. */
export const usualDemand = (live: Live, n: number) => live.usual?.demand[halfHour(live, n)]?.[1];
/** The usual range of a region's price or demand at that time of day, over the last few weeks. */
export const usual = (live: Live, region: Region, what: "price" | "demand", n: number): Range | null => live.usual?.regions[region][what][halfHour(live, n)] ?? null;

const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const at = (value: number) => `at\u00a0${dollars(value)}`;
/** Power with its unit, kept on one line. */
const power = (value: number) => `${whole(value)}\u00a0MW`;
/** One of three forms, for the present, the past and the forecast. */
const say = (when: Tense, now: string, then: string, ahead: string) => ({ now, then, ahead })[when];

/** The page's headline for a step: what the prices are doing. */
export function headline(live: Live, n: number = LAST): string {
  const when = tense(n);
  const all = REGIONS.map((r) => ({ name: REGION_NAMES[r], price: live.regions[r].price[n]! })).filter((r) => !Number.isNaN(r.price));
  if (!all.length) return "No prices for this time";
  const sorted = [...all].sort((a, b) => a.price - b.price);
  const [low, high] = [sorted[0]!, sorted.at(-1)!];
  const spikes = all.filter((r) => r.price >= live.threshold);
  if (spikes.length) {
    const where = spikes.length === all.length ? "Every region" : list(spikes.map((r) => r.name));
    const many = spikes.length > 1 && spikes.length < all.length;
    const price = spikes.length > 1 ? `up to\u00a0${dollars(high.price)}` : at(high.price);
    return say(when, `${where} ${many ? "are" : "is"} in a price spike, ${price}`, `${where} ${many ? "were" : "was"} in a price spike, ${price}`, `AEMO expects a price spike in ${where.replace("Every", "every")}, ${price}`);
  }
  const below = all.filter((r) => Math.round(r.price) < 0);
  if (below.length) {
    const rest = all.filter((r) => !below.includes(r));
    const where = !rest.length ? "in every region" : below.length > 2 && rest.length === 1 ? `everywhere except ${rest[0]!.name}` : `in ${list(below.map((r) => r.name))}`;
    return say(when, `Power prices are below zero ${where}`, `Power prices were below zero ${where}`, `AEMO expects power prices below zero ${where}`);
  }
  if (high.price - low.price <= Math.max(5, 0.1 * high.price)) {
    const price = dollars(sorted[Math.floor(sorted.length / 2)]!.price);
    return say(when, `Power is about ${price} in every region`, `Power was about ${price} in every region`, `AEMO expects power at about ${price} in every region`);
  }
  const where = `dearest in ${high.name} ${at(high.price)} and cheapest in ${low.name} ${at(low.price)}`;
  return say(when, `Power is ${where}`, `Power was ${where}`, `AEMO expects power to be ${where}`);
}

/**
 * Regions where a value is beyond anything in the last few weeks, and in the page's own history.
 * It says nothing in a tie or a doubt.
 */
export function records(live: Live, what: "price" | "demand", side: "lowest" | "highest", n: number): Region[] {
  if (!live.usual) return [];
  const beats = side === "lowest" ? (a: number, b: number) => a < b : (a: number, b: number) => a > b;
  return REGIONS.filter((r) => {
    const values = live.regions[r][what];
    const value = Math.round(values[n]!);
    if (!beats(value, Math.round(live.usual!.regions[r][`${what}_extremes`][side === "lowest" ? 0 : 1]))) return false;
    for (let i = 0; i < n; i++) if (beats(Math.round(values[i]!), value)) return false;
    return true;
  });
}

/** Two or three plain sentences under the headline. They state facts and never causes. */
export function story(live: Live, n: number = LAST): string[] {
  const when = tense(n);
  const said: string[] = [];
  const { market, usual: range } = live;
  // Output can arrive an interval after price. For the newest interval, use the newest there is.
  const m = when === "now" ? market.metered : n;
  const parts = when === "ahead" ? [] : bar(market, m).reduce<{ label: string; share: number }[]>((found, p) => {
    const same = found.find((f) => f.label === p.label);
    if (same) same.share += p.share;
    else found.push({ label: p.label, share: p.share });
    return found;
  }, []);
  const top = parts.sort((a, b) => b.share - a.share)[0];
  if (top) {
    said.push(`${top.label} ${say(when, "is", "was", "")} the biggest source, at ${percent(top.share)} of generation.`);
    const share = renewable(market, m);
    const middle = range?.renewable[halfHour(live, m)]?.[1];
    const against = middle === undefined ? "" : Math.abs(share - middle) < 0.02 ? ", about usual for the time of day" : `, against a usual ${percent(middle)} for the time of day`;
    said.push(`Hydro, wind and solar ${say(when, "make", "made", "")} up ${percent(share)}${against}.`);
  }
  const days = `in ${live.usual?.days} days`;
  const [least, most] = [records(live, "demand", "lowest", n), records(live, "demand", "highest", n)];
  const demand = market.demand[n]!;
  const middle = usualDemand(live, n);
  if (least.length || most.length) {
    const [where, side] = least.length ? [least, "lowest"] : [most, "highest"];
    const place = where.length === REGIONS.length ? "every region" : list(where.map((r) => REGION_NAMES[r]));
    const mw = where.length === 1 ? `, ${power(live.regions[where[0]!].demand[n]!)}` : "";
    said.push(say(when, `Demand in ${place} is the ${side} ${days}${mw}.`, `Demand in ${place} was the ${side} ${days} to that point${mw}.`, `AEMO expects the ${side} demand ${days} in ${place}${mw}.`));
  } else if (!Number.isNaN(demand) && when === "ahead") {
    const change = middle ? demand / middle - 1 : 0;
    const against = !middle ? "" : Math.abs(change) < 0.03 ? ", about usual for the time of day" : `, ${percent(Math.abs(change))} ${change < 0 ? "below" : "above"} usual for the time of day`;
    said.push(`It expects ${power(demand)} of demand in all${against}.`);
  }
  const trades = CORRIDORS.map((c) => trade(live, c, n)).filter((t) => t.mw >= 50).sort((a, b) => b.mw - a.mw);
  const chosen = trades.find((t) => t.state === "full") ?? trades[0];
  if (chosen) {
    const [from, to, mw] = [REGION_NAMES[chosen.from], REGION_NAMES[chosen.to], power(chosen.mw)];
    const most = chosen.state === "full" ? ", the most the lines between them are allowed to carry" : "";
    said.push(say(when, `${from} is sending ${mw} to ${to}${most}.`, `${from} was sending ${mw} to ${to}${most}.`, `${from} would send ${mw} to ${to}${most}.`));
  }
  return said;
}

export interface Moment {
  n: number;
  /** Short name for its button. */
  title: string;
  detail: string;
  /** The headline when a replay reaches it. It names its time, because it stays up until the next one. */
  sentence: string;
  region?: Region;
}

const best = (values: ArrayLike<number>, from: number, to: number, beats: (a: number, b: number) => boolean) => {
  let found = -1;
  for (let n = from; n < to; n++) if (!Number.isNaN(values[n]!) && (found < 0 || beats(values[n]!, values[found]!))) found = n;
  return found;
};
const more = (a: number, b: number) => a > b;
const less = (a: number, b: number) => a < b;

/** The turning points of the history and the forecast, in order of time. */
export function moments(live: Live): Moment[] {
  const found: Moment[] = [];
  const when = (n: number) => clock(endOf(live, n));
  const price = (from: number, to: number, beats: typeof more, title: string, sentence: (where: string, price: string, time: string) => string) => {
    const each = REGIONS.map((region) => ({ region, n: best(live.regions[region].price, from, to, beats) })).filter((e) => e.n >= 0);
    if (!each.length) return;
    const { region, n } = each.reduce((a, b) => (beats(live.regions[b.region].price[b.n]!, live.regions[a.region].price[a.n]!) ? b : a));
    const value = dollars(live.regions[region].price[n]!);
    const spot = snap(live, n);
    found.push({ n: spot, title, region, detail: `${value} in ${code(region)}`, sentence: sentence(REGION_NAMES[region], value, when(spot)) });
  };
  price(0, SLOTS, more, "Highest price", (where, value, time) => `At ${time} ${where} had the highest price in 24 hours, ${value}`);
  price(0, SLOTS, less, "Lowest price", (where, value, time) => `At ${time} ${where} had the lowest price in 24 hours, ${value}`);
  const { market } = live;
  const peak = best(market.demand, 0, SLOTS, more);
  if (peak >= 0) found.push({ n: peak, title: "Highest demand", detail: power(market.demand[peak]!), sentence: `At ${when(peak)} demand reached ${power(market.demand[peak]!)}, the highest in 24 hours` });
  // Only while the rooftop estimate is AEMO's own, not one repeated.
  const until = Math.min(market.metered, market.rooftop) + 1;
  const shares = Array.from({ length: Math.max(0, until) }, (_, n) => renewable(market, n));
  const green = best(shares, 0, until, more);
  if (green >= 0) found.push({ n: green, title: "Most renewable", detail: `${percent(shares[green]!)} of generation`, sentence: `At ${when(green)} hydro, wind and solar made ${percent(shares[green]!)} of generation, their best in 24 hours` });
  const sun = Array.from({ length: Math.max(0, until) }, (_, n) => solar(market, n));
  const noon = best(sun, 0, until, more);
  if (noon >= 0 && Math.abs(noon - green) > 12) found.push({ n: noon, title: "Most solar", detail: power(sun[noon]!), sentence: `At ${when(noon)} solar reached ${power(sun[noon]!)}, its highest in 24 hours` });
  price(SLOTS, live.length, more, "Forecast high", (where, value, time) => `AEMO expects ${where} to reach ${value} at ${time}`);
  price(SLOTS, live.length, less, "Forecast low", (where, value, time) => `AEMO expects ${where} to fall to ${value} at ${time}`);
  return found.sort((a, b) => a.n - b.n);
}

/** What a replay says at step n: the last moment it passed. */
export function narration(live: Live, passed: Moment[], n: number): string {
  if (n === LAST) return headline(live);
  const last = passed.filter((m) => m.n <= n && tense(m.n) === tense(n)).at(-1);
  return last?.sentence ?? (n < LAST ? "The last 24 hours, five minutes at a time" : "What AEMO expects next");
}

/**
 * Where the sun stands overhead at a NEM time: longitude and latitude in degrees. These are the
 * Astronomical Almanac's short formulas, good to about a hundredth of a degree.
 */
export function sunAt(time: number): [number, number] {
  const days = (time - 600 * MINUTE - Date.UTC(2000, 0, 1, 12)) / (1440 * MINUTE);
  const { sin, cos, PI } = Math;
  const degree = PI / 180;
  const orbit = (357.528 + 0.9856003 * days) * degree;
  const path = (280.46 + 0.9856474 * days + 1.915 * sin(orbit) + 0.02 * sin(2 * orbit)) * degree;
  const tilt = 23.439 * degree;
  const east = Math.atan2(cos(tilt) * sin(path), cos(path)) / degree - (280.46062 + 360.98564737 * days);
  return [(((east % 360) + 540) % 360) - 180, Math.asin(sin(tilt) * sin(path)) / degree];
}

/** The region a visitor's own clock points to. Nothing is looked up or sent. */
export function nearest(zone: string = Intl.DateTimeFormat().resolvedOptions().timeZone): Region {
  const [, city = ""] = zone.split("/");
  return ({ Brisbane: "QLD1", Lindeman: "QLD1", Adelaide: "SA1", Hobart: "TAS1", Currie: "TAS1", Melbourne: "VIC1" } as Record<string, Region>)[city] ?? "NSW1";
}

/** Minutes since the newest interval ended. NEM time is ten hours ahead of UTC all year. */
export const age = (live: Live, now: number) => Math.max(0, Math.floor((now - (live.latest - 600 * MINUTE)) / MINUTE));
/** New prices come every five minutes. Older than this means three loads in a row brought none. */
export const LATE = 15;
export function ago(minutes: number): string {
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} days ago`;
}
