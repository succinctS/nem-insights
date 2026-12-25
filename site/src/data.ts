export const REGIONS = ["NSW1", "QLD1", "SA1", "TAS1", "VIC1"] as const;
export type Region = (typeof REGIONS)[number];
export const REGION_NAMES: Record<Region, string> = {
  NSW1: "New South Wales",
  QLD1: "Queensland",
  SA1: "South Australia",
  TAS1: "Tasmania",
  VIC1: "Victoria",
};
export const code = (region: Region) => region.slice(0, -1);

/** Positive flow goes from the first region to the second. */
export const LINKS = [
  { id: "NSW1-QLD1", name: "QNI", from: "NSW1", to: "QLD1" },
  { id: "N-Q-MNSP1", name: "Terranora", from: "NSW1", to: "QLD1" },
  { id: "VIC1-NSW1", name: "VNI", from: "VIC1", to: "NSW1" },
  { id: "V-SA", name: "Heywood", from: "VIC1", to: "SA1" },
  { id: "V-S-MNSP1", name: "Murraylink", from: "VIC1", to: "SA1" },
  { id: "NSW1-SA1", name: "Project EnergyConnect", from: "NSW1", to: "SA1" },
  { id: "T-V-MNSP1", name: "Basslink", from: "TAS1", to: "VIC1" },
] as const satisfies readonly { id: string; name: string; from: Region; to: Region }[];
export type LinkId = (typeof LINKS)[number]["id"];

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

/** Price bands shared by the maps, the heat calendar and their keys. Red is dear, teal is below zero. */
export const BANDS: [number, string, string][] = [
  [-50, "Below −50", "--heat-0"],
  [0, "−50 to 0", "--heat-1"],
  [50, "0 to 50", "--heat-2"],
  [100, "50 to 100", "--heat-3"],
  [150, "100 to 150", "--heat-4"],
  [300, "150 to 300", "--heat-5"],
  [Infinity, "300 or more", "--heat-6"],
];
export const band = (price: number) => BANDS.findIndex(([below]) => price < below);

type Values = (number | null)[];
export interface Day {
  date: string;
  price: Record<Region, Values>;
  demand: Record<Region, Values>;
  flow: Record<Region, Values>;
  fuel: Record<Region, Record<string, Values>>;
  charging: Record<Region, Values>;
  weather: Record<Region, Record<"wind_available" | "wind_used" | "solar_available" | "solar_used" | "stored", Values>>;
}
export type Held = "export" | "import" | "fixed" | "closed";
export interface NetworkDay {
  date: string;
  links: Record<LinkId, { flow: Values; export: Values; import: Values; held: [number, number, Held, string | null][] }>;
}
export interface Daily {
  /** Day, region, service, average and highest price. */
  fcas: [string, Region, string, number, number][];
  /** Day, constraint, intervals bound, average marginal value. */
  constraints: [string, string, number, number][];
  /** For each day: sold MWh, bought MWh, sales, purchases, peak MW. */
  batteries: { name: string; region: Region; days: Record<string, [number, number, number, number, number]> }[];
}
export interface Spike {
  region: Region;
  start: string;
  end: string;
  minutes: number;
  peak: number;
  average: number;
  /** Name, fuel, and MW an hour before and at the start. */
  stations: [string, string, number, number][];
  /** Constraint, intervals bound, average marginal value. */
  constraints: [string, number, number][];
}
export interface Run {
  date: string;
  status: string;
  passed: number;
  total: number;
  notes: string[];
  finished_at: string;
}
/** One day's load: every check, and what each table was built from. */
export interface RunDetail {
  date: string;
  started_at: string;
  finished_at: string;
  checks: { name: string; severity: "error" | "warning"; passed: boolean; observed: string; expected: string }[];
  tables: { name: string; rows: number; sha256: string; inputs: { name: string; files: number; url: string | null }[] }[];
}
export interface Index {
  attribution: string;
  exported_at: string;
  days: string[];
  price_cap: number;
  cumulative_price_threshold: number | null;
  spike_threshold: number;
  spikes: Spike[];
  runs: Run[];
}

async function json<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json() as Promise<T>;
}

export async function load(): Promise<{ index: Index; days: Day[] }> {
  const index = await json<Index>("./data/index.json");
  return { index, days: await Promise.all(index.days.map((d) => json<Day>(`./data/days/${d}.json`))) };
}

export const loadRun = (day: string) => json<RunDetail>(`./data/runs/${day}.json`);
export const loadDaily = () => json<Daily>("./data/daily.json");
export const loadNetwork = (days: string[]) => Promise.all(days.map((d) => json<NetworkDay>(`./data/network/${d}.json`)));

const SMALL = new Set(["and", "of", "the"]);
const KEEP = new Set(["BESS", "NSW", "SA", "QLD", "PS", "II", "A", "B", "C"]);
/** AEMO's station names mix capitals and long forms. */
export const station = (name: string) =>
  name
    .replace(/\(BESS\)/i, "")
    .replace(/Battery Energy Storage System|Battery Storage System|Energy Storage System/i, "Battery")
    .replace(/ (Power Station|Connection)\b/i, "")
    .replace(/"/g, "")
    .trim()
    .split(/\s+/)
    .map((w) => (w === w.toUpperCase() && w.length > 1 && !KEEP.has(w) && !/\d/.test(w) ? (SMALL.has(w.toLowerCase()) ? w.toLowerCase() : w[0] + w.slice(1).toLowerCase()) : w))
    .join(" ");

export const MINUTE = 60_000;
/** NEM time has no daylight saving, so it is carried as if it were UTC and shown unshifted. */
export const nem = (text: string) => Date.parse(text.length === 10 ? `${text}T00:00:00Z` : `${text}Z`);

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", ...options });
  return (time: number) => formatter.format(time);
};
export const clock = format({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const weekday = format({ weekday: "short", day: "numeric" });
export const dayMonth = format({ day: "numeric", month: "short" });
export const fullDay = format({ weekday: "short", day: "numeric", month: "short" });

export const whole = (value: number) =>
  Number.isNaN(value) ? "–" : value.toLocaleString("en-AU", { maximumFractionDigits: 0 }).replace(/^-(?=0$)/, "").replace("-", "−");
export const dollars = (value: number, digits = 0) =>
  Number.isNaN(value)
    ? "–"
    : `${value < 0 && Math.abs(value) >= 0.5 * 10 ** -digits ? "−" : ""}$${Math.abs(value).toLocaleString("en-AU", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const percent = (value: number, digits = 0) => (Number.isNaN(value) ? "–" : `${(100 * value).toFixed(digits)}%`);
