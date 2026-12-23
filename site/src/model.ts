import { FUELS, REGIONS, nem, type Day, type Region } from "./data";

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
