import { scaleLinear } from "d3-scale";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { HISTORY, total, trade, tradeOnForecast, type Battery, type Trading } from "./battery";
import { useCursor } from "./cursor";
import { MINUTE, REGIONS, REGION_NAMES, clock, code, dayMonth, dollars, fullDay, percent, station, whole, type Daily as DailyData, type Region } from "./data";
import { At, Frame, linear } from "./frame";
import { BATTERY, HALF, PER_DAY, extent, mean, topBottom, type Model, type Span } from "./model";
import { Choice, YAxis, fillTo, path, priceScale, priceTick, timeTicks, useWidth } from "./plot";

const DEFAULTS: Battery = { power: 100, hours: 2, efficiency: 0.85, wear: 20 };
const LEFT = 48;
const RIGHT = 10;

type Plan = "ceiling" | "forecast";

export function BatteryPanel({ model, region, span, log }: { model: Model; region: Region; span: Span; log: boolean }) {
  const [battery, setBattery] = useState(DEFAULTS);
  const [plan, setPlan] = useState<Plan>("ceiling");
  const set = (change: Partial<Battery>) => setBattery((b) => ({ ...b, ...change }));
  const settled = useDeferredValue(battery);
  const { price } = model.regions[region];
  const plans = useMemo(() => ({ ceiling: trade(price, settled), forecast: tradeOnForecast(price, settled) }), [price, settled]);
  // The forecast needs a few days of history, so both are measured from where it can start.
  const from = Math.min(span.to, Math.max(span.from, HISTORY.least * PER_DAY));
  const days = (span.to - from) / PER_DAY;
  const daily = (p: Plan) => total(plans[p], settled, from, span.to).margin / settled.power / days;
  const here = total(plans[plan], settled, from, span.to);
  const spreads = useMemo(() => {
    const out = [];
    for (let d = Math.ceil(span.from / PER_DAY); (d + 1) * PER_DAY <= span.to; d++) out.push(topBottom(price.subarray(d * PER_DAY, (d + 1) * PER_DAY), 2));
    return mean(out);
  }, [price, span]);
  const ready = days > 0;
  return (
    <>
      <dl className="figures">
        <Item label="Best possible" value={ready ? dollars(daily("ceiling")) : "–"} note="$/MW per day, seeing every price ahead" />
        <Item label="With a simple forecast" value={ready ? dollars(daily("forecast")) : "–"} note="$/MW per day, seeing only the past" />
        <Item label="Share of the best captured" value={ready ? percent(daily("forecast") / daily("ceiling")) : "–"} note="Forecast result over best possible" />
        <Item label="Daily two-hour spread" value={dollars(spreads)} note="Dearest 2 hours less cheapest 2, $/MWh" />
      </dl>
      <div className="battery">
        <form onSubmit={(e) => e.preventDefault()}>
          <Slider id="power" label="Power" value={battery.power} min={5} max={500} step={5} show={(v) => `${whole(v)} MW`} onChange={(power) => set({ power })} />
          <Slider id="hours" label="Storage at full power" value={battery.hours} min={1} max={8} step={1} show={(v) => `${v} h`} onChange={(hours) => set({ hours })} />
          <Slider id="efficiency" label="Round-trip efficiency" value={Math.round(battery.efficiency * 100)} min={60} max={95} step={1} show={(v) => `${v}%`} onChange={(v) => set({ efficiency: v / 100 })} />
          <Slider id="wear" label="Wear cost per MWh sold" value={battery.wear} min={0} max={100} step={5} show={dollars} onChange={(wear) => set({ wear })} />
          <Choice
            label="Trading shown"
            value={plan}
            onChange={setPlan}
            options={[
              ["ceiling", "Best possible"],
              ["forecast", "Simple forecast"],
            ]}
          />
          <dl>
            <Item label="Earnings after wear" value={ready ? dollars(here.margin) : "–"} />
            <Item label="Average buy price" value={dollars(here.buyPrice, 2)} />
            <Item label="Average sell price" value={dollars(here.sellPrice, 2)} />
            <Item label="Energy sold" value={`${whole(here.sold)} MWh`} />
            <Item label="Full cycles per day" value={ready ? (here.cycles / days).toFixed(2) : "–"} />
          </dl>
        </form>
        <div>
          <Trades model={model} region={region} span={span} trading={plans[plan]} battery={settled} log={log} />
          <div className="pair">
            <Daily model={model} span={span} plans={plans} battery={settled} />
            <Compare model={model} battery={settled} region={region} />
          </div>
        </div>
      </div>
      {!ready && <p className="foot">The forecast needs {HISTORY.least} days of history. Choose a later period to compare the two.</p>}
    </>
  );
}

/** Large batteries in the region: what each made from buying and selling energy. */
export function Fleet({ model, region, span, daily, onSelect }: { model: Model; region: Region; span: Span; daily: DailyData; onSelect: (region: Region) => void }) {
  const [all, setAll] = useState(false);
  const { rows, days } = useMemo(() => {
    const dates: string[] = [];
    for (let d = Math.floor(span.from / PER_DAY); d < Math.ceil(span.to / PER_DAY); d++) dates.push(new Date(model.start + d * PER_DAY * 5 * MINUTE).toISOString().slice(0, 10));
    const rows = daily.batteries
      .filter((b) => b.region === region)
      .map((b) => {
        const power = Math.max(...Object.values(b.days).map((v) => v[4]));
        const sum = dates.reduce((t, d) => (b.days[d] ?? []).map((v, n) => (t[n] ?? 0) + v), [0, 0, 0, 0, 0] as number[]);
        const seen = dates.filter((d) => b.days[d]).length;
        const [sold = 0, bought = 0, sales = 0, purchases = 0] = sum;
        return { name: station(b.name), power, sold, buy: purchases / bought, sell: sales / sold, rate: (sales - purchases) / power / seen, seen };
      })
      .filter((b) => b.power >= 10 && b.seen && b.sold >= 1)
      .sort((a, b) => b.rate - a.rate);
    return { rows, days: dates.length };
  }, [daily, region, span, model]);
  const { price } = model.regions[region];
  const marks = useMemo(() => {
    const from = Math.min(span.to, Math.max(span.from, HISTORY.least * PER_DAY));
    const rate = (t: Trading) => {
      const r = total(t, REFERENCE, from, span.to);
      return (r.sellPrice * r.sold - r.buyPrice * r.bought) / ((span.to - from) / PER_DAY);
    };
    return { best: rate(trade(price, REFERENCE)), forecast: rate(tradeOnForecast(price, REFERENCE)) };
  }, [price, span]);
  if (!rows.length)
    return (
      <p className="empty">
        No large batteries reported output in {REGION_NAMES[region]}.{" "}
        <button type="button" className="link" onClick={() => onSelect("VIC1")}>
          Show Victoria
        </button>
      </p>
    );
  const top = Math.max(marks.best || 0, ...rows.map((r) => r.rate), 1);
  const power = rows.reduce((t, r) => t + r.power, 0);
  const average = rows.reduce((t, r) => t + r.rate * r.power, 0) / power;
  const at = (v: number) => `${Math.max(0, (100 * v) / top)}%`;
  return (
    <>
      <p className="lead">
        {rows.length} batteries made {dollars(average)} per MW a day on average from energy trading
        {marks.best > 0 && `, ${percent(average / marks.best)} of the best possible for a two-hour battery. The simple forecast would have made ${percent(marks.forecast / marks.best)}`}.
      </p>
      <div className="scroll">
        <table className="fleet">
          <thead>
            <tr>
              <th>Battery</th>
              <th title="Highest output or charging rate seen in the loaded days">Power seen</th>
              <th className="bar">Energy margin, $/MW per day</th>
              <th>Buys at</th>
              <th>Sells at</th>
              <th title="Energy sold each day, as hours at full power">Hours sold a day</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, all ? undefined : 12).map((r) => (
              <tr key={r.name + r.power}>
                <th scope="row">{r.name}</th>
                <td>{whole(r.power)} MW</td>
                <td className="bar">
                  <div>
                    <span>
                      <b style={{ left: 0, width: at(r.rate), background: "var(--fuel-battery)" }} />
                      {marks.forecast > 0 && <u style={{ left: at(marks.forecast) }} />}
                      {marks.best > 0 && <u className="best" style={{ left: at(marks.best) }} />}
                    </span>
                    <em>{dollars(r.rate)}</em>
                  </div>
                </td>
                <td>{dollars(r.buy)}</td>
                <td>{dollars(r.sell)}</td>
                <td>{(r.sold / r.power / days).toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 12 && (
        <button type="button" className="more" onClick={() => setAll(!all)}>
          {all ? "Show the top 12" : `Show all ${rows.length}`}
        </button>
      )}
      <p className="foot">
        The dashed line is the best possible for a two-hour battery and the solid line is the same battery on the simple forecast, both before wear. Margins are estimated from five-minute output and the regional price. They leave out frequency services, contracts, loss factors and fees, so they are not a battery's full income. A battery being tested or repaired will look low.
      </p>
    </>
  );
}
const REFERENCE: Battery = { power: 1, hours: 2, efficiency: 0.85, wear: 20 };

/** Energy held across the region's large batteries. */
export function Stored({ model, region, span }: { model: Model; region: Region; span: Span }) {
  const s = model.regions[region];
  const [a, b] = [span.from / HALF, span.to / HALF];
  const net = useMemo(() => s.fuel[BATTERY]!.map((v, n) => v + s.charging[n]!), [s]);
  const held = extent(s.stored.subarray(a, b))[1];
  if (held === -Infinity) return <p className="empty">AEMO publishes no stored energy for {REGION_NAMES[region]}.</p>;
  const [low, high] = extent(net.subarray(a, b));
  const xh = (x: (i: number) => number) => (h: number) => x(h * HALF);
  return (
    <>
      <At model={model} span={span} rest="Every large battery in the region together">
        {(at) => {
          const n = Math.floor(at / HALF);
          return (
            <>
              <b>{whole(s.stored[n]!)} MWh</b> stored, {net[n]! >= 0 ? "discharging" : "charging"} at <b>{whole(Math.abs(net[n]!))} MW</b>
            </>
          );
        }}
      </At>
      <Frame
        model={model}
        span={span}
        label="Energy stored and battery output"
        deps={[s]}
        tracks={[
          {
            title: "Energy stored, MWh",
            height: 140,
            scale: linear(0, held),
            tick: whole,
            draw: (x, y) => {
              const d = path(s.stored, a, b, xh(x), y);
              return (
                <>
                  <path d={fillTo(d, y(0))} fill="var(--fuel-battery)" opacity={0.22} />
                  <path d={d} className="series" stroke="var(--fuel-battery)" />
                </>
              );
            },
          },
          {
            title: "Discharging above zero, charging below, MW",
            height: 120,
            scale: linear(Math.min(0, low), Math.max(0, high)),
            tick: whole,
            draw: (x, y) => <path d={fillTo(path(net, a, b, xh(x), y), y(0))} fill="var(--fuel-battery)" />,
          },
        ]}
      />
    </>
  );
}

function Item({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {value}
        {note && <small>{note}</small>}
      </dd>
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

function Daily({ model, span, plans, battery }: { model: Model; span: Span; plans: Record<Plan, Trading>; battery: Battery }) {
  const [ref, width] = useWidth();
  const [over, setOver] = useState<number | null>(null);
  const days = model.length / PER_DAY;
  const [values, forecast] = useMemo(
    () => ([plans.ceiling, plans.forecast] as const).map((t) => Array.from({ length: days }, (_, d) => total(t, battery, d * PER_DAY, (d + 1) * PER_DAY).margin / battery.power)) as [number[], number[]],
    [plans, battery, days],
  );
  const height = 210;
  const y = scaleLinear().domain([Math.min(0, ...values, ...forecast), Math.max(...values, ...forecast, 1)]).range([height - 22, 10]);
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
        <span>{over === null ? "Pale: best possible. Solid: simple forecast" : `${fullDay(when(over))}: ${dollars(forecast[over]!)} of ${dollars(values[over]!)}`}</span>
      </figcaption>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Battery earnings for each day" onPointerMove={move} onPointerDown={move} onPointerLeave={(e) => e.pointerType === "mouse" && setOver(null)}>
          <YAxis y={y} ticks={y.ticks(4)} left={LEFT} right={width - 4} tick={dollars} />
          {values.map((v, d) => {
            const shown = d * PER_DAY < span.to && (d + 1) * PER_DAY > span.from;
            const box = (value: number) => ({ x: x(d) + 1, width: Math.max(1, x(d + 1) - x(d) - 2), y: y(Math.max(0, value)), height: Math.max(0.5, Math.abs(y(value) - y(0))) });
            return (
              <g key={d} fill="var(--fuel-battery)" opacity={over === null ? (shown ? 1 : 0.45) : over === d ? 1 : 0.45}>
                <rect {...box(v)} opacity={0.35} />
                <rect {...box(forecast[d]!)} />
              </g>
            );
          })}
          {values.map((_, d) => d % (width < 420 ? 9 : 7) === 0 && (
            <text key={d} className="tick" x={d > days - 3 ? width - 4 : x(d + 0.5)} y={height - 5} textAnchor={d === 0 ? "start" : d > days - 3 ? "end" : "middle"}>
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
