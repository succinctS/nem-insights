import { scaleLinear } from "d3-scale";
import { area } from "d3-shape";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { trade, type Battery } from "./battery";
import { HeatStrip, LineChart, PRICE_BANDS, StackChart, spikeWhen } from "./charts";
import { FUELS, REGIONS, REGION_NAMES, clock, halfHourly, load, longDay, mean, money, nem, series, shortDay, weekday, whole, type Day, type Market, type Point, type Region } from "./data";

export function App() {
  const [market, setMarket] = useState<Market | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    load().then(setMarket, (error: unknown) => {
      console.error(error);
      setFailed(true);
    });
  }, []);
  if (failed) return <p className="wait">The market data could not be loaded. Please try again shortly.</p>;
  if (!market) return <p className="wait">Loading the latest market data…</p>;
  return <Dashboard market={market} />;
}

function Dashboard({ market: { index, days } }: { market: Market }) {
  const peak = useMemo(() => findPeak(days), [days]);
  const [region, setRegion] = useState<Region>(peak.region);
  const [date, setDate] = useState("");
  const shown = useMemo(() => (date ? days.filter((d) => d.date === date) : days), [days, date]);
  const heat = useMemo(
    () => Object.fromEntries(REGIONS.map((r) => [r, halfHourly(series(days, (d) => d.price[r], 5))])) as Record<Region, Point[]>,
    [days],
  );
  const price = useMemo(() => series(shown, (d) => d.price[region], 5), [shown, region]);
  const demand = useMemo(() => series(shown, (d) => d.demand[region], 5), [shown, region]);
  const capped = peak.value >= index.price_cap - 0.01;
  const first = nem(days[0]!.date);
  const last = nem(days.at(-1)!.date);
  const period = date ? longDay(nem(date)) : `${shortDay(first)} to ${shortDay(last)}`;

  return (
    <>
      <header className="hero">
        <div className="wrap">
          <nav aria-label="Sections">
            <b>NEM insights</b>
            <div className="scroll">
              <a href="#price">Price</a>
              <a href="#fuel">Fuel mix</a>
              <a href="#spikes">Spikes</a>
              <a href="#battery">Battery</a>
              <a href="#about">Data</a>
            </div>
          </nav>
          <h1>
            {REGION_NAMES[peak.region]} hit {capped ? `the ${money(peak.value)} market price cap` : `${money(peak.value)} a megawatt hour`} on{" "}
            {longDay(peak.time - 1).split(" ")[0]!.replace(",", "")}
          </h1>
          <p>
            Wholesale prices in Australia's National Electricity Market, {shortDay(first)} to {shortDay(last)}. {capped && "The cap is the highest price per megawatt hour the rules allow. "}
            Each cell is a half-hour average.
          </p>
          <HeatStrip rows={heat} selected={region} onSelect={setRegion} />
          <ul className="legend" aria-label="Price per megawatt hour">
            {PRICE_BANDS.map((b) => (
              <li key={b.label}>
                <i style={{ background: b.colour }} />
                {b.label}
              </li>
            ))}
          </ul>
        </div>
      </header>

      <div className="filters">
        <div className="wrap">
          <Choice label="Region" value={region} onChange={setRegion} options={REGIONS.map((r) => [r, r.slice(0, -1), REGION_NAMES[r]])} />
          <label className="pick">
            <span className="sr">Dates</span>
            <select id="dates" value={date} onChange={(e) => setDate(e.target.value)}>
              <option value="">
                All {days.length} days
              </option>
              {[...days].reverse().map((d) => (
                <option key={d.date} value={d.date}>
                  {weekday(nem(d.date))}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <main className="wrap">
        <PriceDemand region={region} period={period} price={price} demand={demand} threshold={index.spike_threshold} />
        <FuelMix region={region} period={period} days={shown} />
        <Spikes market={{ index, days }} region={region} date={date} />
        <BatteryCalculator region={region} period={period} price={price} threshold={index.spike_threshold} />
        <About market={{ index, days }} />
      </main>
      <footer>
        <div className="wrap">
          <p>{index.attribution} Processed by NEM insights, an independent project not affiliated with or endorsed by AEMO. Not for trading, settlement or operational decisions.</p>
          <p>Built by Succinct Software, Brisbane.</p>
        </div>
      </footer>
    </>
  );
}

function findPeak(days: Day[]) {
  let best = { region: REGIONS[0] as Region, value: -Infinity, time: 0 };
  for (const region of REGIONS)
    for (const p of series(days, (d) => d.price[region], 5)) if (p.value !== null && p.value > best.value) best = { region, value: p.value, time: p.time };
  return best;
}

function Choice<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (value: T) => void; options: [T, string, string?][] }) {
  return (
    <div className="choice" role="group" aria-label={label}>
      {options.map(([key, text, title]) => (
        <button key={key} type="button" aria-pressed={key === value} aria-label={title} title={title} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

function Figures({ items }: { items: [string, string][] }) {
  return (
    <dl className="figures">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Table({ title, head, rows }: { title: string; head: string[]; rows: () => string[][] }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{title}</summary>
      {open && (
        <div className="scroll table" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {head.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows().map((r) => (
                <tr key={r[0]}>
                  {r.map((c, n) => (
                    <td key={head[n]}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

/** Down to the lowest price, and up to a round number or the limit. */
function priceDomain(prices: number[], limit = Infinity): [number, number] {
  const [, top] = scaleLinear().domain([0, Math.max(10, ...prices)]).nice(5).domain() as [number, number];
  return [Math.min(0, ...prices), Math.min(limit, top)];
}

const known = (points: Point[]) => points.flatMap((p) => (p.value === null ? [] : [p.value]));
const stamp = (time: number) => `${weekday(time)}, ${clock(time)}`;

function PriceDemand({ region, period, price, demand, threshold }: { region: Region; period: string; price: Point[]; demand: Point[]; threshold: number }) {
  const prices = known(price);
  const [picked, setZoom] = useState<"all" | "low" | null>(null);
  const zoom = picked ?? (Math.max(...prices) > 10 * threshold ? "low" : "all");
  const demands = known(demand);
  const full = priceDomain(prices);
  const domain = zoom === "all" ? full : priceDomain(prices, threshold);
  const demandDomain = scaleLinear().domain([Math.min(0, ...demands), Math.max(...demands)]).nice(5).domain() as [number, number];
  return (
    <section id="price">
      <h2>Price and demand in {REGION_NAMES[region]}</h2>
      <p className="sub">Every five-minute interval, {period}</p>
      <Figures
        items={[
          ["Average price", `${money(mean(prices)!)}/MWh`],
          ["Highest price", `${money(Math.max(...prices))}/MWh`],
          ["Time below $0", `${whole((100 * prices.filter((p) => p < 0).length) / prices.length)}%`],
          ["Peak demand", `${whole(Math.max(...demands))} MW`],
        ]}
      />
      <div className="row">
        <h3>Price, $/MWh</h3>
        {full[1] > threshold && (
          <Choice
            label="Price scale"
            value={zoom}
            onChange={setZoom}
            options={[
              ["all", "Full range"],
              ["low", `Up to ${money(threshold)}`],
            ]}
          />
        )}
      </div>
      <LineChart
        label={`Price in ${REGION_NAMES[region]}`}
        name="Price per MWh"
        unit=""
        points={price}
        clip
        colour="var(--price)"
        height={300}
        domain={domain}
        tick={money}
        reference={zoom === "all" ? { value: threshold, label: `Spike threshold, ${money(threshold)}` } : undefined}
        peak={(v) => (zoom === "low" && v > threshold ? `Peak ${money(v)}, off the scale` : money(v))}
      />
      <h3>Demand, MW</h3>
      <LineChart
        label={`Demand in ${REGION_NAMES[region]}`}
        name="Grid demand"
        unit=" MW"
        points={demand}
        colour="var(--demand)"
        height={220}
        domain={demandDomain}
        tick={whole}
        peak={(v) => `${whole(v)} MW`}
      />
      <Table
        title="Half-hourly averages as a table"
        head={["Half hour ending", "Price, $/MWh", "Demand, MW"]}
        rows={() => {
          const megawatts = halfHourly(demand);
          return halfHourly(price).flatMap((p, n) => (p.value === null ? [] : [[stamp(p.time), p.value.toFixed(2), whole(megawatts[n]!.value ?? 0)]]));
        }}
      />
    </section>
  );
}

function FuelMix({ region, period, days }: { region: Region; period: string; days: Day[] }) {
  const [scope, setScope] = useState<"region" | "nem">("region");
  const regions = scope === "nem" ? REGIONS : [region];
  const { times, layers, charging, share, discharged } = useMemo(() => {
    const total = (pick: (day: Day, r: Region) => (number | null)[] | undefined) =>
      regions.map((r) => series(days, (d) => pick(d, r), 30)).reduce((a, b) => a.map((p, n) => ({ time: p.time, value: p.value === null && b[n]!.value === null ? null : (p.value ?? 0) + (b[n]!.value ?? 0) })));
    const all = FUELS.map((f) => {
      const parts = f.groups.map((g) => total((d, r) => d.fuel[r][g]));
      return parts.reduce((a, b) => a.map((p, n) => ({ time: p.time, value: (p.value ?? 0) + (b[n]!.value ?? 0) })));
    });
    const demand = total((d, r) => halfHourly(series([d], (x) => x.demand[r], 5)).map((p) => p.value));
    const keep = demand.flatMap((p, n) => (p.value === null ? [] : [n]));
    const layers = FUELS.map((f, i) => ({ name: f.name, colour: f.colour, values: keep.map((n) => all[i]![n]!.value ?? 0) })).filter((l) => Math.max(...l.values) >= 1);
    const charged = total((d, r) => d.charging[r]);
    const energy = layers.map((l) => l.values.reduce((a, b) => a + b, 0) / 2000);
    // Battery output was generated earlier by something else, so it is not counted as a source.
    const sources = layers.map((l, n) => ({ ...l, energy: energy[n]! })).filter((l) => l.name !== "Battery");
    const sum = sources.reduce((a, s) => a + s.energy, 0);
    return {
      times: keep.map((n) => demand[n]!.time),
      layers,
      charging: keep.map((n) => Math.min(0, charged[n]!.value ?? 0)),
      share: sources.map((s) => ({ ...s, share: (100 * s.energy) / sum })),
      discharged: energy[layers.findIndex((l) => l.name === "Battery")] ?? 0,
    };
  }, [days, region, scope]);
  const renewable = share.filter((s) => ["Hydro", "Wind", "Grid solar", "Rooftop solar"].includes(s.name)).reduce((a, s) => a + s.share, 0);
  const place = scope === "nem" ? "across the NEM" : `in ${REGION_NAMES[region]}`;
  return (
    <section id="fuel">
      <h2>
        Wind, sun and water made {whole(renewable)}% of the power generated {place}
      </h2>
      <p className="sub">Output by fuel, half-hourly averages, {period}. Batteries charging show below zero.</p>
      <Choice
        label="Area"
        value={scope}
        onChange={setScope}
        options={[
          ["region", REGION_NAMES[region]],
          ["nem", "Whole NEM"],
        ]}
      />
      <ul className="shares">
        {[...share]
          .sort((a, b) => b.share - a.share)
          .map((s) => (
            <li key={s.name}>
              <span>
                <i style={{ background: s.colour }} />
                {s.name}
              </span>
              <div>
                <b style={{ width: `${s.share / Math.max(...share.map((o) => o.share)) * 100}%`, background: s.colour }} />
              </div>
              <strong>{s.share < 1 ? "<1" : whole(s.share)}%</strong>
            </li>
          ))}
      </ul>
      {discharged > 0 && (
        <p className="stored">
          <i style={{ background: "var(--fuel-battery)" }} />
          <span>
            <b>Batteries</b> returned {discharged < 10 ? discharged.toFixed(1) : whole(discharged)} GWh. That energy was generated earlier, so it is not counted in the shares.
          </span>
        </p>
      )}
      <h3>Output, MW</h3>
      <StackChart label={`Output by fuel ${place}`} times={times} layers={layers} charging={charging} height={360} />
      <p className="note">
        Rooftop solar is AEMO's half-hourly estimate. Other fuels are metered output from generating units. "Gas and other" includes diesel and bioenergy. Imports from other regions are not shown.
      </p>
      <Table
        title="Half-hourly output as a table, MW"
        head={["Half hour ending", ...layers.map((l) => l.name), "Battery charging"]}
        rows={() => times.map((t, n) => [stamp(t), ...layers.map((l) => whole(l.values[n]!)), whole(-charging[n]!)])}
      />
    </section>
  );
}

function Spikes({ market: { index }, region, date }: { market: Market; region: Region; date: string }) {
  const [all, setAll] = useState(false);
  const inDates = index.spikes.filter((s) => !date || s.start.startsWith(date));
  const here = inDates.filter((s) => s.region === region);
  const list = [...inDates].sort((a, b) => b.peak - a.peak);
  const visible = all ? list : list.slice(0, 8);
  const top = Math.max(...list.map((s) => s.peak), 1);
  const minutes = here.reduce((a, s) => a + s.minutes, 0);
  return (
    <section id="spikes">
      <h2>
        {here.length ? `${REGION_NAMES[region]} spent ${duration(minutes)} at ${money(index.spike_threshold)} or more` : `No price spikes in ${REGION_NAMES[region]}`}
      </h2>
      <p className="sub">
        A spike is an unbroken run at {money(index.spike_threshold)}/MWh or more, the strike price of a standard cap contract. {inDates.length} across all regions, highest first.
      </p>
      {list.length > 0 && (
        <ol className="events">
          {visible.map((s) => (
            <li key={s.region + s.start} className={s.region === region ? "on" : ""}>
              <strong>{REGION_NAMES[s.region]}</strong>
              <span>{spikeWhen(s.start, s.end)}</span>
              <span>{duration(s.minutes)}</span>
              <div>
                <b style={{ width: `${(100 * s.peak) / top}%` }} />
              </div>
              <strong>{money(s.peak)}</strong>
            </li>
          ))}
        </ol>
      )}
      {list.length > 8 && (
        <button type="button" className="more" onClick={() => setAll(!all)}>
          {all ? "Show the highest 8" : `Show all ${list.length}`}
        </button>
      )}
    </section>
  );
}

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return [hours && `${hours}\u00a0h`, minutes % 60 && `${minutes % 60}\u00a0min`].filter(Boolean).join(" ") || "0\u00a0min";
}

const DEFAULTS: Battery = { power: 100, hours: 2, efficiency: 0.85, wear: 20 };

function BatteryCalculator({ region, period, price, threshold }: { region: Region; period: string; price: Point[]; threshold: number }) {
  const [battery, setBattery] = useState(DEFAULTS);
  const set = (change: Partial<Battery>) => setBattery((b) => ({ ...b, ...change }));
  const result = useMemo(() => trade(price.map((p) => p.value), battery), [price, battery]);
  const days = price.length / 288;
  const margin = result.revenue - result.wearCost;
  const prices = known(price);
  const offScale = Math.max(...prices) > 10 * threshold;
  const domain = priceDomain(prices, offScale ? threshold : undefined);
  const capacity = battery.power * battery.hours;
  const step = 5 * 60_000;
  const actions = { "1": "Charging", "-1": "Discharging", "0": "Idle" } as Record<string, string>;
  return (
    <section id="battery" className="battery">
      <h2>
        A {whole(battery.power)} MW, {battery.hours}-hour battery could have earned up to {money(margin)}
      </h2>
      <p className="sub">
        Buying and selling energy in {REGION_NAMES[region]}, {period}, with perfect hindsight and after wear
      </p>
      <form onSubmit={(e) => e.preventDefault()}>
        <Slider id="power" label="Power" value={battery.power} min={5} max={500} step={5} show={(v) => `${whole(v)} MW`} onChange={(power) => set({ power })} />
        <Slider id="hours" label="Storage" value={battery.hours} min={1} max={8} step={1} show={(v) => `${v} h`} onChange={(hours) => set({ hours })} />
        <Slider id="efficiency" label="Round-trip efficiency" value={Math.round(battery.efficiency * 100)} min={60} max={95} step={1} show={(v) => `${v}%`} onChange={(v) => set({ efficiency: v / 100 })} />
        <Slider id="wear" label="Wear cost, per MWh sold" value={battery.wear} min={0} max={100} step={5} show={money} onChange={(wear) => set({ wear })} />
      </form>
      <Figures
        items={[
          ["Earned per MW per day", money(margin / battery.power / days)],
          ["Energy sold", `${whole(result.sold)} MWh`],
          ["Average bought / sold", result.sellPrice === null ? "No trades" : `${money(result.buyPrice!)} / ${money(result.sellPrice)}`],
          ["Full cycles per day", (result.cycles / days).toFixed(1)],
        ]}
      />
      <h3>Price and trades, $/MWh{offScale && ` (prices above ${money(threshold)} run along the top)`}</h3>
      <ul className="legend">
        <li>
          <i style={{ background: "var(--charge)" }} />
          Charging
        </li>
        <li>
          <i style={{ background: "var(--discharge)" }} />
          Discharging
        </li>
      </ul>
      <LineChart
        label="Price, with the intervals when the battery charges and discharges"
        name="Price per MWh"
        unit=""
        points={price}
        clip
        colour="var(--ink)"
        height={260}
        domain={domain}
        tick={money}
        extra={(n) => [
          { label: "", value: actions[String(result.action[n])]! },
          { label: "stored", value: `${whole(result.stored[n]!)} MWh` },
        ]}
        overlay={(x, y) =>
          runs(result.action).map(({ from, to, action }) => (
            <rect
              key={from}
              x={x(price[from]!.time - step)}
              width={Math.max(1.5, x(price[to]!.time) - x(price[from]!.time - step))}
              y={y(domain[1])}
              height={y(domain[0]) - y(domain[1])}
              fill={action === 1 ? "var(--charge)" : "var(--discharge)"}
              opacity={0.32}
            />
          ))
        }
      />
      <h3>Energy stored, MWh</h3>
      <LineChart
        label="Energy stored in the battery"
        name="stored"
        unit=" MWh"
        points={price.map((p, n) => ({ time: p.time, value: result.stored[n]! }))}
        colour="var(--fuel-battery)"
        height={150}
        domain={[0, capacity]}
        tick={whole}
        overlay={(x, y) => (
          <path
            fill="var(--fuel-battery)"
            opacity={0.12}
            d={
              area<number>()
                .x((_, n) => x(price[n]!.time))
                .y0(y(0))
                .y1((v) => y(v))(result.stored) ?? ""
            }
          />
        )}
      />
      <p className="note">
        This is a ceiling, not a forecast. A real battery cannot see future prices, and also earns from frequency services. Network charges, bidding limits, its own effect on price and the cost of building it are left out. It starts empty.
      </p>
    </section>
  );
}

function runs(action: Int8Array) {
  const found: { from: number; to: number; action: number }[] = [];
  action.forEach((a, n) => {
    const last = found.at(-1);
    if (a === 0) return;
    if (last && last.to === n - 1 && last.action === a) last.to = n;
    else found.push({ from: n, to: n, action: a });
  });
  return found;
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

function About({ market: { index } }: { market: Market }): ReactNode {
  const passed = index.runs.reduce((a, r) => a + r.passed, 0);
  const total = index.runs.reduce((a, r) => a + r.total, 0);
  const updated = Date.parse(index.exported_at) + 10 * 3_600_000;
  return (
    <section id="about">
      <h2>
        {passed === total ? `All ${total}` : `${passed} of ${total}`} data quality checks passed
      </h2>
      <p className="sub">
        Updated {longDay(updated)} at {clock(updated)}. All times are NEM time (AEST, no daylight saving).
      </p>
      <div className="about">
        <p>
          Files that AEMO publishes every five minutes are downloaded once and kept unchanged. Each day is rebuilt from those originals, then checked for missing intervals, impossible prices, unknown generators and a mismatch between supply and demand. A day that fails is not published.
        </p>
        <ul className="runs">
          {index.runs.map((r) => (
            <li key={r.date}>
              <span>{weekday(nem(r.date))}</span>
              <strong>
                {r.passed} of {r.total} passed
              </strong>
              {r.notes.length > 0 && <small>Warning: {r.notes.join(", ")}</small>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
