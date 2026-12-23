import { useEffect, useMemo, useState } from "react";
import { Capture, DayProfile, DurationCurve, HeatCalendar, PriceDemand, RegionTable, Spikes, Spreads } from "./analysis";
import { BatteryPanel } from "./batteryPanel";
import { MINUTE, REGIONS, REGION_NAMES, clock, code, dollars, fullDay, load, nem, whole, type Index, type Region } from "./data";
import { PER_DAY, build, extent, type Model, type Span } from "./model";
import { Choice, Panel } from "./plot";
import { Navigator, Timeline } from "./timeline";

export function App() {
  const [market, setMarket] = useState<{ index: Index; model: Model } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    load().then(
      ({ index, days }) => setMarket({ index, model: build(days) }),
      (error: unknown) => {
        console.error(error);
        setFailed(true);
      },
    );
  }, []);
  if (failed) return <p className="wait">The market data could not be loaded. Please try again shortly.</p>;
  if (!market) return <p className="wait">Loading market data…</p>;
  return <Dashboard {...market} />;
}

const PRESETS = [
  [1, "1 day"],
  [3, "3 days"],
  [7, "7 days"],
  [0, "All"],
] as const;

function Dashboard({ index, model }: { index: Index; model: Model }) {
  const [region, setRegion] = useState<Region>("VIC1");
  const [span, setSpan] = useState<Span>({ from: Math.max(0, model.length - 7 * PER_DAY), to: model.length });
  const [scale, setScale] = useState<"log" | "linear">("log");
  const threshold = index.spike_threshold;
  const time = (n: number) => model.start + n * 5 * MINUTE;
  const size = span.to - span.from;
  const preset = size === model.length ? 0 : (PRESETS.find(([d]) => d * PER_DAY === size)?.[0] ?? null);
  const choose = (days: number) => {
    if (!days) return setSpan({ from: 0, to: model.length });
    const to = Math.min(model.length, Math.max(days * PER_DAY, Math.ceil(span.to / PER_DAY) * PER_DAY));
    setSpan({ from: to - days * PER_DAY, to });
  };
  const step = (by: number) => {
    const from = Math.max(0, Math.min(model.length - size, span.from + by * size));
    setSpan({ from, to: from + size });
  };
  const open = (day: number) => {
    setSpan({ from: day * PER_DAY, to: (day + 1) * PER_DAY });
    document.getElementById("market")?.scrollIntoView();
  };
  const period = `${fullDay(time(span.from))}${size > PER_DAY || span.from % PER_DAY ? ` to ${fullDay(time(span.to - 1))}` : ""}`;
  const shared = { model, region, span };

  return (
    <>
      <header className="top">
        <div className="wrap">
          <h1>NEM Insights</h1>
          <p>National Electricity Market, five-minute dispatch</p>
          <nav aria-label="Sections">
            <a href="#market">Market</a>
            <a href="#analysis">Analysis</a>
            <a href="#battery">Battery</a>
            <a href="#data">Data</a>
          </nav>
        </div>
      </header>
      <Latest model={model} region={region} onSelect={setRegion} />

      <div className="bar">
        <div className="wrap">
          <Choice label="Region" value={region} onChange={setRegion} options={REGIONS.map((r) => [r, code(r), REGION_NAMES[r]])} />
          <Choice label="Period" value={preset} onChange={choose} options={PRESETS} />
          <div className="step">
            <button type="button" aria-label="Earlier" disabled={span.from === 0} onClick={() => step(-1)}>
              ‹
            </button>
            <span>{period}</span>
            <button type="button" aria-label="Later" disabled={span.to === model.length} onClick={() => step(1)}>
              ›
            </button>
          </div>
        </div>
      </div>

      <main className="wrap">
        <Panel
          id="market"
          title={REGION_NAMES[region]}
          note="Every five-minute dispatch interval. Output is half-hourly."
          tools={
            <Choice
              label="Price scale"
              value={scale}
              onChange={setScale}
              options={[
                ["log", "Log price"],
                ["linear", "Linear"],
              ]}
            />
          }
        >
          <Navigator {...shared} onChange={setSpan} />
          <Timeline {...shared} log={scale === "log"} threshold={threshold} />
        </Panel>

        <Panel title="Regions compared" note={`${period}. Prices in $/MWh.`}>
          <RegionTable {...shared} threshold={threshold} onSelect={setRegion} />
        </Panel>

        <h2 id="analysis">
          Analysis <span>{REGION_NAMES[region]}</span>
        </h2>
        <div className="grid">
          <Panel className="wide" title="Price by day and time" note={`Every five minutes, all ${model.length / PER_DAY} days`}>
            <HeatCalendar {...shared} onPick={open} />
          </Panel>
          <Panel title="Price duration curve" note="How often prices reach each level">
            <DurationCurve {...shared} />
          </Panel>
          <Panel title="Shape of the day" note="By half hour">
            <DayProfile {...shared} />
          </Panel>
          <Panel className="wide" title="Price against residual demand" note="Demand left after wind and grid solar">
            <PriceDemand {...shared} />
          </Panel>
          <Panel className="half" title="Capture price by fuel" note="Average price weighted by output">
            <Capture {...shared} />
          </Panel>
          <Panel className="half" title="Price separation between regions" note="Average spread, $/MWh">
            <Spreads {...shared} />
          </Panel>
          <Panel className="full" title="Price spikes" note={`Unbroken runs at ${dollars(threshold)}/MWh or more, the strike of a standard cap contract`}>
            <Spikes {...shared} index={index} onPick={open} />
          </Panel>
        </div>

        <h2 id="battery">
          Battery arbitrage <span>{REGION_NAMES[region]}</span>
        </h2>
        <Panel title="Best possible trading with perfect foresight" note={period}>
          <BatteryPanel {...shared} log={scale === "log"} />
          <p className="foot">
            A ceiling, not a forecast. The battery starts the {model.length / PER_DAY} days empty, trades only energy, and takes its losses when it sells. Frequency services, network charges, bidding limits, its own effect on price and its capital cost are left out.
          </p>
        </Panel>

        <h2 id="data">Data and method</h2>
        <About index={index} />
      </main>
      <footer>
        <div className="wrap">
          <p>{index.attribution} Processed by NEM Insights.</p>
          <p>Independent of AEMO and not endorsed by it. Not for trading, settlement or operational decisions.</p>
          <p>Succinct Software, Brisbane</p>
        </div>
      </footer>
    </>
  );
}

/** The newest interval in every region. */
function Latest({ model, region, onSelect }: { model: Model; region: Region; onSelect: (region: Region) => void }) {
  const last = useMemo(() => {
    for (let n = model.length - 1; n >= 0; n--) if (REGIONS.every((r) => !Number.isNaN(model.regions[r].price[n]!))) return n;
    return 0;
  }, [model]);
  const end = model.start + (last + 1) * 5 * MINUTE;
  return (
    <div className="latest">
      <div className="wrap">
        <p>
          Latest loaded interval
          <b>
            {fullDay(end - MINUTE)}, {clock(end - 5 * MINUTE)}
          </b>
        </p>
        {REGIONS.map((r) => {
          const s = model.regions[r];
          const price = s.price[last]!;
          const [, high] = extent(s.price.subarray(Math.max(0, last - PER_DAY + 1), last + 1));
          return (
            <button key={r} type="button" aria-pressed={r === region} onClick={() => onSelect(r)}>
              <span>{code(r)}</span>
              <b className={price < 0 ? "cheap" : ""}>{dollars(price, 2)}</b>
              <small>{whole(s.demand[last]!)} MW</small>
              <small>24 h high {dollars(high)}</small>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function About({ index }: { index: Index }) {
  const passed = index.runs.reduce((a, r) => a + r.passed, 0);
  const total = index.runs.reduce((a, r) => a + r.total, 0);
  const updated = Date.parse(index.exported_at) + 600 * MINUTE;
  const warnings = index.runs.filter((r) => r.notes.length);
  return (
    <div className="grid">
      <Panel className="half" title="Source and definitions">
        <dl className="terms">
          <dt>Source</dt>
          <dd>AEMO's public NEMWeb reports: dispatch prices and demand, unit output, rooftop solar estimates and generator details. The original files are kept unchanged.</dd>
          <dt>Time</dt>
          <dd>NEM time, which is AEST all year. Times show when an interval starts.</dd>
          <dt>Grid demand</dt>
          <dd>Demand met through the grid. Rooftop solar has already reduced it.</dd>
          <dt>Residual demand</dt>
          <dd>Grid demand less wind and grid solar. Coal, gas, hydro, batteries and imports have to meet it.</dd>
          <dt>Rooftop solar</dt>
          <dd>An estimate by AEMO for each half hour, not a meter reading.</dd>
          <dt>Gas and other</dt>
          <dd>Includes diesel and bioenergy.</dd>
        </dl>
      </Panel>
      <Panel className="half" title="Quality checks" note={`${passed} of ${total} passed. Updated ${fullDay(updated)}, ${clock(updated)}.`}>
        <ul className="checks" aria-label="Checks by day">
          {index.runs.map((r) => (
            <li key={r.date} className={r.passed < r.total ? "warn" : ""} title={`${fullDay(nem(r.date))}: ${r.passed} of ${r.total} passed`}>
              {new Date(nem(r.date)).getUTCDate()}
            </li>
          ))}
        </ul>
        <p className="foot">
          Each day is checked for missing intervals, prices outside the legal limits, generators with no known fuel, and a mismatch between supply and demand. A day with an error is not shown. {warnings.length > 0 && "Days marked with a line have a warning:"}
        </p>
        {warnings.length > 0 && (
          <ul className="warnings">
            {warnings.map((r) => (
              <li key={r.date}>
                <b>{fullDay(nem(r.date))}</b> {r.notes.join(", ")}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

