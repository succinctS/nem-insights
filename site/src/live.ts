import { FUELS, MINUTE, REGIONS, REGION_NAMES, dollars, nem, type Region } from "./data";

/** Five-minute intervals in the live file. */
export const SLOTS = 288;
type Values = (number | null)[];

/** One file, written by `nem export`. Arrays run oldest to newest and end at `latest`. */
export interface LiveFile {
  attribution: string;
  exported_at: string;
  latest: string;
  price_cap: number;
  spike_threshold: number;
  regions: Record<Region, { price: Values; demand: Values; flow: Values; charging: Values; fuel: Record<string, Values> }>;
}

export interface LiveRegion {
  /** Missing values are NaN. */
  price: Float64Array;
  demand: Float64Array;
  flow: Float64Array;
  /** Zero or negative. */
  charging: Float64Array;
  /** One array per entry in FUELS. */
  fuel: Float64Array[];
  /** The newest interval with metered output. -1 if there is none. */
  metered: number;
  /** The newest interval with a rooftop solar estimate of its own. Later ones repeat it. -1 if there is none. */
  rooftop: number;
}
export interface Live {
  /** End of the newest interval, in NEM time carried as UTC. */
  latest: number;
  exported: string;
  attribution: string;
  threshold: number;
  regions: Record<Region, LiveRegion>;
}

export const BATTERY = FUELS.findIndex((f) => f.name === "Battery");
export const ROOFTOP = FUELS.findIndex((f) => f.name === "Rooftop solar");
const RENEWABLE = new Set(["Hydro", "Wind", "Grid solar", "Rooftop solar"]);
/** AEMO's estimate is up to about an hour behind. Past an hour and a half it is too old to repeat. */
export const ROOFTOP_CARRY = 18;

const numbers = (values: Values | undefined) => Float64Array.from({ length: SLOTS }, (_, n) => values?.[n] ?? NaN);
const newest = (values: Float64Array) => {
  let n = values.length - 1;
  while (n >= 0 && Number.isNaN(values[n]!)) n--;
  return n;
};

export function parse(file: LiveFile): Live {
  const regions = {} as Record<Region, LiveRegion>;
  for (const r of REGIONS) {
    const source = file.regions[r];
    const fuel = FUELS.map((f) => {
      const parts = f.groups.map((g) => numbers(source.fuel[g]));
      return Float64Array.from({ length: SLOTS }, (_, n) => {
        const known = parts.map((p) => p[n]!).filter((v) => !Number.isNaN(v));
        return known.length ? known.reduce((a, b) => a + b) : NaN;
      });
    });
    const metered = Math.max(...fuel.filter((_, i) => i !== ROOFTOP).map(newest));
    const rooftop = newest(fuel[ROOFTOP]!);
    if (rooftop >= 0) fuel[ROOFTOP]!.fill(fuel[ROOFTOP]![rooftop]!, rooftop + 1, Math.min(SLOTS, rooftop + 1 + ROOFTOP_CARRY));
    regions[r] = { price: numbers(source.price), demand: numbers(source.demand), flow: numbers(source.flow), charging: numbers(source.charging), fuel, metered, rooftop };
  }
  return { latest: nem(file.latest), exported: file.exported_at, attribution: file.attribution, threshold: file.spike_threshold, regions };
}

/** End of interval n, in NEM time carried as UTC. */
export const endOf = (live: Live, n: number) => live.latest - (SLOTS - 1 - n) * 5 * MINUTE;

/**
 * Output by fuel at one interval, with each fuel's share of generation.
 * Battery output was generated earlier by something else, so it has no share.
 */
export function mix(region: LiveRegion, n: number) {
  const rows = FUELS.map((f, i) => ({ name: f.name, colour: f.colour, mw: region.fuel[i]![n] ?? NaN }));
  const generated = rows.reduce((sum, r, i) => sum + (i === BATTERY ? 0 : r.mw || 0), 0);
  return rows.map((r, i) => ({ ...r, share: i === BATTERY || !generated ? NaN : r.mw / generated }));
}

/** Share of generation from hydro, wind and solar. NaN when nothing is known. */
export const renewable = (region: LiveRegion, n: number) => {
  const rows = mix(region, n).filter((r) => !Number.isNaN(r.share));
  return rows.length ? rows.filter((r) => RENEWABLE.has(r.name)).reduce((sum, r) => sum + r.share, 0) : NaN;
};

/** The same shares in fewer parts, for the narrow bars: one coal, one solar. */
export function bar(region: LiveRegion, n: number) {
  const parts: { key: string; label: string; share: number }[] = [];
  for (const { name, share } of mix(region, n)) {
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

/** The page's headline: where power is dearest and cheapest at the newest interval. */
export function headline(live: Live): string {
  const now = REGIONS.map((r) => ({ name: REGION_NAMES[r], price: live.regions[r].price[SLOTS - 1]! })).sort((a, b) => a.price - b.price);
  const [low, high] = [now[0]!, now.at(-1)!];
  if (Math.round(low.price) === Math.round(high.price)) return `Power is ${dollars(low.price)} in every region`;
  return `Power is dearest in ${high.name} at\u00a0${dollars(high.price)} and cheapest in ${low.name} at\u00a0${dollars(low.price)}`;
}

/** Minutes since the newest interval ended. NEM time is ten hours ahead of UTC all year. */
export const age = (live: Live, now: number) => Math.max(0, Math.floor((now - (live.latest - 600 * MINUTE)) / MINUTE));
/** The load runs every 15 minutes and takes a few. Older than this means a load was missed. */
export const LATE = 30;
export function ago(minutes: number): string {
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} days ago`;
}
