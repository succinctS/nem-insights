import { MINUTE, FUELS, LINKS, REGIONS, nem, type Day, type Held, type LinkId, type NetworkDay, type Region } from "./data";

export const PER_DAY = 288;
/** Five-minute intervals in a half hour. */
export const HALF = 6;

/** A region's whole period. Missing values are NaN. */
export interface Series {
  /** Every five minutes. */
  price: Float64Array;
  demand: Float64Array;
  /** Net flow out of the region. Positive is export. */
  flow: Float64Array;
  /** Half-hourly averages. */
  halfPrice: Float64Array;
  halfDemand: Float64Array;
  /** Demand left for other plant after wind and grid solar. Rooftop solar has already reduced demand. */
  residual: Float64Array;
  /** One array per entry in FUELS. */
  fuel: Float64Array[];
  /** Zero or negative. */
  charging: Float64Array;
  /** What the weather allowed and what was dispatched, for wind and grid solar. */
  windAvailable: Float64Array;
  windUsed: Float64Array;
  solarAvailable: Float64Array;
  solarUsed: Float64Array;
  /** Energy held in the region's large batteries, MWh. NaN in Tasmania. */
  stored: Float64Array;
}
export interface Model {
  start: number;
  /** Number of five-minute intervals. */
  length: number;
  regions: Record<Region, Series>;
}
/** Five-minute interval numbers, from (inclusive) to (exclusive), on half-hour boundaries. */
export interface Span {
  from: number;
  to: number;
}

const WIND = FUELS.findIndex((f) => f.name === "Wind");
const SOLAR = FUELS.findIndex((f) => f.name === "Grid solar");
const HYDRO = FUELS.findIndex((f) => f.name === "Hydro");
const ROOFTOP = FUELS.findIndex((f) => f.name === "Rooftop solar");
export const BATTERY = FUELS.findIndex((f) => f.name === "Battery");

export function build(days: Day[]): Model {
  const join = (pick: (day: Day) => (number | null)[] | undefined, slots: number) => {
    const out = new Float64Array(days.length * slots).fill(NaN);
    days.forEach((day, d) => pick(day)?.forEach((v, n) => v !== null && (out[d * slots + n] = v)));
    return out;
  };
  const regions = {} as Record<Region, Series>;
  for (const r of REGIONS) {
    const price = join((d) => d.price[r], PER_DAY);
    const demand = join((d) => d.demand[r], PER_DAY);
    const halfDemand = halves(demand);
    const fuel = FUELS.map((f) => {
      const parts = f.groups.map((g) => join((d) => d.fuel[r][g], PER_DAY / HALF));
      return halfDemand.map((_, n) => {
        const known = parts.map((p) => p[n]!).filter((v) => !Number.isNaN(v));
        return known.reduce((a, b) => a + b, 0);
      });
    });
    regions[r] = {
      price,
      demand,
      flow: join((d) => d.flow[r], PER_DAY),
      halfPrice: halves(price),
      halfDemand,
      residual: halfDemand.map((v, n) => v - fuel[WIND]![n]! - fuel[SOLAR]![n]!),
      fuel,
      charging: join((d) => d.charging[r], PER_DAY / HALF).map((v) => Math.min(0, v || 0)),
      windAvailable: join((d) => d.weather[r].wind_available, PER_DAY / HALF),
      windUsed: join((d) => d.weather[r].wind_used, PER_DAY / HALF),
      solarAvailable: join((d) => d.weather[r].solar_available, PER_DAY / HALF),
      solarUsed: join((d) => d.weather[r].solar_used, PER_DAY / HALF),
      stored: join((d) => d.weather[r].stored, PER_DAY / HALF),
    };
  }
  return { start: nem(days[0]!.date), length: days.length * PER_DAY, regions };
}

function halves(values: Float64Array): Float64Array {
  const out = new Float64Array(values.length / HALF);
  for (let n = 0; n < out.length; n++) out[n] = mean(values.subarray(n * HALF, (n + 1) * HALF));
  return out;
}

export function mean(values: ArrayLike<number>): number {
  let [sum, count] = [0, 0];
  for (let n = 0; n < values.length; n++)
    if (!Number.isNaN(values[n]!)) {
      sum += values[n]!;
      count++;
    }
  return sum / count;
}

export const known = (values: Float64Array) => values.filter((v) => !Number.isNaN(v));
export const extent = (values: Float64Array): [number, number] =>
  values.reduce<[number, number]>(([low, high], v) => (Number.isNaN(v) ? [low, high] : [Math.min(low, v), Math.max(high, v)]), [Infinity, -Infinity]);

/** Linear interpolation between ranks. The input must be sorted. */
export function quantile(sorted: Float64Array, q: number): number {
  if (!sorted.length) return NaN;
  const at = q * (sorted.length - 1);
  const low = Math.floor(at);
  return sorted[low]! + (at - low) * ((sorted[low + 1] ?? sorted[low]!) - sorted[low]!);
}

export function summary(series: Series, { from, to }: Span, threshold: number) {
  const price = series.price.subarray(from, to);
  const demand = series.demand.subarray(from, to);
  const [low, high] = extent(price);
  const count = known(price).length;
  let [weighted, energy, below, above] = [0, 0, 0, 0];
  price.forEach((p, n) => {
    if (Number.isNaN(p)) return;
    if (p < 0) below++;
    if (p >= threshold) above++;
    if (!Number.isNaN(demand[n]!)) {
      weighted += p * demand[n]!;
      energy += demand[n]!;
    }
  });
  const share = shares(series, { from, to });
  return {
    average: mean(price),
    weighted: weighted / energy,
    low,
    high,
    below: below / count,
    spikeHours: above / 12,
    peakDemand: extent(demand)[1],
    renewable: share.filter((s) => ["Hydro", "Wind", "Grid solar", "Rooftop solar"].includes(s.name)).reduce((a, s) => a + s.share, 0),
  };
}

/**
 * Energy by fuel, its share of generation, and the price it met.
 *
 * The capture price is the average price weighted by a fuel's own output. Battery output was
 * generated earlier by something else, so it has a price but no share.
 */
export function shares(series: Series, { from, to }: Span) {
  const [a, b] = [from / HALF, to / HALF];
  const rows = FUELS.map((f, i) => {
    let [energy, priced, value] = [0, 0, 0];
    for (let n = a; n < b; n++) {
      const mw = series.fuel[i]![n]!;
      energy += mw / 2;
      if (!Number.isNaN(series.halfPrice[n]!)) {
        priced += mw / 2;
        value += (mw / 2) * series.halfPrice[n]!;
      }
    }
    return { name: f.name, colour: f.colour, energy, capture: value / priced };
  });
  const generated = rows.reduce((sum, r, i) => sum + (i === BATTERY ? 0 : r.energy), 0);
  return rows.map((r, i) => ({ ...r, share: i === BATTERY ? NaN : r.energy / generated })).filter((r) => r.energy >= 1);
}

/** The price that was met or exceeded for each share of the time, from 0% to 100%. */
export function duration(price: Float64Array, points = 200): number[] {
  const sorted = known(price).sort();
  return Array.from({ length: points + 1 }, (_, n) => quantile(sorted, 1 - n / points));
}

/** Spread of half-hourly values at each time of day. */
export function profile(values: Float64Array, { from, to }: Span) {
  const slots = PER_DAY / HALF;
  return Array.from({ length: slots }, (_, slot) => {
    const group: number[] = [];
    for (let n = from / HALF; n < to / HALF; n++) if (n % slots === slot && !Number.isNaN(values[n]!)) group.push(values[n]!);
    const sorted = Float64Array.from(group).sort();
    return { low: quantile(sorted, 0.1), middle: quantile(sorted, 0.5), high: quantile(sorted, 0.9) };
  });
}

/** Average price difference, a minus b, and the share of time it was more than $10 either way. */
export function spread(a: Float64Array, b: Float64Array) {
  const gap = a.map((v, n) => v - b[n]!);
  const all = known(gap);
  return { average: mean(all), apart: all.filter((v) => Math.abs(v) > 10).length / all.length };
}

/** Wind and solar that the weather allowed but that was not dispatched, in MWh. */
export function spill(series: Series, { from, to }: Span) {
  const total = { available: 0, wind: 0, solar: 0, belowZero: 0, all: 0, share: 0 };
  for (let n = from / HALF; n < to / HALF; n++) {
    const wind = Math.max(0, series.windAvailable[n]! - series.windUsed[n]!) / 2 || 0;
    const solar = Math.max(0, series.solarAvailable[n]! - series.solarUsed[n]!) / 2 || 0;
    total.available += ((series.windAvailable[n]! || 0) + (series.solarAvailable[n]! || 0)) / 2;
    total.wind += wind;
    total.solar += solar;
    if (series.halfPrice[n]! < 0) total.belowZero += wind + solar;
  }
  total.all = total.wind + total.solar;
  total.share = total.all / total.available;
  return total;
}

/** The dearest `hours` of a day less the cheapest `hours`, on hourly average prices. */
export function topBottom(price: Float64Array, hours: number): number {
  const hourly = Float64Array.from({ length: Math.floor(price.length / 12) }, (_, h) => mean(price.subarray(h * 12, (h + 1) * 12)));
  const sorted = known(hourly).sort();
  return mean(sorted.slice(-hours)) - mean(sorted.slice(0, hours));
}

const KINDS: Held[] = ["export", "import", "fixed", "closed"];
export interface Link {
  flow: Float64Array;
  export: Float64Array;
  import: Float64Array;
  /** 0 when the flow was free, otherwise 1 + the position in KINDS. */
  held: Uint8Array;
  /** First interval, number of intervals, kind and the constraint AEMO names. */
  runs: { from: number; count: number; kind: Held; by: string | null }[];
}
export type Network = Record<LinkId, Link>;

export function buildNetwork(days: NetworkDay[]): Network {
  const size = days.length * PER_DAY;
  const out = {} as Network;
  for (const { id } of LINKS) {
    const link: Link = { flow: new Float64Array(size).fill(NaN), export: new Float64Array(size).fill(NaN), import: new Float64Array(size).fill(NaN), held: new Uint8Array(size), runs: [] };
    days.forEach((day, d) => {
      const source = day.links[id];
      for (const name of ["flow", "export", "import"] as const) source[name].forEach((v, n) => v !== null && (link[name][d * PER_DAY + n] = v));
      for (const [first, count, kind, by] of source.held) {
        const from = d * PER_DAY + first;
        link.held.fill(1 + KINDS.indexOf(kind), from, from + count);
        link.runs.push({ from, count, kind, by });
      }
    });
    out[id] = link;
  }
  return out;
}
export const heldAt = (link: Link, n: number): Held | null => (link.held[n] ? KINDS[link.held[n]! - 1]! : null);

/** How a link was used, and what the prices at each end did, over a span. */
export function linkUse(link: Link, from: Float64Array, to: Float64Array, span: Span) {
  let [count, limited, closed, against, flows] = [0, 0, 0, 0, 0];
  const gaps: { free: number[]; limited: number[] } = { free: [], limited: [] };
  for (let n = span.from; n < span.to; n++) {
    const flow = link.flow[n]!;
    const gap = to[n]! - from[n]!;
    if (Number.isNaN(flow) || Number.isNaN(gap)) continue;
    count++;
    flows += flow;
    const kind = heldAt(link, n);
    if (kind === "closed") closed++;
    else if (kind) {
      limited++;
      gaps.limited.push(Math.abs(gap));
    } else gaps.free.push(Math.abs(gap));
    // Losses open a small gap even on a free link, so only a clear loss-making flow counts.
    if (Math.abs(flow) >= 10 && Math.sign(flow) * gap < -10) against++;
  }
  return { average: flows / count, limited: limited / count, closed: closed / count, against: against / count, gapFree: mean(gaps.free), gapLimited: mean(gaps.limited) };
}

/** The constraints AEMO names as setting a link's limit, by time at the limit. */
export function limitedBy(link: Link, span: Span) {
  const found = new Map<string, number>();
  for (const { from, count, kind, by } of link.runs) {
    const inside = Math.min(span.to, from + count) - Math.max(span.from, from);
    if (inside > 0 && by && kind !== "closed") found.set(by, (found.get(by) ?? 0) + inside);
  }
  return [...found].map(([name, intervals]) => ({ name, hours: intervals / 12 })).sort((a, b) => b.hours - a.hours);
}

/** What a region was doing during an event, against the median of the other days at the same time. */
export function departures(series: Series, { from, to }: Span) {
  const slots = PER_DAY / HALF;
  const [a, b] = [Math.floor(from / HALF), Math.ceil(to / HALF)];
  const halfFlow = (n: number) => -mean(series.flow.subarray(n * HALF, (n + 1) * HALF));
  const rows: { name: string; at: (n: number) => number; tightens: 1 | -1 }[] = [
    { name: "Grid demand", at: (n) => series.halfDemand[n]!, tightens: 1 },
    { name: "Wind", at: (n) => series.fuel[WIND]![n]!, tightens: -1 },
    { name: "Grid solar", at: (n) => series.fuel[SOLAR]![n]!, tightens: -1 },
    { name: "Rooftop solar", at: (n) => series.fuel[ROOFTOP]![n]!, tightens: -1 },
    { name: "Coal", at: (n) => series.fuel[0]![n]! + series.fuel[1]![n]!, tightens: -1 },
    { name: "Gas and other", at: (n) => series.fuel[2]![n]!, tightens: -1 },
    { name: "Hydro", at: (n) => series.fuel[HYDRO]![n]!, tightens: -1 },
    { name: "Batteries, net", at: (n) => series.fuel[BATTERY]![n]! + series.charging[n]!, tightens: -1 },
    { name: "Net import", at: halfFlow, tightens: -1 },
  ];
  return rows
    .map(({ name, at, tightens }) => {
      const during = mean(Array.from({ length: b - a }, (_, n) => at(a + n)));
      const others: number[] = [];
      for (let d = 0; d * slots < series.halfPrice.length; d++) {
        const shift = (d - Math.floor(a / slots)) * slots;
        if (shift === 0 || a + shift < 0 || b + shift > series.halfPrice.length) continue;
        others.push(mean(Array.from({ length: b - a }, (_, n) => at(a + shift + n))));
      }
      const usual = quantile(known(Float64Array.from(others)).sort(), 0.5);
      return { name, during, usual, change: during - usual, tightens };
    })
    .filter((r) => Math.max(Math.abs(r.during), Math.abs(r.usual)) >= 1);
}

/** Seven days of prices added up, as AEMO does to decide when to cap them. NaN until seven days are loaded. */
export function cumulative(price: Float64Array, window = 7 * PER_DAY): Float64Array {
  const out = new Float64Array(price.length).fill(NaN);
  let sum = 0;
  for (let n = 0; n < price.length; n++) {
    sum += price[n] || 0;
    if (n >= window) sum -= price[n - window] || 0;
    if (n >= window - 1) out[n] = sum;
  }
  return out;
}

/** Five-minute figures as CSV, credited to AEMO on the first line. */
export function csv(model: Model, regions: readonly Region[], span: Span, attribution: string): string {
  const cell = (v: number) => (Number.isNaN(v) ? "" : String(v));
  const lines = [`# ${attribution} NEM time (UTC+10).`, "interval_start,region,price_aud_per_mwh,grid_demand_mw,net_export_mw"];
  for (let n = span.from; n < span.to; n++) {
    const at = new Date(model.start + n * 5 * MINUTE).toISOString().slice(0, 16);
    for (const r of regions) lines.push([at, r, cell(model.regions[r].price[n]!), cell(model.regions[r].demand[n]!), cell(model.regions[r].flow[n]!)].join(","));
  }
  return `${lines.join("\n")}\n`;
}
