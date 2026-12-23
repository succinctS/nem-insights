import { scaleLinear } from "d3-scale";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { setCursor, useCursor } from "./cursor";
import { MINUTE, REGIONS, REGION_NAMES, clock, code, dollars, fullDay, nem, percent, whole, type Daily, type Region } from "./data";
import { At, Frame, linear } from "./frame";
import { BATTERY, HALF, PER_DAY, duration, extent, mean, profile, shares, spread, summary, type Model, type Span, cumulative } from "./model";
import { FUELS } from "./data";
import { YAxis, fillTo, path, priceScale, priceTick, useTheme, useWidth } from "./plot";

interface Props {
  model: Model;
  region: Region;
  span: Span;
}

/** Price bands shared by the heat calendar and its key. Red is dear, teal is below zero. */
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

export function RegionTable({ model, region, span, threshold, onSelect }: Props & { threshold: number; onSelect: (region: Region) => void }) {
  const rows = useMemo(() => REGIONS.map((r) => ({ r, ...summary(model.regions[r], span, threshold) })), [model, span, threshold]);
  return (
    <div className="scroll">
      <table className="regions">
        <thead>
          <tr>
            <th>Region</th>
            <th className="spark">Price over the period</th>
            <th>Average</th>
            <th title="Average weighted by demand">Demand-weighted</th>
            <th>Low</th>
            <th>High</th>
            <th>Time below $0</th>
            <th>Hours at {dollars(threshold)}+</th>
            <th>Peak demand</th>
            <th title="Wind, solar and hydro as a share of generation in the region">Renewable</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.r} className={s.r === region ? "on" : ""} onClick={() => onSelect(s.r)}>
              <th scope="row">
                <button type="button" onClick={() => onSelect(s.r)} aria-pressed={s.r === region}>
                  {REGION_NAMES[s.r]}
                </button>
              </th>
              <td className="spark">
                <Spark price={model.regions[s.r].price} span={span} />
              </td>
              <td>
                <b>{dollars(s.average, 2)}</b>
              </td>
              <td>{dollars(s.weighted, 2)}</td>
              <td>{dollars(s.low, 2)}</td>
              <td>{dollars(s.high, 2)}</td>
              <td>{percent(s.below, 1)}</td>
              <td>{s.spikeHours.toFixed(1)}</td>
              <td>{whole(s.peakDemand)} MW</td>
              <td>{percent(s.renewable)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Spark = memo(function Spark({ price, span }: { price: Float64Array; span: Span }) {
  const [width, height] = [240, 38];
  const x = scaleLinear().domain([span.from, span.to]).range([0, width]);
  // One scale for all five, so the rows can be compared.
  const { y } = priceScale(-1000, 23_200, 0, height, true);
  const line = path(price, span.from, span.to, x, y);
  const zero = y(0);
  return (
    <svg width={width} height={height} aria-hidden="true">
      <path d={fillTo(line, zero)} fill="var(--soft)" opacity={0.2} />
      <path d={line} fill="none" stroke="var(--ink)" strokeWidth={0.9} />
      <line className="zero" x1={0} x2={width} y1={zero} y2={zero} />
    </svg>
  );
});

/** Every five-minute price in the whole period, one row a day. */
export function HeatCalendar({ model, region, span, onPick }: Props & { onPick: (day: number) => void }) {
  const [ref, width] = useWidth();
  const canvas = useRef<HTMLCanvasElement>(null);
  const theme = useTheme();
  const [over, setOver] = useState<number | null>(null);
  const cursor = useCursor();
  const { price } = model.regions[region];
  const days = model.length / PER_DAY;
  const left = 78;
  const row = Math.max(11, Math.min(17, Math.round(476 / days)));
  const plot = Math.max(0, width - left);
  useEffect(() => {
    const element = canvas.current;
    if (!element || plot <= 0) return;
    const ratio = devicePixelRatio || 1;
    element.width = plot * ratio;
    element.height = days * row * ratio;
    const context = element.getContext("2d")!;
    context.scale(ratio, ratio);
    const style = getComputedStyle(element);
    const probe = document.createElement("i");
    element.parentElement!.append(probe);
    const colours = BANDS.map(([, , name]) => {
      probe.style.color = style.getPropertyValue(name);
      return getComputedStyle(probe).color;
    });
    probe.remove();
    for (let n = 0; n < price.length; n++) {
      if (Number.isNaN(price[n]!)) continue;
      const [from, to] = [((n % PER_DAY) / PER_DAY) * plot, (((n % PER_DAY) + 1) / PER_DAY) * plot];
      context.fillStyle = colours[band(price[n]!)]!;
      context.fillRect(from, Math.floor(n / PER_DAY) * row, to - from + 0.4, row - 1);
    }
  }, [price, plot, row, days, theme]);
  const at = over ?? cursor;
  const day = at === null ? null : Math.floor(at / PER_DAY);
  const locate = (e: React.PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    const d = Math.floor((e.clientY - box.top) / row);
    const slot = Math.floor(((e.clientX - box.left) / plot) * PER_DAY);
    setOver(d >= 0 && d < days && slot >= 0 && slot < PER_DAY ? d * PER_DAY + slot : null);
  };
  const time = (n: number) => model.start + n * 5 * MINUTE;
  return (
    <div className="calendar" ref={ref}>
      <p className="value">
        {at !== null && !Number.isNaN(price[at]!) ? (
          <>
            <b>{dollars(price[at]!, 2)}</b> {fullDay(time(at))}, {clock(time(at))} to {clock(time(at + 1))}
            {over !== null && (
              <button type="button" className="link" onClick={() => onPick(day!)}>
                Open this day
              </button>
            )}
          </>
        ) : (
          "Point at or tap a cell to read its price"
        )}
      </p>
      {width > 0 && (
        <div style={{ position: "relative", height: days * row + 20 }}>
          <svg width={width} height={days * row + 20} aria-hidden="true">
            {Array.from({ length: days }, (_, d) => {
              const shown = d * PER_DAY < span.to && (d + 1) * PER_DAY > span.from;
              const weekend = [0, 6].includes(new Date(time(d * PER_DAY)).getUTCDay());
              return (
                <text key={d} className={`tick${shown ? " day" : ""}`} x={left - 10} y={(d + 0.5) * row} dy="0.3em" textAnchor="end" fontStyle={weekend ? "italic" : undefined}>
                  {fullDay(time(d * PER_DAY)).replace(",", "")}
                </text>
              );
            })}
            {[0, 6, 12, 18, 24].map((h) => (
              <text key={h} className="tick" x={left + (h / 24) * plot} y={days * row + 14} textAnchor={h === 0 ? "start" : h === 24 ? "end" : "middle"}>
                {String(h).padStart(2, "0")}:00
              </text>
            ))}
            <rect className="shown" x={left - 4} y={Math.floor(span.from / PER_DAY) * row} width={2} height={(Math.ceil(span.to / PER_DAY) - Math.floor(span.from / PER_DAY)) * row - 1} />
          </svg>
          <canvas
            ref={canvas}
            role="img"
            aria-label={`Five-minute prices in ${REGION_NAMES[region]}, one row for each day`}
            style={{ position: "absolute", left, top: 0, width: plot, height: days * row }}
            onPointerMove={locate}
            onPointerDown={locate}
            onPointerLeave={(e) => e.pointerType === "mouse" && setOver(null)}
            onClick={(e) => (e.nativeEvent as globalThis.PointerEvent).pointerType !== "touch" && day !== null && onPick(day)}
          />
          {at !== null && day !== null && <i className="spot" style={{ left: left + ((at % PER_DAY) / PER_DAY) * plot - 2, top: day * row - 2, height: row + 3 }} />}
        </div>
      )}
      <ul className="bands" aria-label="Price, dollars per megawatt hour">
        {BANDS.map(([, label, name]) => (
          <li key={label}>
            <i style={{ background: `var(${name})` }} />
            {label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A plot with two value axes in one frame, for charts that are not over time. */
function Square({ height, children }: { height: number; children: (width: number) => ReactNode }) {
  const [ref, width] = useWidth();
  return (
    <div ref={ref} style={{ height }}>
      {width > 0 && children(width)}
    </div>
  );
}

const LEFT = 46;
const BOTTOM = 34;

export function DurationCurve({ model, region, span }: Props) {
  const curves = useMemo(() => REGIONS.map((r) => ({ r, curve: Float64Array.from(duration(model.regions[r].price.subarray(span.from, span.to))) })), [model, span]);
  const [at, setAt] = useState<number | null>(null);
  const height = 440;
  const low = Math.min(...curves.map((c) => c.curve.at(-1)!));
  const high = Math.max(...curves.map((c) => c.curve[0]!));
  const { y, ticks } = priceScale(low, high, 8, height - BOTTOM, true);
  const mark = at ?? 20;
  return (
    <>
      <table className="mini">
        <thead>
          <tr>
            <th>{at === null ? "Top 10% starts at" : `Top ${(mark / 2).toFixed(1)}% starts at`}</th>
            {curves.map((c) => (
              <th key={c.r} className={c.r === region ? "on" : ""}>
                {code(c.r)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>$/MWh</td>
            {curves.map((c) => (
              <td key={c.r} className={c.r === region ? "on" : ""}>
                {dollars(c.curve[mark]!)}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <Square height={height}>
        {(width) => {
          const x = scaleLinear().domain([0, 200]).range([LEFT, width - 6]);
          const move = (e: React.PointerEvent) => setAt(Math.max(0, Math.min(200, Math.round(x.invert(e.clientX - e.currentTarget.getBoundingClientRect().left)))));
          return (
            <svg width={width} height={height} role="img" aria-label="Price duration curve for each region" onPointerMove={move} onPointerDown={move} onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}>
              <YAxis y={y} ticks={ticks} left={LEFT} right={width - 6} tick={priceTick} />
              {[0, 50, 100, 150, 200].map((v) => (
                <g key={v}>
                  <line className="rule" x1={x(v)} x2={x(v)} y1={8} y2={height - BOTTOM} />
                  <text className="tick" x={x(v)} y={height - BOTTOM + 14} textAnchor={v === 0 ? "start" : v === 200 ? "end" : "middle"}>
                    {v / 2}%
                  </text>
                </g>
              ))}
              <text className="tick" x={(LEFT + width) / 2} y={height - 3} textAnchor="middle">
                Share of time at or above the price
              </text>
              {[...curves]
                .sort((a) => (a.r === region ? 1 : -1))
                .map((c) => (
                  <path key={c.r} d={path(c.curve, 0, 201, x, y, 0)} fill="none" stroke={c.r === region ? "var(--dear)" : "var(--quiet)"} strokeWidth={c.r === region ? 2.25 : 1.25} />
                ))}
              <line className="cross" x1={x(mark)} x2={x(mark)} y1={8} y2={height - BOTTOM} opacity={at === null ? 0.35 : 1} />
            </svg>
          );
        }}
      </Square>
      <p className="foot">{REGION_NAMES[region]} in red, other regions in grey.</p>
    </>
  );
}

export function DayProfile({ model, region, span }: Props) {
  const series = model.regions[region];
  const price = useMemo(() => profile(series.halfPrice, span), [series, span]);
  const residual = useMemo(() => profile(series.residual, span), [series, span]);
  const [at, setAt] = useState<number | null>(null);
  const height = 336;
  const pick = (rows: typeof price, key: "low" | "middle" | "high") => Float64Array.from(rows.map((r) => r[key]));
  const parts = [
    { title: "Price, $/MWh", rows: price, top: 24, bottom: 150, colour: "var(--dear)", tick: dollars },
    { title: "Residual demand, MW", rows: residual, top: 190, bottom: height - 20, colour: "var(--residual)", tick: whole },
  ];
  return (
    <>
      <p className="value">
        {at === null ? (
          "Median half hour, with the middle 80% of days shaded"
        ) : (
          <>
            {clock(at * 30 * MINUTE)} to {clock((at + 1) * 30 * MINUTE)}: <b>{dollars(price[at]!.middle)}</b> ({dollars(price[at]!.low)} to {dollars(price[at]!.high)}), <b>{whole(residual[at]!.middle)} MW</b>
          </>
        )}
      </p>
      <Square height={height}>
        {(width) => {
          const x = scaleLinear().domain([0, 48]).range([LEFT, width - 6]);
          const move = (e: React.PointerEvent) => setAt(Math.max(0, Math.min(47, Math.floor(x.invert(e.clientX - e.currentTarget.getBoundingClientRect().left)))));
          return (
            <svg width={width} height={height} role="img" aria-label="Typical price and residual demand by time of day" onPointerMove={move} onPointerDown={move} onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}>
              {parts.map((p) => {
                const [low, high, middle] = [pick(p.rows, "low"), pick(p.rows, "high"), pick(p.rows, "middle")];
                const y = scaleLinear()
                  .domain([Math.min(0, extent(low)[0]), extent(high)[1]])
                  .range([p.bottom, p.top]);
                const upper = path(high, 0, 48, x, y);
                const lower = path(low, 0, 48, x, y).replace("M", "").split("L").reverse().join("L");
                return (
                  <g key={p.title}>
                    <text className="title" x={0} y={p.top - 11}>
                      {p.title}
                    </text>
                    <YAxis y={y} ticks={y.ticks(4)} left={LEFT} right={width - 6} tick={p.tick} />
                    {[0, 12, 24, 36, 48].map((v) => (
                      <line key={v} className="rule" x1={x(v)} x2={x(v)} y1={p.top} y2={p.bottom} />
                    ))}
                    <path d={`${upper}L${lower}Z`} fill={p.colour} opacity={0.18} />
                    <path d={path(middle, 0, 48, x, y)} className="series" stroke={p.colour} strokeWidth={2} />
                  </g>
                );
              })}
              {[0, 12, 24, 36, 48].map((v) => (
                <text key={v} className="tick" x={x(v)} y={height - 4} textAnchor={v === 0 ? "start" : v === 48 ? "end" : "middle"}>
                  {String(v / 2).padStart(2, "0")}:00
                </text>
              ))}
              {at !== null && <line className="cross" x1={x(at + 0.5)} x2={x(at + 0.5)} y1={24} y2={height - 20} />}
            </svg>
          );
        }}
      </Square>
    </>
  );
}

const HOURS = [
  { name: "Solar hours, 09:00 to 16:00", colour: "var(--part-1)", test: (slot: number) => slot >= 18 && slot < 32 },
  { name: "Evening peak, 16:00 to 21:00", colour: "var(--part-2)", test: (slot: number) => slot >= 32 && slot < 42 },
  { name: "Night and morning", colour: "var(--part-3)", test: () => true },
];

/** Price against the demand left for dispatchable plant, one dot for each half hour. */
export function PriceDemand({ model, region, span }: Props) {
  const series = model.regions[region];
  const height = 330;
  const [near, setNear] = useState<number | null>(null);
  const points = useMemo(() => {
    const out: { n: number; mw: number; price: number; part: number }[] = [];
    for (let n = span.from / HALF; n < span.to / HALF; n++) {
      const [mw, price] = [series.residual[n]!, series.halfPrice[n]!];
      if (!Number.isNaN(mw) && !Number.isNaN(price)) out.push({ n, mw, price, part: HOURS.findIndex((h) => h.test(n % 48)) });
    }
    return out;
  }, [series, span]);
  const prices = Float64Array.from(points.map((p) => p.price));
  const loads = Float64Array.from(points.map((p) => p.mw));
  const { y, ticks } = priceScale(...extent(prices), 8, height - BOTTOM, true);
  const found = near === null ? undefined : points.find((p) => p.n === near);
  return (
    <>
      <p className="value">
        {found ? (
          <>
            <b>{dollars(found.price, 2)}</b> at <b>{whole(found.mw)} MW</b>, {fullDay(model.start + found.n * 30 * MINUTE)}, {clock(model.start + found.n * 30 * MINUTE)}
          </>
        ) : (
          `${whole(points.length)} half hours`
        )}
      </p>
      <Square height={height}>
        {(width) => {
          const x = scaleLinear().domain(extent(loads)).nice(5).range([LEFT, width - 8]);
          const move = (e: React.PointerEvent) => {
            const box = e.currentTarget.getBoundingClientRect();
            const [px, py] = [e.clientX - box.left, e.clientY - box.top];
            let [best, reach] = [null as number | null, 24 ** 2];
            for (const p of points) {
              const far = (x(p.mw) - px) ** 2 + (y(p.price) - py) ** 2;
              if (far < reach) [best, reach] = [p.n, far];
            }
            setNear(best);
            setCursor(best === null ? null : best * HALF);
          };
          const out = (e: React.PointerEvent) => {
            if (e.pointerType !== "mouse") return;
            setNear(null);
            setCursor(null);
          };
          return (
            <svg width={width} height={height} role="img" aria-label="Price against residual demand" onPointerMove={move} onPointerDown={move} onPointerLeave={out}>
              <YAxis y={y} ticks={ticks} left={LEFT} right={width - 8} tick={priceTick} />
              {x.ticks(width < 420 ? 3 : 6).map((v) => (
                <g key={v}>
                  <line className="rule" x1={x(v)} x2={x(v)} y1={8} y2={height - BOTTOM} />
                  <text className="tick" x={x(v)} y={height - BOTTOM + 14} textAnchor={x(v) > width - 24 ? "end" : "middle"}>
                    {whole(v)}
                  </text>
                </g>
              ))}
              <text className="tick" x={(LEFT + width) / 2} y={height - 3} textAnchor="middle">
                Residual demand, MW
              </text>
              <Dots points={points} x={x} y={y} width={width} />
              {found && <circle cx={x(found.mw)} cy={y(found.price)} r={5} fill="none" stroke="var(--ink)" strokeWidth={2} />}
            </svg>
          );
        }}
      </Square>
      <ul className="legend">
        {HOURS.map((h) => (
          <li key={h.name}>
            <i style={{ background: h.colour }} />
            {h.name}
          </li>
        ))}
      </ul>
    </>
  );
}

const Dots = memo(
  function Dots({ points, x, y }: { points: { n: number; mw: number; price: number; part: number }[]; x: (v: number) => number; y: (v: number) => number; width: number }) {
    return HOURS.map((h, part) => (
      <g key={h.name} fill={h.colour} fillOpacity={0.62}>
        {points.filter((p) => p.part === part).map((p) => (
          <circle key={p.n} cx={x(p.mw)} cy={y(p.price)} r={2.6} />
        ))}
      </g>
    ));
  },
  (a, b) => a.points === b.points && a.width === b.width,
);

export function Capture({ model, region, span }: Props) {
  const series = model.regions[region];
  const rows = useMemo(() => shares(series, span).sort((a, b) => b.capture - a.capture), [series, span]);
  const average = mean(series.halfPrice.subarray(span.from / HALF, span.to / HALF));
  const reach = Math.max(average, ...rows.map((r) => r.capture));
  const floor = Math.min(0, ...rows.map((r) => r.capture));
  const at = (v: number) => `${(100 * (v - floor)) / (reach - floor)}%`;
  return (
    <>
      <table className="capture">
        <thead>
          <tr>
            <th>Fuel</th>
            <th className="bar">Capture price, $/MWh</th>
            <th>Of average</th>
            <th>Energy, GWh</th>
            <th>Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <th scope="row">
                <div>
                  <i style={{ background: r.colour }} />
                  {r.name}
                </div>
              </th>
              <td className="bar">
                <div>
                  <span>
                    <b style={{ left: at(Math.min(0, r.capture)), width: `calc(${at(Math.abs(r.capture) + floor)})`, background: r.colour }} />
                    <u style={{ left: at(average) }} />
                  </span>
                  <em>{dollars(r.capture)}</em>
                </div>
              </td>
              <td>{average > 0 ? percent(r.capture / average) : "–"}</td>
              <td>{(r.energy / 1000).toFixed(1)}</td>
              <td>{r.name === FUELS[BATTERY]!.name ? "–" : percent(r.share, 1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="foot">
        The line marks the time-weighted average, {dollars(average)}. Batteries have no share, because their energy was generated earlier. Rooftop solar is AEMO's estimate, valued at the wholesale price.
      </p>
    </>
  );
}

export function Spreads({ model, region, span }: Props) {
  const cells = useMemo(
    () => REGIONS.map((a) => REGIONS.map((b) => (a === b ? null : spread(model.regions[a].price.subarray(span.from, span.to), model.regions[b].price.subarray(span.from, span.to))))),
    [model, span],
  );
  const top = Math.max(1, ...cells.flat().map((c) => (c ? Math.abs(c.average) : 0)));
  return (
    <>
      <table className="spreads">
        <thead>
          <tr>
            <th aria-label="Region" />
            {REGIONS.map((r) => (
              <th key={r} className={r === region ? "on" : ""}>
                {code(r)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {REGIONS.map((a, i) => (
            <tr key={a}>
              <th scope="row" className={a === region ? "on" : ""}>
                {code(a)}
              </th>
              {cells[i]!.map((c, j) =>
                c ? (
                  <td
                    key={j}
                    style={{ background: `color-mix(in oklab, ${c.average > 0 ? "var(--dear)" : "var(--cheap)"} ${Math.round((Math.abs(c.average) / top) * 42)}%, var(--panel))` }}
                  >
                    <b>{dollars(c.average, 2)}</b>
                    <small>{percent(c.apart)}<span> apart</span></small>
                  </td>
                ) : (
                  <td key={j} className="self" />
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="foot">Row price minus column price, on average. The percentage is the share of time they were more than $10 apart. The Network view shows which links were at a limit.</p>
    </>
  );
}

const SERVICES = [
  ["1sec", "1 second"],
  ["6sec", "6 seconds"],
  ["60sec", "60 seconds"],
  ["5min", "5 minutes"],
  ["reg", "Regulation"],
] as const;

/** Average and highest price of each frequency service in the region. */
export function Frequency({ model, region, span, daily }: Props & { daily: Daily }) {
  const cells = useMemo(() => {
    const [first, last] = [model.start + span.from * 5 * MINUTE, model.start + span.to * 5 * MINUTE];
    const found = new Map<string, { sum: number; count: number; high: number }>();
    for (const [day, r, service, average, high] of daily.fcas) {
      if (r !== region || nem(day) + PER_DAY * 5 * MINUTE <= first || nem(day) >= last) continue;
      const cell = found.get(service) ?? { sum: 0, count: 0, high: 0 };
      found.set(service, { sum: cell.sum + average, count: cell.count + 1, high: Math.max(cell.high, high) });
    }
    return found;
  }, [model, region, span, daily]);
  const average = (key: string) => {
    const c = cells.get(key);
    return c ? c.sum / c.count : NaN;
  };
  const top = Math.max(0.01, ...[...cells.keys()].map(average));
  return (
    <>
      <table className="spreads frequency">
        <thead>
          <tr>
            <th aria-label="Service" />
            <th>Raise</th>
            <th>Lower</th>
          </tr>
        </thead>
        <tbody>
          {SERVICES.map(([key, name]) => (
            <tr key={key}>
              <th scope="row">{name}</th>
              {["raise", "lower"].map((way) => (
                <td key={way} style={{ background: `color-mix(in oklab, var(--fuel-black) ${Math.round((average(way + key) / top) * 40) || 0}%, var(--panel))` }}>
                  <b>{dollars(average(way + key), 2)}</b>
                  <small>high {dollars(cells.get(way + key)?.high ?? NaN, 2)}</small>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="foot">Average price for each megawatt kept ready, in $/MW for each hour. Raise services add power when frequency falls, and lower services remove it. Whole days only.</p>
    </>
  );
}

/** How close each region came to the point where AEMO steps in and caps prices. */
export function CumulativePrice({ model, region, span, threshold }: Props & { threshold: number }) {
  const sums = useMemo(() => REGIONS.map((r) => ({ r, sum: cumulative(model.regions[r].price) })), [model]);
  const cut = sums.map(({ r, sum }) => {
    const known = sum.subarray(span.from, span.to).filter((v) => !Number.isNaN(v));
    return { r, low: Math.min(...known), high: Math.max(...known) };
  });
  const top = Math.max(...cut.map((c) => c.high));
  if (!Number.isFinite(top)) return <p className="empty">This needs seven days of prices before the period shown. Choose a later one.</p>;
  const thousands = (v: number) => `${v < 0 ? "−" : ""}$${whole(Math.abs(v) / 1000)}k`;
  return (
    <div className="split">
      <div>
        <At model={model} span={span} rest={`${REGION_NAMES[region]} in red, other regions in grey`}>
          {(at) => sums.map(({ r, sum }) => `${code(r)} ${Number.isNaN(sum[at]!) ? "–" : thousands(sum[at]!)}`).join(", ")}
        </At>
        <Frame
          model={model}
          span={span}
          label="Seven-day cumulative price in each region"
          deps={[sums, region]}
          tracks={[
            {
              title: "Sum of the last seven days, $/MWh",
              height: 170,
              scale: linear(Math.min(0, ...cut.map((c) => c.low)), top * 1.05),
              tick: thousands,
              draw: (x, y) =>
                [...sums]
                  .sort((a) => (a.r === region ? 1 : -1))
                  .map(({ r, sum }) => <path key={r} d={path(sum, span.from, span.to, x, y)} fill="none" stroke={r === region ? "var(--dear)" : "var(--quiet)"} strokeWidth={r === region ? 2.25 : 1.25} />),
            },
          ]}
        />
      </div>
      <div>
        <table className="mini">
          <thead>
            <tr>
              <th>Region</th>
              <th>Highest</th>
              <th>Of threshold</th>
            </tr>
          </thead>
          <tbody>
            {cut.map((c) => (
              <tr key={c.r}>
                <td className={c.r === region ? "on" : ""}>{REGION_NAMES[c.r]}</td>
                <td>{thousands(c.high)}</td>
                <td>{percent(c.high / threshold, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="foot">
          Above {dollars(threshold)}, AEMO caps prices in that region. That is seven days averaging {dollars(threshold / (7 * PER_DAY))}/MWh.
        </p>
      </div>
    </div>
  );
}
