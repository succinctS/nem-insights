import { scaleLinear } from "d3-scale";
import { area, line, stack } from "d3-shape";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { MINUTE, REGIONS, REGION_NAMES, clock, money, nem, weekday, whole, type Point, type Region } from "./data";

const DAY = 24 * 60 * MINUTE;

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

function timeTicks(start: number, end: number, width: number) {
  const days = Math.round((end - start) / DAY);
  if (days <= 1) {
    const step = width < 480 ? 6 : 3;
    return Array.from({ length: 24 / step + 1 }, (_, n) => {
      const time = start + n * step * 60 * MINUTE;
      return { time, label: n === 24 / step ? "24:00" : clock(time), centre: time };
    });
  }
  return Array.from({ length: days }, (_, n) => {
    const time = start + n * DAY;
    const label = width / days < 58 ? weekday(time).split(" ")[0]!.replace(",", "") : weekday(time);
    return { time, label, centre: time + DAY / 2 };
  });
}

export interface Row {
  label: string;
  value: string;
  colour?: string;
}

interface FrameProps {
  label: string;
  height: number;
  times: number[];
  domain: [number, number];
  tick: (value: number) => string;
  rows: (index: number) => Row[];
  children: (x: (time: number) => number, y: (value: number) => number, width: number) => ReactNode;
  reference?: { value: number; label: string };
}

const LEFT = 62;
const RIGHT = 8;
const TOP = 14;
const BOTTOM = 28;

/** Axes, crosshair, tooltip and keyboard control, shared by every time chart. */
export function Frame({ label, height, times, domain, tick, rows, children, reference }: FrameProps) {
  const [ref, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const step = times[1]! - times[0]!;
  const start = times[0]! - step;
  const end = times.at(-1)!;
  const x = scaleLinear().domain([start, end]).range([LEFT, width - RIGHT]);
  const y = scaleLinear().domain(domain).range([height - BOTTOM, TOP]);
  const ticks = timeTicks(start, end, width);
  const move = useCallback(
    (clientX: number, box: DOMRect) => {
      const time = x.invert(clientX - box.left);
      setAt(Math.max(0, Math.min(times.length - 1, Math.round((time - start) / step) - 1)));
    },
    [x, start, step, times.length],
  );
  const key = (event: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, PageUp: -12, PageDown: 12 }[event.key];
    if (event.key === "Escape") setAt(null);
    if (!by) return;
    event.preventDefault();
    setAt((now) => Math.max(0, Math.min(times.length - 1, (now ?? 0) + by)));
  };
  const index = at === null ? null : Math.min(at, times.length - 1);
  const px = index === null ? 0 : x(times[index]!);
  return (
    <div className="frame" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={label}
          tabIndex={0}
          onKeyDown={key}
          onBlur={() => setAt(null)}
          onPointerMove={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())}
          onPointerDown={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())}
          onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}
        >
          {y.ticks(5).map((value) => (
            <g key={value}>
              <line className={value === 0 ? "zero" : "grid"} x1={LEFT} x2={width - RIGHT} y1={y(value)} y2={y(value)} />
              <text className="tick" x={LEFT - 8} y={y(value)} dy="0.35em" textAnchor="end">
                {tick(value)}
              </text>
            </g>
          ))}
          {ticks.map(({ time, label: text, centre }, n) => (
            <g key={time}>
              {time !== centre && n > 0 && <line className="grid" x1={x(time)} x2={x(time)} y1={TOP} y2={height - BOTTOM} />}
              <text
                className="tick"
                x={x(centre)}
                y={height - 8}
                textAnchor={time !== centre ? "middle" : n === ticks.length - 1 ? "end" : n === 0 ? "start" : "middle"}
              >
                {text}
              </text>
            </g>
          ))}
          {reference && reference.value <= domain[1] && domain[1] <= 6 * reference.value && (
            <line className="reference" x1={LEFT} x2={width - RIGHT} y1={y(reference.value)} y2={y(reference.value)} />
          )}
          {children(x, y, width)}
          {reference && reference.value <= domain[1] && domain[1] <= 6 * reference.value && (
            <text className="note" x={LEFT + 6} y={y(reference.value) - 6}>
              {reference.label}
            </text>
          )}
          {index !== null && <line className="cross" x1={px} x2={px} y1={TOP} y2={height - BOTTOM} />}
        </svg>
      )}
      {index !== null && (
        <Tip x={px} width={width} title={`${weekday(times[index]! - step)}, ${clock(times[index]! - step)} to ${clock(times[index]!)}`} rows={rows(index)} />
      )}
    </div>
  );
}

export function Tip({ x, width, title, rows, top = 6 }: { x: number; width: number; title: string; rows: Row[]; top?: number }) {
  const left = x > width / 2;
  return (
    <div className="tip" role="status" style={{ top, ...(left ? { right: width - x + 10 } : { left: x + 10 }) }}>
      <p>{title}</p>
      {rows.map((row) => (
        <div key={row.label}>
          {row.colour && <i style={{ background: row.colour }} />}
          <strong>{row.value}</strong> <span>{row.label}</span>
        </div>
      ))}
    </div>
  );
}

export function LineChart(props: {
  label: string;
  name: string;
  unit: string;
  points: Point[];
  colour: string;
  height: number;
  domain: [number, number];
  tick: (value: number) => string;
  reference?: { value: number; label: string };
  peak?: (value: number) => string;
  /** Draw values above the domain along its top edge. Labels and tooltips keep the true value. */
  clip?: boolean;
  overlay?: FrameProps["children"];
  extra?: (index: number) => Row[];
}) {
  const { points, colour, domain, peak } = props;
  let top = -1;
  points.forEach((p, n) => {
    if (p.value !== null && (top < 0 || p.value > points[top]!.value!)) top = n;
  });
  return (
    <Frame
      label={props.label}
      height={props.height}
      times={points.map((p) => p.time)}
      domain={domain}
      tick={props.tick}
      reference={props.reference}
      rows={(n) => {
        const value = points[n]!.value;
        return [{ label: props.name, value: value === null ? "No data" : `${props.tick(value)}${props.unit}`, colour }, ...(props.extra?.(n) ?? [])];
      }}
    >
      {(x, y, width) => {
        const at = (value: number) => y(props.clip ? Math.min(value, domain[1]) : value);
        const path = line<Point>()
          .defined((p) => p.value !== null)
          .x((p) => x(p.time))
          .y((p) => at(p.value!));
        const best = points[top];
        const cx = best ? x(best.time) : 0;
        return (
          <>
            {props.overlay?.(x, y, width)}
            <path d={path(points) ?? ""} fill="none" stroke={colour} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {peak && best && (
              <>
                <circle cx={cx} cy={at(best.value!)} r={4} fill={colour} stroke="var(--surface)" strokeWidth={2} />
                <text className="mark" x={cx > width / 2 ? cx - 10 : cx + 10} y={at(best.value!)} dy="0.35em" textAnchor={cx > width / 2 ? "end" : "start"}>
                  {peak(best.value!)}
                </text>
              </>
            )}
          </>
        );
      }}
    </Frame>
  );
}

export interface Layer {
  name: string;
  colour: string;
  values: number[];
}

/** Stacked output above zero and battery charging below it. */
export function StackChart({ label, times, layers, charging, height }: { label: string; times: number[]; layers: Layer[]; charging: number[]; height: number }) {
  const rows = times.map((_, n) => Object.fromEntries(layers.map((l) => [l.name, l.values[n]!])));
  const stacked = stack<Record<string, number>>().keys(layers.map((l) => l.name))(rows);
  const top = Math.max(...(stacked.at(-1)?.map((d) => d[1]) ?? [1]));
  const domain = scaleLinear().domain([Math.min(0, ...charging), top]).nice(5).domain() as [number, number];
  return (
    <Frame
      label={label}
      height={height}
      times={times}
      domain={domain}
      tick={whole}
      rows={(n) => [
        ...[...layers]
          .reverse()
          .filter((l) => l.values[n]! >= 1)
          .map((l) => ({ label: l.name, value: `${whole(l.values[n]!)} MW`, colour: l.colour })),
        ...(charging[n]! <= -1 ? [{ label: "Battery charging", value: `${whole(-charging[n]!)} MW`, colour: "var(--fuel-battery)" }] : []),
      ]}
    >
      {(x, y) => (
        <>
          {stacked.map((points, n) => (
            <path
              key={layers[n]!.name}
              fill={layers[n]!.colour}
              stroke="var(--surface)"
              strokeWidth={1}
              d={
                area<(typeof points)[number]>()
                  .x((_, i) => x(times[i]!))
                  .y0((d) => y(d[0]))
                  .y1((d) => y(d[1]))(points) ?? ""
              }
            />
          ))}
          <path
            fill="var(--fuel-battery)"
            d={
              area<number>()
                .x((_, i) => x(times[i]!))
                .y0(y(0))
                .y1((v) => y(v))(charging) ?? ""
            }
          />
        </>
      )}
    </Frame>
  );
}

export const PRICE_BANDS = [
  { below: 0, label: "Below $0", colour: "var(--heat-neg)" },
  { below: 50, label: "$0 to 50", colour: "var(--heat-1)" },
  { below: 100, label: "$50 to 100", colour: "var(--heat-2)" },
  { below: 150, label: "$100 to 150", colour: "var(--heat-3)" },
  { below: 300, label: "$150 to 300", colour: "var(--heat-4)" },
  { below: Infinity, label: "$300 or more", colour: "var(--heat-5)" },
];
const band = (price: number) => PRICE_BANDS.find((b) => price < b.below)!.colour;

/** The week's prices as one row of half-hour cells per region. */
export function HeatStrip({ rows, selected, onSelect }: { rows: Record<Region, Point[]>; selected: Region; onSelect: (region: Region) => void }) {
  const [ref, width] = useWidth();
  const [at, setAt] = useState<{ region: Region; index: number } | null>(null);
  const points = rows[REGIONS[0]];
  const start = points[0]!.time - 30 * MINUTE;
  const narrow = width < 620;
  const left = narrow ? 0 : 148;
  const [band_h, gap] = narrow ? [34, 26] : [44, 4];
  const row = band_h + gap;
  const height = REGIONS.length * row + 24;
  const cell = (width - left) / points.length;
  const pointer = (clientX: number, clientY: number, box: DOMRect) => {
    const index = Math.floor((clientX - box.left - left) / cell);
    const region = REGIONS[Math.floor((clientY - box.top) / row)];
    setAt(region && index >= 0 && index < points.length ? { region, index } : null);
  };
  const point = at && rows[at.region][at.index];
  return (
    <div className="heat" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label="Heat map of half-hourly average price in each region"
          onPointerMove={(e) => pointer(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())}
          onPointerDown={(e) => pointer(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())}
          onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}
          onClick={() => at && onSelect(at.region)}
        >
          {REGIONS.map((region, r) => {
            const y = r * row + (narrow ? gap - 6 : 0);
            return (
              <g key={region}>
                <text className={region === selected ? "name on" : "name"} x={0} y={narrow ? y - 6 : y + band_h / 2} dy={narrow ? 0 : "0.35em"}>
                  {REGION_NAMES[region]}
                </text>
                {rows[region].map((p, n) => p.value !== null && <rect key={p.time} x={left + n * cell} y={y} width={cell + 0.5} height={band_h} fill={band(p.value)} shapeRendering="crispEdges" />)}
              </g>
            );
          })}
          {timeTicks(start, points.at(-1)!.time, width - left).map((t, n) => (
            <g key={t.time}>
              {n > 0 &&
                t.time !== t.centre &&
                REGIONS.map((region, r) => {
                  const cut = left + ((t.time - start) / (30 * MINUTE)) * cell;
                  const y = r * row + (narrow ? gap - 6 : 0);
                  return <line key={region} className="cut" x1={cut} x2={cut} y1={y} y2={y + band_h} />;
                })}
              <text className="tick" x={left + ((t.centre - start) / (30 * MINUTE)) * cell} y={height - 6} textAnchor="middle">
                {t.label}
              </text>
            </g>
          ))}
        </svg>
      )}
      {at && point && point.value !== null && (
        <Tip
          x={left + (at.index + 0.5) * cell}
          width={width}
          top={REGIONS.indexOf(at.region) * row + row}
          title={`${weekday(point.time - 30 * MINUTE)}, ${clock(point.time - 30 * MINUTE)} to ${clock(point.time)}`}
          rows={[{ label: `${REGION_NAMES[at.region]} average, per MWh`, value: money(point.value) }]}
        />
      )}
    </div>
  );
}

export const spikeWhen = (start: string, end: string) => `${weekday(nem(start))}, ${clock(nem(start))} to ${clock(nem(end))}`;
