import { scaleLinear, scaleSymlog } from "d3-scale";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MINUTE, clock, dayMonth, dollars, weekday } from "./data";
import type { Span } from "./model";

export type Scale = ((value: number) => number) & { invert: (pixel: number) => number };

export function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Changes when the light or dark theme does, for canvases that must be redrawn. */
export function useTheme() {
  const [theme, setTheme] = useState(0);
  useEffect(() => {
    const change = () => setTheme((n) => n + 1);
    const media = matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", change);
    const observer = new MutationObserver(change);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      media.removeEventListener("change", change);
      observer.disconnect();
    };
  }, []);
  return theme;
}

const PRICE_TICKS = [-1000, -300, -100, -30, 0, 30, 100, 300, 1000, 3000, 10_000, 20_000];

/**
 * A price axis. Prices run from -$1,000 to $23,200 but mostly sit near $100, so the default is
 * close to linear around zero and logarithmic further out. Every tick is labelled.
 */
export function priceScale(low: number, high: number, top: number, bottom: number, log: boolean) {
  const domain: [number, number] = [Math.min(0, low), Math.max(50, high)];
  const range = [bottom, top];
  if (!log) {
    const y = scaleLinear().domain(domain).range(range);
    return { y: y as Scale, ticks: y.ticks(5) };
  }
  const y = scaleSymlog().constant(40).domain([domain[0] * 1.15, domain[1] * 1.15]).range(range);
  const ticks: number[] = [0];
  // Zero comes first, then outwards, dropping any label that would touch the one before it.
  for (const side of [PRICE_TICKS.filter((t) => t > 0), PRICE_TICKS.filter((t) => t < 0).reverse()]) {
    let last = y(0);
    for (const tick of side)
      if (tick >= y.domain()[0]! && tick <= y.domain()[1]! && Math.abs(y(tick) - last) >= 17) {
        ticks.push(tick);
        last = y(tick);
      }
  }
  return { y: y as Scale, ticks };
}

export const priceTick = (value: number) => (Math.abs(value) >= 1000 ? `${dollars(value / 1000)}k` : dollars(value));

/** Labels and rules for a span of time, chosen to fit the width. */
export function timeTicks(start: number, { from, to }: Span, x: (index: number) => number) {
  const days = (to - from) / 288;
  const width = x(to) - x(from);
  const at = (index: number) => start + index * 5 * MINUTE;
  const ticks: { x: number; label: string; strong: boolean }[] = [];
  if (days <= 3) {
    const step = [1, 2, 3, 6, 12].find((h) => (h / (days * 24)) * width >= 46) ?? 12;
    for (let i = Math.ceil(from / 12 / step) * 12 * step; i <= to; i += step * 12) {
      const midnight = i % 288 === 0;
      ticks.push({ x: x(i), label: midnight ? weekday(at(i)) : clock(at(i)), strong: midnight });
    }
    return ticks;
  }
  const every = [1, 2, 4, 7].find((n) => (n / days) * width >= 62) ?? 7;
  for (let i = Math.ceil(from / 288) * 288; i < to; i += 288) {
    const label = Math.round((i - to) / 288) % every === 0 ? (days <= 10 ? weekday(at(i)) : dayMonth(at(i))) : "";
    ticks.push({ x: x(i), label, strong: days <= 10 || label !== "" });
  }
  return ticks;
}

/**
 * Path through values[from..to). When there are more points than pixels, each pixel keeps its
 * first, lowest, highest and last value, so no spike is lost.
 */
export function path(values: Float64Array, from: number, to: number, x: (index: number) => number, y: (value: number) => number, centre = 0.5) {
  let d = "";
  let pen = false;
  const add = (n: number) => {
    d += `${pen ? "L" : "M"}${x(n + centre).toFixed(1)},${y(values[n]!).toFixed(1)}`;
    pen = true;
  };
  const per = Math.max(1, Math.floor((to - from) / Math.max(1, x(to) - x(from))));
  for (let n = from; n < to; n += per) {
    let [low, high, first, last] = [-1, -1, -1, -1];
    for (let i = n; i < Math.min(to, n + per); i++) {
      if (Number.isNaN(values[i]!)) continue;
      if (first < 0) first = i;
      last = i;
      if (low < 0 || values[i]! < values[low]!) low = i;
      if (high < 0 || values[i]! > values[high]!) high = i;
    }
    if (first < 0) pen = false;
    else [...new Set([first, low, high, last])].sort((a, b) => a - b).forEach(add);
  }
  return d;
}

/** Close a line path down to a baseline, one piece per unbroken run. */
export function fillTo(line: string, base: number) {
  return line
    .split("M")
    .filter(Boolean)
    .map((piece) => {
      const points = piece.split("L");
      return `M${points[0]!.split(",")[0]},${base}L${piece}L${points.at(-1)!.split(",")[0]},${base}Z`;
    })
    .join("");
}

export function Panel({ title, note, tools, children, className = "", id }: { title: string; note?: ReactNode; tools?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section className={`panel ${className}`} id={id}>
      <header>
        <h3>{title}</h3>
        {tools}
        {note && <p>{note}</p>}
      </header>
      {children}
    </section>
  );
}

export function Choice<T extends string | number>({ label, value, onChange, options }: { label: string; value: T | null; onChange: (value: T) => void; options: readonly (readonly [T, string, string?])[] }) {
  return (
    <div className="choice" role="group" aria-label={label}>
      {options.map(([key, text, title]) => (
        <button key={key} type="button" aria-pressed={key === value} aria-label={title && `${text}, ${title}`} title={title} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** Horizontal rules and labels for a value axis. */
export function YAxis({ y, ticks, left, right, tick }: { y: (value: number) => number; ticks: number[]; left: number; right: number; tick: (value: number) => string }) {
  return ticks.map((value) => (
    <g key={value}>
      <line className={value === 0 ? "zero" : "rule"} x1={left} x2={right} y1={y(value)} y2={y(value)} />
      <text className="tick" x={left - 6} y={y(value)} dy="0.34em" textAnchor="end">
        {tick(value)}
      </text>
    </g>
  ));
}
