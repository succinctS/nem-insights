import { scaleLinear } from "d3-scale";
import { memo, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { setCursor, useCursor } from "./cursor";
import { FUELS, MINUTE, clock, dollars, fullDay, whole, type Region } from "./data";
import { BATTERY, HALF, extent, mean, type Model, type Series, type Span } from "./model";
import { YAxis, fillTo, path, priceScale, priceTick, timeTicks, useWidth } from "./plot";

const LEFT = 48;
const RIGHT = 10;
const GAP = 34;

interface Track {
  key: "price" | "demand" | "fuel" | "flow";
  title: string;
  top: number;
  bottom: number;
}

function layout(narrow: boolean) {
  const heights = narrow ? [210, 130, 230, 90] : [230, 130, 250, 90];
  const titles = ["Price, $/MWh", "Demand, MW", "Output by fuel, MW", "Net interconnector flow, MW"];
  const keys = ["price", "demand", "fuel", "flow"] as const;
  let top = 26;
  const tracks: Track[] = keys.map((key, n) => {
    const track = { key, title: titles[n]!, top, bottom: top + heights[n]! };
    top = track.bottom + GAP;
    return track;
  });
  return { tracks, height: top - GAP + 24 };
}

interface Props {
  model: Model;
  region: Region;
  span: Span;
  log: boolean;
  threshold: number;
}

/** Price, demand, fuel and flow on one time axis, with one cursor through all of them. */
export function Timeline(props: Props) {
  const [ref, width] = useWidth();
  const narrow = width < 620;
  const { span, model, region } = props;
  const { tracks, height } = layout(narrow);
  const x = scaleLinear().domain([span.from, span.to]).range([LEFT, width - RIGHT]);
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const index = Math.floor(x.invert(event.clientX - event.currentTarget.getBoundingClientRect().left));
    setCursor(Math.max(span.from, Math.min(span.to - 1, index)));
  };
  const cursor = useRef(span.to - 1);
  const key = (event: KeyboardEvent) => {
    if (event.key === "Escape") return setCursor(null);
    const by = { ArrowLeft: -1, ArrowRight: 1, PageUp: -12, PageDown: 12 }[event.key];
    if (!by) return;
    event.preventDefault();
    cursor.current = Math.max(span.from, Math.min(span.to - 1, cursor.current + by));
    setCursor(cursor.current);
  };
  return (
    <div className="timeline">
      <Readout {...props} series={model.regions[region]} tracks={tracks} />
      <div ref={ref} style={{ height }}>
        {width > 0 && (
          <svg
            width={width}
            height={height}
            role="img"
            aria-label="Price, demand, output by fuel and interconnector flow over time. Use the arrow keys to read values."
            tabIndex={0}
            onKeyDown={key}
            onPointerMove={point}
            onPointerDown={point}
            onPointerLeave={(e) => e.pointerType === "mouse" && setCursor(null)}
            onBlur={() => setCursor(null)}
          >
            <Tracks {...props} width={width} narrow={narrow} />
            <Cross x={x} span={span} top={tracks[0]!.top} bottom={tracks.at(-1)!.bottom} />
          </svg>
        )}
      </div>
    </div>
  );
}

function Cross({ x, span, top, bottom }: { x: (index: number) => number; span: Span; top: number; bottom: number }) {
  const at = useCursor();
  if (at === null || at < span.from || at >= span.to) return null;
  return <line className="cross" x1={x(at + 0.5)} x2={x(at + 0.5)} y1={top} y2={bottom} />;
}

const Tracks = memo(function Tracks({ model, region, span, log, threshold, width, narrow }: Props & { width: number; narrow: boolean }) {
  const { from, to } = span;
  const series = model.regions[region];
  const { tracks, height } = layout(narrow);
  const x = scaleLinear().domain([from, to]).range([LEFT, width - RIGHT]);
  const right = width - RIGHT;
  const [a, b] = [from / HALF, to / HALF];
  const xh = (half: number) => x(half * HALF);
  const [price, demand, fuel, flow] = tracks as [Track, Track, Track, Track];
  const ticks = timeTicks(model.start, span, x);

  const prices = series.price.subarray(from, to);
  const [low, high] = extent(prices);
  const p = priceScale(low, high, price.top, price.bottom, log);
  const line = path(series.price, from, to, x, p.y);
  const area = fillTo(line, p.y(0));
  const peak = from + prices.indexOf(high);
  const peakX = x(peak + 0.5);
  const showPeak = high >= threshold;

  const [dLow, dHigh] = extent(series.demand.subarray(from, to));
  const [rLow] = extent(series.residual.subarray(a, b));
  const d = scaleLinear().domain([Math.min(dLow, rLow, 0), dHigh]).nice(4).range([demand.bottom, demand.top]);

  const stack = new Float64Array(b - a);
  const stacks = FUELS.map((f, i) => {
    const base = stack.slice();
    for (let n = a; n < b; n++) stack[n - a]! += series.fuel[i]![n]!;
    return { ...f, base, top: stack.slice() };
  });
  const f = scaleLinear()
    .domain([Math.min(0, extent(series.charging.subarray(a, b))[0]), extent(stack)[1]])
    .range([fuel.bottom, fuel.top]);
  const ribbon = (tops: Float64Array, bases: Float64Array) => {
    let [up, down] = ["", ""];
    for (let n = 0; n < tops.length; n++) {
      up += `${n ? "L" : "M"}${xh(a + n + 0.5).toFixed(1)},${f(tops[n]!).toFixed(1)}`;
      down = `L${xh(a + n + 0.5).toFixed(1)},${f(bases[n]!).toFixed(1)}${down}`;
    }
    return `${up}${down}Z`;
  };

  const flows = extent(series.flow.subarray(from, to));
  const reach = Math.max(Math.abs(flows[0]), Math.abs(flows[1]), 1);
  const w = scaleLinear().domain([-reach, reach]).range([flow.bottom, flow.top]);
  const flowLine = path(series.flow, from, to, x, w);

  return (
    <>
      <defs>
        <clipPath id="above">
          <rect x={LEFT} y={price.top - 4} width={right - LEFT} height={p.y(0) - price.top + 4} />
        </clipPath>
        <clipPath id="under">
          <rect x={LEFT} y={p.y(0)} width={right - LEFT} height={price.bottom - p.y(0) + 4} />
        </clipPath>
        <clipPath id="export">
          <rect x={LEFT} y={flow.top} width={right - LEFT} height={w(0) - flow.top} />
        </clipPath>
        <clipPath id="import">
          <rect x={LEFT} y={w(0)} width={right - LEFT} height={flow.bottom - w(0)} />
        </clipPath>
      </defs>
      {tracks.map((t) => (
        <g key={t.key}>
          <text className="title" x={0} y={t.top - 11}>
            {t.title}
          </text>
          {ticks.map((tick) => tick.x > LEFT && <line key={tick.x} className={tick.strong ? "rule strong" : "rule"} x1={tick.x} x2={tick.x} y1={t.top} y2={t.bottom} />)}
        </g>
      ))}
      {ticks.map((tick) => (
        <text key={tick.x} className={tick.strong ? "tick day" : "tick"} x={Math.min(tick.x, width - 2)} y={height - 6} textAnchor={tick.x > width - 24 ? "end" : tick.x <= LEFT + 4 ? "start" : "middle"}>
          {tick.label}
        </text>
      ))}

      <YAxis y={p.y} ticks={p.ticks} left={LEFT} right={right} tick={priceTick} />
      <g clipPath="url(#above)">
        <path d={area} fill="var(--dear)" opacity={0.16} />
        <path d={line} className="series" stroke="var(--dear)" />
      </g>
      <g clipPath="url(#under)">
        <path d={area} fill="var(--cheap)" opacity={0.22} />
        <path d={line} className="series" stroke="var(--cheap)" />
      </g>
      {high >= threshold && <line className="limit" x1={LEFT} x2={right} y1={p.y(threshold)} y2={p.y(threshold)} />}
      {showPeak && (
        <text className="label" x={peakX > width * 0.6 ? peakX - 7 : peakX + 7} y={p.y(high)} dy="0.7em" textAnchor={peakX > width * 0.6 ? "end" : "start"}>
          {dollars(high)}
        </text>
      )}

      <YAxis y={d} ticks={d.ticks(4)} left={LEFT} right={right} tick={whole} />
      <path d={path(series.residual, a, b, xh, d)} className="series" stroke="var(--residual)" />
      <path d={path(series.demand, from, to, x, d)} className="series" stroke="var(--ink)" />
      <g className="key" transform={`translate(${right},${demand.top - 11})`}>
        <text textAnchor="end">
          <tspan fill="var(--ink)">━</tspan> Grid demand{"   "}
          <tspan fill="var(--residual)">━</tspan> {narrow ? "Residual" : "Residual, after wind and grid solar"}
        </text>
      </g>

      <YAxis y={f} ticks={f.ticks(5)} left={LEFT} right={right} tick={whole} />
      {stacks.map((s) => extent(series.fuel[FUELS.findIndex((q) => q.name === s.name)]!.subarray(a, b))[1] >= 1 && <path key={s.name} d={ribbon(s.top, s.base)} fill={s.colour} stroke="var(--panel)" strokeWidth={0.75} />)}
      <path d={ribbon(new Float64Array(b - a), series.charging.slice(a, b))} fill="var(--fuel-battery)" />

      <YAxis y={w} ticks={w.ticks(3)} left={LEFT} right={right} tick={whole} />
      <g clipPath="url(#export)">
        <path d={fillTo(flowLine, w(0))} fill="var(--export)" />
      </g>
      <g clipPath="url(#import)">
        <path d={fillTo(flowLine, w(0))} fill="var(--import)" />
      </g>
      <g className="key" transform={`translate(${right},${flow.top - 11})`}>
        <text textAnchor="end">
          <tspan fill="var(--export)">■</tspan> Export{"   "}
          <tspan fill="var(--import)">■</tspan> Import
        </text>
      </g>
    </>
  );
});

/** Values at the cursor, or averages over the window when there is none. */
function Readout({ model, span, series, tracks }: Props & { series: Series; tracks: Track[] }) {
  const at = useCursor();
  const live = at !== null && at >= span.from && at < span.to;
  const { from, to } = span;
  const half = live ? Math.floor(at / HALF) : 0;
  const five = (v: Float64Array) => (live ? v[at]! : mean(v.subarray(from, to)));
  const thirty = (v: Float64Array) => (live ? v[half]! : mean(v.subarray(from / HALF, to / HALF)));
  const time = (index: number) => model.start + index * 5 * MINUTE;
  const flow = five(series.flow);
  const price = five(series.price);
  return (
    <aside className="readout" aria-live="off">
      <p>{live ? `${fullDay(time(at))}, ${clock(time(at))} to ${clock(time(at + 1))}` : "Average over the period shown"}</p>
      <dl style={{ top: tracks[0]!.top }}>
        <Row label="Price" value={dollars(price, 2)} colour={price < 0 ? "var(--cheap)" : "var(--dear)"} />
      </dl>
      <dl style={{ top: tracks[1]!.top }}>
        <Row label="Grid demand" value={whole(five(series.demand))} colour="var(--ink)" />
        <Row label="Residual" value={whole(thirty(series.residual))} colour="var(--residual)" />
      </dl>
      <dl style={{ top: tracks[2]!.top }}>
        {FUELS.map((f, i) => ({ ...f, i }))
          .reverse()
          .filter(({ i }) => extent(series.fuel[i]!)[1] >= 1)
          .map(({ name, colour, i }) => (
            <Row key={name} label={name} value={whole(thirty(series.fuel[i]!))} colour={colour} />
          ))}
        {extent(series.fuel[BATTERY]!)[1] >= 1 && <Row label="Charging" value={whole(thirty(series.charging))} colour="var(--fuel-battery)" />}
      </dl>
      <dl style={{ top: tracks[3]!.top }}>
        <Row label={flow < 0 ? "Net import" : "Net export"} value={whole(Math.abs(flow))} colour={flow < 0 ? "var(--import)" : "var(--export)"} />
      </dl>
    </aside>
  );
}

function Row({ label, value, colour }: { label: string; value: string; colour: string }) {
  return (
    <div>
      <dt>
        <i style={{ background: colour }} />
        {label}
      </dt>
      <dd>{value}</dd>
    </div>
  );
}

/** The whole period in miniature. Drag the window, or its edges, to choose what the charts show. */
export function Navigator({ model, region, span, onChange }: { model: Model; region: Region; span: Span; onChange: (span: Span) => void }) {
  const [ref, width] = useWidth();
  const drag = useRef<{ x: number; span: Span; part: "from" | "to" | "all" } | null>(null);
  const height = 58;
  const x = scaleLinear().domain([0, model.length]).range([0, width]);
  const snap = (v: number) => Math.round(v / HALF) * HALF;
  const least = 144;
  const down = (event: PointerEvent<SVGSVGElement>) => {
    const px = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const reach = event.pointerType === "mouse" ? 7 : 18;
    const [left, right] = [Math.abs(px - x(span.from)), Math.abs(px - x(span.to))];
    let now = span;
    let part: "from" | "to" | "all" = "all";
    if (Math.min(left, right) <= reach) part = left < right ? "from" : "to";
    else if (px < x(span.from) || px > x(span.to)) {
      const size = span.to - span.from;
      const from = Math.max(0, Math.min(model.length - size, snap(x.invert(px) - size / 2)));
      now = { from, to: from + size };
      onChange(now);
    }
    drag.current = { x: px, span: now, part };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<SVGSVGElement>) => {
    if (!drag.current) return;
    const { x: start, span: was, part } = drag.current;
    const by = x.invert(event.clientX - event.currentTarget.getBoundingClientRect().left) - x.invert(start);
    if (part === "from") onChange({ from: Math.max(0, Math.min(was.to - least, snap(was.from + by))), to: was.to });
    else if (part === "to") onChange({ from: was.from, to: Math.min(model.length, Math.max(was.from + least, snap(was.to + by))) });
    else {
      const size = was.to - was.from;
      const from = Math.max(0, Math.min(model.length - size, snap(was.from + by)));
      onChange({ from, to: from + size });
    }
  };
  const key = (event: KeyboardEvent) => {
    const by = { ArrowLeft: -288, ArrowRight: 288 }[event.key];
    if (!by) return;
    event.preventDefault();
    const size = span.to - span.from;
    const from = Math.max(0, Math.min(model.length - size, span.from + by));
    onChange({ from, to: from + size });
  };
  return (
    <div className="navigator" ref={ref}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          tabIndex={0}
          role="slider"
          aria-label="Period shown. Arrow keys move it by a day."
          aria-valuemin={0}
          aria-valuemax={model.length / 288}
          aria-valuenow={span.from / 288}
          aria-valuetext={`${fullDay(model.start + span.from * 5 * MINUTE)} to ${fullDay(model.start + (span.to - 1) * 5 * MINUTE)}`}
          onKeyDown={key}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
        >
          <Overview model={model} region={region} width={width} height={height} />
          <rect className="veil" x={0} y={0} width={x(span.from)} height={height - 16} />
          <rect className="veil" x={x(span.to)} y={0} width={width - x(span.to)} height={height - 16} />
          <rect className="window" x={x(span.from) + 0.5} y={0.5} width={Math.max(2, x(span.to) - x(span.from) - 1)} height={height - 17} />
          {[span.from, span.to].map((v, n) => (
            <rect key={n} className="grip" x={x(v) - (n ? 5 : 0)} y={(height - 16) / 2 - 9} width={5} height={18} />
          ))}
        </svg>
      )}
    </div>
  );
}

const Overview = memo(function Overview({ model, region, width, height }: { model: Model; region: Region; width: number; height: number }) {
  const { price } = model.regions[region];
  const x = scaleLinear().domain([0, model.length]).range([0, width]);
  const { y } = priceScale(...extent(price), 3, height - 19, true);
  const line = path(price, 0, model.length, x, y);
  return (
    <>
      <path d={fillTo(line, y(0))} fill="var(--soft)" opacity={0.25} />
      <path d={line} fill="none" stroke="var(--soft)" strokeWidth={1} />
      {timeTicks(model.start, { from: 0, to: model.length }, x).map((t) => (
        <text key={t.x} className="tick" x={t.x + 3} y={height - 3}>
          {t.x < width - 40 && t.label}
        </text>
      ))}
    </>
  );
});
