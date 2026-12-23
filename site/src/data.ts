export const REGIONS = ["NSW1", "QLD1", "SA1", "TAS1", "VIC1"] as const;
export type Region = (typeof REGIONS)[number];
export const REGION_NAMES: Record<Region, string> = {
  NSW1: "New South Wales",
  QLD1: "Queensland",
  SA1: "South Australia",
  TAS1: "Tasmania",
  VIC1: "Victoria",
};

/** Stacking order, bottom to top. Neighbours were checked for colour-blind separation. */
export const FUELS = [
  { name: "Brown coal", colour: "var(--fuel-brown)", groups: ["Brown coal"] },
  { name: "Black coal", colour: "var(--fuel-black)", groups: ["Black coal"] },
  { name: "Gas and other", colour: "var(--fuel-gas)", groups: ["Gas", "Liquid fuel", "Bioenergy", "Other"] },
  { name: "Hydro", colour: "var(--fuel-hydro)", groups: ["Hydro"] },
  { name: "Wind", colour: "var(--fuel-wind)", groups: ["Wind"] },
  { name: "Grid solar", colour: "var(--fuel-solar)", groups: ["Solar (grid-scale)"] },
  { name: "Battery", colour: "var(--fuel-battery)", groups: ["Battery"] },
  { name: "Rooftop solar", colour: "var(--fuel-rooftop)", groups: ["Rooftop solar"] },
] as const;

type Values = (number | null)[];
export interface Day {
  date: string;
  price: Record<Region, Values>;
  demand: Record<Region, Values>;
  fuel: Record<Region, Record<string, Values>>;
  charging: Record<Region, Values>;
}
export interface Spike {
  region: Region;
  start: string;
  end: string;
  minutes: number;
  peak: number;
  average: number;
}
export interface Run {
  date: string;
  status: string;
  passed: number;
  total: number;
  notes: string[];
  finished_at: string;
}
export interface Index {
  attribution: string;
  exported_at: string;
  days: string[];
  price_cap: number;
  spike_threshold: number;
  spikes: Spike[];
  runs: Run[];
}
export interface Market {
  index: Index;
  days: Day[];
}

async function json<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json() as Promise<T>;
}

export async function load(): Promise<Market> {
  const index = await json<Index>("./data/index.json");
  return { index, days: await Promise.all(index.days.map((d) => json<Day>(`./data/days/${d}.json`))) };
}

export const MINUTE = 60_000;
/** NEM time has no daylight saving, so it is carried as if it were UTC and shown unshifted. */
export const nem = (text: string) => Date.parse(text.length === 10 ? `${text}T00:00:00Z` : `${text}Z`);

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", ...options });
  return (time: number) => formatter.format(time);
};
export const clock = format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const weekday = format({ weekday: "short", day: "numeric" });
export const longDay = format({ weekday: "long", day: "numeric", month: "long" });
export const shortDay = format({ day: "numeric", month: "short" });

export const money = (value: number) =>
  `${value < 0 ? "−" : ""}$${Math.abs(value).toLocaleString("en-AU", { maximumFractionDigits: 0 })}`;
export const whole = (value: number) =>
  value.toLocaleString("en-AU", { maximumFractionDigits: 0 }).replace("-", "−");

export interface Point {
  /** End of the interval. */
  time: number;
  value: number | null;
}

/** Join one five-minute or half-hourly array per day into a single series. */
export function series(days: Day[], pick: (day: Day) => Values | undefined, minutes: number): Point[] {
  const slots = (24 * 60) / minutes;
  return days.flatMap((day) => {
    const values = pick(day);
    const midnight = nem(day.date);
    return Array.from({ length: slots }, (_, n) => ({
      time: midnight + (n + 1) * minutes * MINUTE,
      value: values?.[n] ?? null,
    }));
  });
}

export function mean(values: (number | null)[]): number | null {
  const known = values.filter((v): v is number => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
}

export function halfHourly(points: Point[]): Point[] {
  return Array.from({ length: points.length / 6 }, (_, n) => {
    const group = points.slice(n * 6, n * 6 + 6);
    return { time: group[5]!.time, value: mean(group.map((p) => p.value)) };
  });
}
