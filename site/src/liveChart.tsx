import { scaleLinear } from "d3-scale";
import { memo, type KeyboardEvent, type PointerEvent } from "react";
import { FUELS, REGION_NAMES, clock, dollars, weekday, whole, type Region } from "./data";
import { ROOFTOP, SLOTS, endOf, type Live, type LiveRegion } from "./live";
import { extent } from "./model";
import { YAxis, fillTo, path, priceScale, priceTick, useWidth } from "./plot";

const LEFT = 48;
const RIGHT = 10;

/** Linear on an ordinary day. A spike or a deep negative price switches to the compressed scale. */
const compressed = (low: number, high: number) => high > 600 || low < -300;

export function sharedPriceScale(all: Float64Array[], top: number, bottom: number) {
  const ends = all.map(extent);
  const low = Math.min(...ends.map((e) => e[0]));
  const high = Math.max(...ends.map((e) => e[1]));
  return priceScale(low, high, top, bottom, compressed(low, high));
}

interface Props {
  live: Live;
  region: Region;
  cursor: number | null;
  onCursor: (n: number | null) => void;
}

/** Price, demand and output by fuel on one time axis, with one cursor through all of them. */
export function LiveChart({ live, region, cursor, onCursor }: Props) {
  const [ref, width] = useWidth();
  const x = scaleLinear().domain([0, SLOTS]).range([LEFT, width - RIGHT]);
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const n = Math.floor(x.invert(event.clientX - event.currentTarget.getBoundingClientRect().left));
    onCursor(Math.max(0, Math.min(SLOTS - 1, n)));
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Escape") return onCursor(null);
    const by = { ArrowLeft: -1, ArrowRight: 1, PageUp: -12, PageDown: 12 }[event.key];
    if (!by) return;
    event.preventDefault();
    onCursor(Math.max(0, Math.min(SLOTS - 1, (cursor ?? SLOTS - 1) + by)));
  };
  const at = cursor === null ? "" : clock(endOf(live, cursor));
  return (
    <div ref={ref} className="live-chart" style={{ height: HEIGHT }}>
      {width > LEFT + RIGHT && (
        <svg
          width={width}
          height={HEIGHT}
          role="slider"
          tabIndex={0}
          aria-label={`Price, demand and output by fuel in ${REGION_NAMES[region]}. Arrow keys move the time shown in the table.`}
          aria-valuemin={0}
          aria-valuemax={SLOTS - 1}
          aria-valuenow={cursor ?? SLOTS - 1}
          aria-valuetext={at || "now"}
          onKeyDown={key}
          onPointerMove={point}
          onPointerDown={point}
          onPointerLeave={(e) => e.pointerType === "mouse" && onCursor(null)}
          onBlur={() => onCursor(null)}
        >
          <Tracks live={live} region={live.regions[region]} width={width} />
          {cursor !== null && <line className="cross" x1={x(cursor + 0.5)} x2={x(cursor + 0.5)} y1={PRICE.top} y2={FUEL.bottom} />}
        </svg>
      )}
    </div>
  );
}

const PRICE = { top: 26, bottom: 196 };
const DEMAND = { top: 236, bottom: 336 };
const FUEL = { top: 376, bottom: 606 };
const HEIGHT = 632;

/** Hour marks. Labels name the day at midnight. */
function hours(live: Live, width: number) {
  const step = width < 520 ? 6 : 3;
  const ticks: { n: number; label: string; midnight: boolean }[] = [];
  for (let n = 0; n < SLOTS; n++) {
    const time = new Date(endOf(live, n));
    if (time.getUTCMinutes() || time.getUTCHours() % step) continue;
    const midnight = time.getUTCHours() === 0;
    ticks.push({ n: n + 1, label: midnight ? weekday(+time) : clock(+time), midnight });
  }
  return ticks;
}

const Tracks = memo(function Tracks({ live, region, width }: { live: Live; region: LiveRegion; width: number }) {
  const right = width - RIGHT;
  const x = scaleLinear().domain([0, SLOTS]).range([LEFT, right]);
  const ticks = hours(live, width);

  const [low, high] = extent(region.price);
  const p = priceScale(low, high, PRICE.top, PRICE.bottom, compressed(low, high));
  const line = path(region.price, 0, SLOTS, x, p.y);
  const zero = p.y(0);
  const peak = region.price.indexOf(high);

  const d = scaleLinear().domain([Math.min(0, extent(region.demand)[0]), extent(region.demand)[1]]).nice(3).range([DEMAND.bottom, DEMAND.top]);

  // Output is known up to `metered`. A fuel with no reading inside that range counts as zero.
  const metered = region.fuel.reduce<boolean[]>((seen, fuel, i) => (i === ROOFTOP ? seen : seen.map((s, n) => s || !Number.isNaN(fuel[n]!))), Array(SLOTS).fill(false));
  const sum = new Float64Array(SLOTS);
  const stacks = FUELS.map((fuel, i) => {
    const base = sum.slice();
    for (let n = 0; n < SLOTS; n++) sum[n]! += region.fuel[i]![n]! || 0;
    return { ...fuel, base, top: sum.slice(), used: region.fuel[i]!.some((v) => v >= 1) };
  });
  const floor = Math.min(0, ...region.charging.filter((v) => !Number.isNaN(v)));
  const f = scaleLinear().domain([floor, Math.max(1, ...sum)]).range([FUEL.bottom, FUEL.top]);
  /** An area between two lines, in one piece for each unbroken run of readings. */
  const ribbon = (top: Float64Array, base: Float64Array, from = 0, to = SLOTS) => {
    let d = "";
    for (let n = from; n < to; n++) {
      if (!metered[n]) continue;
      let end = n;
      while (end < to && metered[end]) end++;
      const at = (values: Float64Array, i: number) => f(values[i]!).toFixed(1);
      let [up, down] = ["", ""];
      for (let i = n; i < end; i++) {
        up += `L${x(i).toFixed(1)},${at(top, i)}L${x(i + 1).toFixed(1)},${at(top, i)}`;
        down = `L${x(i + 1).toFixed(1)},${at(base, i)}L${x(i).toFixed(1)},${at(base, i)}${down}`;
      }
      d += `M${up.slice(1)}${down}Z`;
      n = end;
    }
    return d;
  };
  const none = new Float64Array(SLOTS);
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
      {(
        [
          [PRICE, `Price, $/MWh${compressed(low, high) ? " (compressed scale)" : ""}`],
          [DEMAND, "Demand, MW"],
          [FUEL, floor <= -1 ? "Output by fuel, MW. Below zero is batteries charging" : "Output by fuel, MW"],
        ] as const
      ).map(([track, title]) => (
        <g key={title}>
          <text className="title" x={0} y={track.top - 11}>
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

      <YAxis y={p.y} ticks={p.ticks} left={LEFT} right={right} tick={priceTick} />
      <g clipPath="url(#live-above)">
        <path d={fillTo(line, zero)} fill="var(--dear)" opacity={0.12} />
        <path d={line} className="series" stroke="var(--dear)" />
      </g>
      <g clipPath="url(#live-under)">
        <path d={fillTo(line, zero)} fill="var(--cheap)" opacity={0.18} />
        <path d={line} className="series" stroke="var(--cheap)" />
      </g>
      {peak >= 0 && (
        <>
          <circle cx={x(peak + 0.5)} cy={p.y(high)} r={4} fill={high < 0 ? "var(--cheap)" : "var(--dear)"} stroke="var(--panel)" strokeWidth={2} />
          <text className="tick" x={right} y={PRICE.top - 11} textAnchor="end">
            High {dollars(high)} at {clock(endOf(live, peak))}
          </text>
        </>
      )}

      <YAxis y={d} ticks={d.ticks(3)} left={LEFT} right={right} tick={whole} />
      <path d={path(region.demand, 0, SLOTS, x, d)} className="series" stroke="var(--ink)" />

      <YAxis y={f} ticks={f.ticks(5)} left={LEFT} right={right} tick={whole} />
      {stacks.map(
        (s, i) =>
          s.used && (
            <g key={s.name} fill={s.colour} stroke="var(--panel)" strokeWidth={0.75}>
              <path d={ribbon(s.top, s.base, 0, i === ROOFTOP ? own : SLOTS)} />
              {i === ROOFTOP && <path d={ribbon(s.top, s.base, own)} opacity={0.45} />}
            </g>
          ),
      )}
      <path d={ribbon(none, charging)} fill="var(--fuel-battery)" />
      <line className="zero" x1={LEFT} x2={right} y1={f(0)} y2={f(0)} />
    </>
  );
});
