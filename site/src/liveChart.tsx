import { scaleLinear } from "d3-scale";
import { memo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { FUELS, REGION_NAMES, clock, dollars, fullDay, weekday, whole, type Region } from "./data";
import { LAST, ROOFTOP, SLOTS, endOf, snap, step, usual, type Live, type Output } from "./live";
import { extent } from "./model";
import { YAxis, fillTo, path, priceScale, priceTick, useWidth } from "./plot";

const LEFT = 54;
const RIGHT = 10;

/** Linear on an ordinary day. A spike or a deep negative price switches to the compressed scale. */
const compressed = (low: number, high: number) => high > 600 || low < -300;

export function sharedPriceScale(all: Float64Array[], top: number, bottom: number) {
  const ends = all.map(extent);
  const low = Math.min(...ends.map((e) => e[0]));
  const high = Math.max(...ends.map((e) => e[1]));
  return priceScale(low, high, top, bottom, compressed(low, high));
}

/** Hour marks. Labels name the day at midnight. */
export function hours(live: Live, width: number) {
  const spacing = (width / live.length) * 12;
  const every = [1, 2, 3, 6, 12].find((h) => h * spacing >= 44) ?? 24;
  const ticks: { n: number; label: string; midnight: boolean }[] = [];
  for (let n = 0; n < live.length; n++) {
    const time = new Date(endOf(live, n));
    if (time.getUTCMinutes() || time.getUTCHours() % every) continue;
    const midnight = time.getUTCHours() === 0;
    // The last label is moved in from the edge, so it needs the room of two.
    if ((live.length - n - 1) * (width / live.length) < 24 && ticks.length && (n + 1 - ticks.at(-1)!.n) * (width / live.length) < 66) continue;
    ticks.push({ n: n + 1, label: midnight ? weekday(+time) : clock(+time), midnight });
  }
  return ticks;
}

/** Output by fuel as layers, from the bottom up, and which intervals have readings. */
export function layers(output: Output) {
  // A fuel with no reading inside the known range counts as zero.
  const known = Array.from({ length: SLOTS }, (_, n) => output.fuel.some((fuel, i) => i !== ROOFTOP && !Number.isNaN(fuel[n]!)));
  const sum = new Float64Array(SLOTS);
  const stack = FUELS.map((fuel, i) => {
    const base = sum.slice();
    for (let n = 0; n < SLOTS; n++) sum[n]! += output.fuel[i]![n]! || 0;
    return { ...fuel, base, top: sum.slice(), used: output.fuel[i]!.some((v) => v >= 1) };
  });
  return { known, stack, total: sum };
}

/** An area between two lines, in one piece for each unbroken run of readings. */
export function ribbon(top: Float64Array, base: Float64Array, known: boolean[], x: (n: number) => number, y: (value: number) => number, from = 0, to = SLOTS) {
  let d = "";
  for (let n = from; n < to; n++) {
    if (!known[n]) continue;
    let end = n;
    while (end < to && known[end]) end++;
    const at = (values: Float64Array, i: number) => y(values[i]!).toFixed(1);
    let [up, down] = ["", ""];
    for (let i = n; i < end; i++) {
      up += `L${x(i).toFixed(1)},${at(top, i)}L${x(i + 1).toFixed(1)},${at(top, i)}`;
      down = `L${x(i + 1).toFixed(1)},${at(base, i)}L${x(i).toFixed(1)},${at(base, i)}${down}`;
    }
    d += `M${up.slice(1)}${down}Z`;
    n = end;
  }
  return d;
}

/**
 * A name for each fuel, in the middle of its layer where that is thickest over the length of the
 * word. A line drawn over the layers can be given to keep clear of. A thin layer goes unnamed.
 */
export function fuelNames({ stack, known }: ReturnType<typeof layers>, x: (n: number) => number, y: (value: number) => number, line?: Float64Array) {
  const fit = (label: string, base: Float64Array, top: Float64Array) => {
    const reach = Math.ceil((label.length * 7.2 + 8) / (x(1) - x(0)) / 2);
    let [spot, room, middle] = [-1, 0, 0];
    for (let n = reach; n < SLOTS - reach; n++) {
      if (!known[n]) continue;
      let [floor, ceiling, under, over] = [Infinity, -Infinity, Infinity, -Infinity];
      for (let k = n - reach; k <= n + reach; k++) {
        floor = Math.min(floor, y(base[k]!));
        ceiling = Math.max(ceiling, y(top[k]!));
        if (line) [under, over] = [Math.min(under, y(line[k]!)), Math.max(over, y(line[k]!))];
      }
      const crossed = over > ceiling && under < floor;
      for (const [from, to] of crossed ? [[ceiling, under - 1] as const, [over + 1, floor] as const] : [[ceiling, floor] as const]) if (to - from > room) [spot, room, middle] = [n, to - from, (from + to) / 2];
    }
    return room < 13 ? null : { label, x: x(spot + 0.5), y: middle };
  };
  return stack.flatMap(({ name, base, top }) => {
    for (const label of SHORTER[name] ?? [name]) {
      const place = fit(label, base, top);
      if (place) return [{ name, ...place }];
    }
    return [];
  });
}
/** What to call a fuel on a chart, longest first. */
const SHORTER: Record<string, string[]> = { "Gas and other": ["Gas"], "Rooftop solar": ["Rooftop solar", "Rooftop"], "Black coal": ["Black coal", "Coal"], "Brown coal": ["Brown coal", "Coal"] };
export const FuelNames = ({ names }: { names: ReturnType<typeof fuelNames> }) =>
  names.map((f) => (
    <text key={f.name} className="fuel-name" x={f.x} y={f.y} dy="0.35em" textAnchor="middle" fill={ON[f.name] ?? "#000"}>
      {f.label}
    </text>
  ));
/** Text colours for the layers that black cannot be read on in both themes. */
const ON: Record<string, string> = { "Brown coal": "var(--on-dark-fuel)", "Black coal": "var(--on-dark-fuel)", Wind: "var(--on-wind)" };

/** What a step is called when it is read out. */
export const spoken = (live: Live, n: number) => `${fullDay(endOf(live, n))} ${clock(endOf(live, n))}${n === LAST ? ", the newest" : n > LAST ? ", forecast" : ""}`;

/** Where a key takes the time, or null for a key that does nothing. */
export const move = (live: Live, n: number, key: string) => {
  const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -12, PageUp: 12 }[key];
  return by ? step(live, n, by) : key === "Home" ? 0 : key === "End" ? live.length - 1 : key === "Escape" ? LAST : null;
};

interface Props {
  live: Live;
  region: Region;
  n: number;
  /** The step under the pointer, which only the table beside the chart follows. */
  peek: number | null;
  onPeek: (n: number | null) => void;
  onTime: (n: number) => void;
}

/** Price, demand and output by fuel on one time axis, with one cursor through all of them. */
export const LiveChart = memo(function LiveChart({ live, region, n, peek, onPeek, onTime }: Props) {
  const [ref, width] = useWidth();
  const [pressed, setPressed] = useState(false);
  const x = scaleLinear().domain([0, live.length]).range([LEFT, width - RIGHT]);
  const find = (event: PointerEvent<SVGSVGElement>) => snap(live, Math.floor(x.invert(event.clientX - event.currentTarget.getBoundingClientRect().left)));
  const key = (event: KeyboardEvent) => {
    const to = move(live, n, event.key);
    if (to === null) return;
    event.preventDefault();
    onTime(to);
  };
  const cursor = (at: number, name: string) => <line className={name} x1={x(at + 0.5)} x2={x(at + 0.5)} y1={PRICE.top} y2={FUEL.bottom} />;
  return (
    <div ref={ref} className="live-chart" style={{ height: HEIGHT }}>
      {width > LEFT + RIGHT && (
        <svg
          width={width}
          height={HEIGHT}
          role="slider"
          tabIndex={0}
          aria-label={`Price, demand and output by fuel in ${REGION_NAMES[region]}. Arrow keys move the time shown on the whole page.`}
          aria-valuemin={0}
          aria-valuemax={live.length - 1}
          aria-valuenow={n}
          aria-valuetext={spoken(live, n)}
          onKeyDown={key}
          onPointerMove={(e) => (pressed ? onTime(find(e)) : e.pointerType === "mouse" && onPeek(find(e)))}
          onPointerDown={(e) => {
            setPressed(true);
            onTime(find(e));
          }}
          onPointerUp={() => setPressed(false)}
          onPointerCancel={() => setPressed(false)}
          onPointerLeave={() => {
            setPressed(false);
            onPeek(null);
          }}
        >
          <Tracks live={live} region={region} width={width} />
          {peek !== null && peek !== n && cursor(peek, "cross faint")}
          {cursor(n, "cross")}
          {live.length > SLOTS && (
            <text className="tick halo" x={(x(SLOTS) + width - RIGHT) / 2} y={(FUEL.top + FUEL.bottom) / 2} textAnchor="middle">
              {width - RIGHT - x(SLOTS) > 230 ? "This forecast has no output by fuel" : "No forecast"}
            </text>
          )}
        </svg>
      )}
    </div>
  );
});

const PRICE = { top: 26, bottom: 196 };
const DEMAND = { top: 240, bottom: 346 };
const FUEL = { top: 390, bottom: 616 };
const HEIGHT = 642;

const Tracks = memo(function Tracks({ live, region: name, width }: { live: Live; region: Region; width: number }) {
  const region = live.regions[name];
  const right = width - RIGHT;
  const { length } = live;
  const x = scaleLinear().domain([0, length]).range([LEFT, right]);
  const ticks = hours(live, right - LEFT);
  const now = x(SLOTS);

  const [low, high] = extent(region.price);
  const p = priceScale(low, high, PRICE.top, PRICE.bottom, compressed(low, high));
  const zero = p.y(0);
  const line = path(region.price, 0, SLOTS, x, p.y);
  const later = path(region.price, LAST, length, x, p.y);
  const peak = region.price.indexOf(high);
  // A forecast price holds for half an hour, which is named by its end.
  const spot = snap(live, peak);

  /** The usual range as an area, one step for each half hour. */
  const band = (what: "price" | "demand", y: (value: number) => number, floor: number, ceiling: number) => {
    let [up, down] = ["", ""];
    for (let n = 0; n < length; n++) {
      const range = usual(live, name, what, n);
      if (!range) return "";
      const edge = (value: number) => y(Math.max(floor, Math.min(ceiling, value))).toFixed(1);
      up += `L${x(n + 0.5).toFixed(1)},${edge(range[2])}`;
      down = `L${x(n + 0.5).toFixed(1)},${edge(range[0])}${down}`;
    }
    return `M${up.slice(1)}${down}Z`;
  };

  const [least, most] = extent(region.demand);
  const range = Array.from({ length }, (_, n) => usual(live, name, "demand", n)).flatMap((r) => (r ? [r[0], r[2]] : []));
  const d = scaleLinear().domain([Math.min(0, least), Math.max(most, ...range)]).nice(3).range([DEMAND.bottom, DEMAND.top]);

  const output = layers(region);
  const { known, stack, total } = output;
  const floor = Math.min(0, ...region.charging.filter((v) => !Number.isNaN(v)));
  const f = scaleLinear().domain([floor, Math.max(1, ...total)]).range([FUEL.bottom, FUEL.top]);
  const charging = region.charging.map((v) => v || 0);
  // From here on the rooftop estimate is the last one repeated.
  const own = region.rooftop < 0 ? SLOTS : region.rooftop + 1;

  return (
    <>
      <defs>
        <clipPath id="live-above">
          <rect x={LEFT} y={0} width={right - LEFT} height={zero} />
        </clipPath>
        <clipPath id="live-under">
          <rect x={LEFT} y={zero} width={right - LEFT} height={HEIGHT} />
        </clipPath>
      </defs>
      {length > SLOTS && <rect className="forecast-area" x={now} y={PRICE.top} width={right - now} height={DEMAND.bottom - PRICE.top} />}
      {(
        [
          [PRICE, `Price, $/MWh${compressed(low, high) ? " (compressed scale)" : ""}`],
          [DEMAND, "Demand, MW"],
          [FUEL, floor <= -1 ? "Output by fuel, MW. Below zero is batteries charging" : "Output by fuel, MW"],
        ] as const
      ).map(([track, title]) => (
        <g key={title}>
          <text className="title" x={0} y={track.top - 12}>
            {title}
          </text>
          {ticks.map((t) => (
            <line key={t.n} className={t.midnight ? "rule strong" : "rule"} x1={x(t.n)} x2={x(t.n)} y1={track.top} y2={track.bottom} />
          ))}
        </g>
      ))}
      {ticks.map((t) => {
        const at = x(t.n);
        return (
          <text key={t.n} className={t.midnight ? "tick day" : "tick"} x={Math.min(at, width - 2)} y={HEIGHT - 8} textAnchor={at > width - 24 ? "end" : "middle"}>
            {t.label}
          </text>
        );
      })}

      <path className="usual" d={band("price", p.y, p.y.invert(PRICE.bottom), p.y.invert(PRICE.top))} />
      <YAxis y={p.y} ticks={p.ticks} left={LEFT} right={right} tick={priceTick} />
      <g clipPath="url(#live-above)">
        <path d={fillTo(line, zero)} fill="var(--dear)" opacity={0.12} />
        <path d={line} className="series" stroke="var(--dear)" />
        <path d={later} className="series later" stroke="var(--dear)" />
      </g>
      <g clipPath="url(#live-under)">
        <path d={fillTo(line, zero)} fill="var(--cheap)" opacity={0.18} />
        <path d={line} className="series" stroke="var(--cheap)" />
        <path d={later} className="series later" stroke="var(--cheap)" />
      </g>
      {peak >= 0 && (
        <>
          <circle cx={x(spot + 0.5)} cy={p.y(high)} r={4} fill={high < 0 ? "var(--cheap)" : "var(--dear)"} stroke="var(--panel)" strokeWidth={2} />
          <text className="tick" x={right} y={PRICE.top - 12} textAnchor="end">
            {peak >= SLOTS ? "Forecast high" : "High"} {dollars(high)} at {clock(endOf(live, spot))}
          </text>
        </>
      )}

      <path className="usual" d={band("demand", d, -Infinity, Infinity)} />
      <YAxis y={d} ticks={d.ticks(3)} left={LEFT} right={right} tick={whole} />
      <path d={path(region.demand, 0, SLOTS, x, d)} className="series" stroke="var(--ink)" />
      <path d={path(region.demand, LAST, length, x, d)} className="series later" stroke="var(--ink)" />

      <YAxis y={f} ticks={f.ticks(5)} left={LEFT} right={right} tick={whole} />
      {stack.map(
        (s, i) =>
          s.used && (
            <g key={s.name} fill={s.colour} stroke="var(--panel)" strokeWidth={0.5}>
              <path d={ribbon(s.top, s.base, known, x, f, 0, i === ROOFTOP ? own : SLOTS)} />
              {i === ROOFTOP && <path d={ribbon(s.top, s.base, known, x, f, own)} opacity={0.45} />}
            </g>
          ),
      )}
      <path d={ribbon(new Float64Array(SLOTS), charging, known, x, f)} fill="var(--fuel-battery)" />
      <FuelNames names={fuelNames(output, x, f)} />
      <line className="zero" x1={LEFT} x2={right} y1={f(0)} y2={f(0)} />
      {length > SLOTS && <line className="now-line" x1={now} x2={now} y1={PRICE.top} y2={FUEL.bottom} />}
    </>
  );
});
