import { MINUTE, REGIONS, type Region } from "./data";
import { HALF, type Model, type Span } from "./model";

export const VIEWS = ["market", "network", "prices", "renewables", "spikes", "batteries", "data"] as const;
export type View = (typeof VIEWS)[number];

/** Everything needed to show the same screen again. Kept after the # so a link can carry it. */
export interface Address {
  view: View;
  region: Region;
  span: Span;
  spike: string | null;
}

const STEP = 5 * MINUTE;
const stamp = (model: Model, n: number) => new Date(model.start + n * STEP).toISOString().slice(0, 16);

export function write({ view, region, span, spike }: Address, model: Model): string {
  const parts = [view, region, stamp(model, span.from), stamp(model, span.to)];
  if (view === "spikes" && spike) parts.push(spike);
  return `#${parts.join("/")}`;
}

/** Read an address, keeping the fallback for any part that is missing or makes no sense. */
export function read(hash: string, model: Model, fallback: Address): Address {
  const [view, region, from, to, spike] = decodeURIComponent(hash.replace(/^#/, "")).split("/");
  const at = (text?: string) => Math.round((Date.parse(`${text}:00Z`) - model.start) / STEP / HALF) * HALF;
  const span = { from: at(from), to: at(to) };
  const sound = span.from >= 0 && span.to <= model.length && span.to - span.from >= HALF;
  return {
    view: VIEWS.find((v) => v === view) ?? fallback.view,
    region: REGIONS.find((r) => r === region) ?? fallback.region,
    span: sound ? span : fallback.span,
    spike: spike || null,
  };
}
