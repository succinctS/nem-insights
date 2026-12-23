import { scaleLinear } from "d3-scale";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { total, trade, type Battery, type Trading } from "./battery";
import { useCursor } from "./cursor";
import { MINUTE, REGIONS, REGION_NAMES, clock, code, dayMonth, dollars, fullDay, whole, type Region } from "./data";
import { PER_DAY, extent, type Model, type Span } from "./model";
import { YAxis, fillTo, path, priceScale, priceTick, timeTicks, useWidth } from "./plot";

const DEFAULTS: Battery = { power: 100, hours: 2, efficiency: 0.85, wear: 20 };
const LEFT = 48;
const RIGHT = 10;

export function BatteryPanel({ model, region, span, log }: { model: Model; region: Region; span: Span; log: boolean }) {
  const [battery, setBattery] = useState(DEFAULTS);
  const set = (change: Partial<Battery>) => setBattery((b) => ({ ...b, ...change }));
  const settled = useDeferredValue(battery);
  const { price } = model.regions[region];
  const trading = useMemo(() => trade(price, settled), [price, settled]);
  const here = total(trading, settled, span.from, span.to);
  const days = (span.to - span.from) / PER_DAY;
  return (
    <div className="battery">
      <form onSubmit={(e) => e.preventDefault()}>
        <Slider id="power" label="Power" value={battery.power} min={5} max={500} step={5} show={(v) => `${whole(v)} MW`} onChange={(power) => set({ power })} />
        <Slider id="hours" label="Storage at full power" value={battery.hours} min={1} max={8} step={1} show={(v) => `${v} h`} onChange={(hours) => set({ hours })} />
        <Slider id="efficiency" label="Round-trip efficiency" value={Math.round(battery.efficiency * 100)} min={60} max={95} step={1} show={(v) => `${v}%`} onChange={(v) => set({ efficiency: v / 100 })} />
        <Slider id="wear" label="Wear cost per MWh sold" value={battery.wear} min={0} max={100} step={5} show={dollars} onChange={(wear) => set({ wear })} />
        <dl>
          <Item label="Earnings after wear" value={dollars(here.margin)} />
          <Item label="Per MW per day" value={dollars(here.margin / settled.power / days)} />
          <Item label="Average buy price" value={dollars(here.buyPrice, 2)} />
          <Item label="Average sell price" value={dollars(here.sellPrice, 2)} />
          <Item label="Energy sold" value={`${whole(here.sold)} MWh`} />
          <Item label="Full cycles per day" value={(here.cycles / days).toFixed(2)} />
        </dl>
      </form>
      <div>
        <Trades model={model} region={region} span={span} trading={trading} battery={settled} log={log} />
        <div className="pair">
          <Daily model={model} span={span} trading={trading} battery={settled} />
          <Compare model={model} battery={settled} region={region} />
        </div>
      </div>
    </div>
  );
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Slider(props: { id: string; label: string; value: number; min: number; max: number; step: number; show: (value: number) => string; onChange: (value: number) => void }) {
  return (
    <label htmlFor={props.id}>
      <span>{props.label}</span>
      <output htmlFor={props.id}>{props.show(props.value)}</output>
      <input id={props.id} type="range" min={props.min} max={props.max} step={props.step} value={props.value} onChange={(e) => props.onChange(Number(e.target.value))} />
    </label>
  );
}

const STATES = { "1": "charging", "-1": "discharging", "0": "idle" } as Record<string, string>;

function Trades({ model, region, span, trading, battery, log }: { model: Model; region: Region; span: Span; trading: Trading; battery: Battery; log: boolean }) {
  const [ref, width] = useWidth();
  const at = useCursor();
  const { price } = model.regions[region];
  const { from, to } = span;
  const height = 336;
  const x = scaleLinear().domain([from, to]).range([LEFT, width - RIGHT]);
  const right = width - RIGHT;
  const drawn = useMemo(() => {
    const { y, ticks } = priceScale(...extent(price.subarray(from, to)), 26, 196, log);
    // One path for each action keeps thousands of trades cheap to draw.
    const marks = { "1": "", "-1": "" };
    for (let n = from; n < to; n++) {
      const act = trading.action[n]!;
      if (act !== 0 && x(1) - x(0) > 0) marks[act === 1 ? "1" : "-1"] += `M${x(n).toFixed(1)},${y(0).toFixed(1)}V${y(price[n]!).toFixed(1)}h${Math.max(0.6, x(n + 1) - x(n)).toFixed(2)}V${y(0).toFixed(1)}Z`;
    }
    const stored = scaleLinear().domain([0, battery.power * battery.hours]).range([height - 24, 236]);
    const level = path(trading.stored, from, to, x, stored);
    return { y, ticks, marks, stored, level };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [price, from, to, log, trading, battery, width]);
  const { y, ticks, marks, stored, level } = drawn;
  const live = at !== null && at >= from && at < to;
  return (
    <figure ref={ref}>
      <figcaption className="value">
        {live ? (
          <>
            {fullDay(model.start + at * 5 * MINUTE)}, {clock(model.start + at * 5 * MINUTE)}: {STATES[String(trading.action[at])]} at <b>{dollars(price[at]!, 2)}</b>, <b>{whole(trading.stored[at]!)} MWh</b> stored
          </>
        ) : (
          <>
            <i style={{ background: "var(--part-1)" }} /> Buying <i style={{ background: "var(--part-2)" }} /> Selling
          </>
        )}
      </figcaption>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Prices at which the battery buys and sells, and the energy it holds">
          <text className="title" x={0} y={15}>
            Trades, $/MWh
          </text>
          <text className="title" x={0} y={225}>
            Energy stored, MWh
          </text>
          <YAxis y={y} ticks={ticks} left={LEFT} right={right} tick={priceTick} />
          <YAxis y={stored} ticks={stored.ticks(3)} left={LEFT} right={right} tick={whole} />
          {timeTicks(model.start, span, x).map((t) => (
            <g key={t.x}>
              {t.x > LEFT && <line className={t.strong ? "rule strong" : "rule"} x1={t.x} x2={t.x} y1={26} y2={196} />}
              {t.x > LEFT && <line className={t.strong ? "rule strong" : "rule"} x1={t.x} x2={t.x} y1={236} y2={height - 24} />}
              <text className={t.strong ? "tick day" : "tick"} x={Math.min(t.x, width - 2)} y={height - 6} textAnchor={t.x > width - 24 ? "end" : t.x <= LEFT + 4 ? "start" : "middle"}>
                {t.label}
              </text>
            </g>
          ))}
          <path d={marks["1"]} fill="var(--part-1)" />
          <path d={marks["-1"]} fill="var(--part-2)" />
          <path d={path(price, from, to, x, y)} fill="none" stroke="var(--soft)" strokeWidth={0.7} opacity={0.75} />
          <path d={fillTo(level, stored(0))} fill="var(--fuel-battery)" opacity={0.2} />
          <path d={level} className="series" stroke="var(--fuel-battery)" />
          {live && <line className="cross" x1={x(at + 0.5)} x2={x(at + 0.5)} y1={26} y2={height - 24} />}
        </svg>
      )}
    </figure>
  );
}

function Daily({ model, span, trading, battery }: { model: Model; span: Span; trading: Trading; battery: Battery }) {
  const [ref, width] = useWidth();
  const [over, setOver] = useState<number | null>(null);
  const days = model.length / PER_DAY;
  const values = useMemo(() => Array.from({ length: days }, (_, d) => total(trading, battery, d * PER_DAY, (d + 1) * PER_DAY).margin / battery.power), [trading, battery, days]);
  const height = 210;
  const y = scaleLinear().domain([Math.min(0, ...values), Math.max(...values, 1)]).range([height - 22, 10]);
  const x = (d: number) => LEFT + (d / days) * (width - LEFT - 4);
  const when = (d: number) => model.start + d * PER_DAY * 5 * MINUTE;
  const move = (e: React.PointerEvent) => {
    const d = Math.floor(((e.clientX - e.currentTarget.getBoundingClientRect().left - LEFT) / (width - LEFT - 4)) * days);
    setOver(d >= 0 && d < days ? d : null);
  };
  return (
    <figure ref={ref}>
      <figcaption>
        <b>Earnings each day, $/MW</b>
        <span>{over === null ? "Days in view are darker" : `${fullDay(when(over))}: ${dollars(values[over]!)}`}</span>
      </figcaption>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Battery earnings for each day" onPointerMove={move} onPointerDown={move} onPointerLeave={(e) => e.pointerType === "mouse" && setOver(null)}>
          <YAxis y={y} ticks={y.ticks(4)} left={LEFT} right={width - 4} tick={dollars} />
          {values.map((v, d) => {
            const shown = d * PER_DAY < span.to && (d + 1) * PER_DAY > span.from;
            return <rect key={d} x={x(d) + 1} width={Math.max(1, x(d + 1) - x(d) - 2)} y={y(Math.max(0, v))} height={Math.max(0.5, Math.abs(y(v) - y(0)))} fill="var(--fuel-battery)" opacity={over === d || shown ? 1 : 0.4} />;
          })}
          {values.map((_, d) => d % (width < 420 ? 9 : 7) === 0 && (
            <text key={d} className="tick" x={x(d + 0.5)} y={height - 5} textAnchor={d === 0 ? "start" : "middle"}>
              {dayMonth(when(d))}
            </text>
          ))}
        </svg>
      )}
    </figure>
  );
}

const DURATIONS = [1, 2, 4, 8];

/** Earnings in every region for four storage lengths, worked out after the page has drawn. */
function Compare({ model, battery, region }: { model: Model; battery: Battery; region: Region }) {
  const [grid, setGrid] = useState<number[][] | null>(null);
  const { efficiency, wear } = battery;
  useEffect(() => {
    const timer = setTimeout(() => {
      const days = model.length / PER_DAY;
      setGrid(
        REGIONS.map((r) =>
          DURATIONS.map((hours) => {
            const unit = { power: 1, hours, efficiency, wear };
            return total(trade(model.regions[r].price, unit), unit).margin / days;
          }),
        ),
      );
    }, 120);
    return () => clearTimeout(timer);
  }, [model, efficiency, wear]);
  const top = grid ? Math.max(...grid.flat(), 1) : 1;
  return (
    <figure>
      <figcaption>
        <b>Earnings by region and storage</b>
        <span>$ per MW per day, all {model.length / PER_DAY} days</span>
      </figcaption>
      <table className="spreads compare">
        <thead>
          <tr>
            <th aria-label="Region" />
            {DURATIONS.map((h) => (
              <th key={h} className={h === battery.hours ? "on" : ""}>
                {h} h
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {REGIONS.map((r, i) => (
            <tr key={r}>
              <th scope="row" className={r === region ? "on" : ""} title={REGION_NAMES[r]}>
                {code(r)}
              </th>
              {DURATIONS.map((h, j) => {
                const value = grid?.[i]?.[j] ?? NaN;
                return (
                  <td key={h} style={{ background: Number.isNaN(value) ? undefined : `color-mix(in oklab, var(--fuel-battery) ${Math.round((value / top) * 45)}%, var(--panel))` }}>
                    <b>{dollars(value)}</b>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
