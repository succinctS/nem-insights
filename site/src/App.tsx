import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { About } from "./about";
import { Capture, CumulativePrice, DayProfile, DurationCurve, Frequency, HeatCalendar, PriceDemand, RegionTable, Spreads } from "./analysis";
import { BatteryPanel, Fleet, Stored } from "./batteryPanel";
import { LINKS, MINUTE, REGIONS, REGION_NAMES, clock, code, dollars, fullDay, load, loadDaily, loadNetwork, nem, percent, whole, type Daily, type Index, type Region } from "./data";
import { PER_DAY, build, buildNetwork, extent, linkUse, mean, spill, summary, type Model, type Network, type Span } from "./model";
import { NetworkView } from "./network";
import { Pages } from "./pages";
import { Choice, Panel } from "./plot";
import { SpillByHour, SpillTable, SpillTimeline } from "./renewables";
import { VIEWS, read, write, type Address, type View } from "./address";
import { SpikesView, spikeId, spikesIn } from "./spikes";
import { Navigator, Timeline } from "./timeline";

const failedText = "The market data could not be loaded. Please try again shortly.";

export function App() {
  const [market, setMarket] = useState<{ index: Index; model: Model } | null>(null);
  const [more, setMore] = useState<{ daily: Daily; network: Network } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const fail = (error: unknown) => {
      console.error(error);
      setFailed(true);
    };
    load().then(({ index, days }) => {
      setMarket({ index, model: build(days) });
      // The first view needs none of this, so it is fetched once that has drawn.
      return Promise.all([loadDaily(), loadNetwork(index.days)]).then(([daily, network]) => setMore({ daily, network: buildNetwork(network) }));
    }).catch(fail);
  }, []);
  if (failed && !market) return <p className="wait">{failedText}</p>;
  if (!market) return <p className="wait">Loading market data…</p>;
  return <Dashboard {...market} more={more} failed={failed} />;
}

const PRESETS = [
  [1, "1 day"],
  [3, "3 days"],
  [7, "7 days"],
  [0, "All"],
] as const;

const TITLES: Record<View, string> = {
  market: "Market",
  network: "Network",
  prices: "Prices",
  renewables: "Wind and solar",
  spikes: "Price spikes",
  batteries: "Batteries",
  data: "Data",
};

function Dashboard({ index, model, more, failed }: { index: Index; model: Model; more: { daily: Daily; network: Network } | null; failed: boolean }) {
  const week = { from: Math.max(0, model.length - 7 * PER_DAY), to: model.length };
  const [address, setAddress] = useState<Address>(() => read(location.hash, model, { view: "market", region: "VIC1", span: week, spike: null }));
  const [scale, setScale] = useState<"log" | "linear">("log");
  const [only, setOnly] = useState<Region | null>(null);
  const { view, region, span, spike } = address;
  const change = (next: Partial<Address>) => setAddress((a) => ({ ...a, ...next }));
  const setRegion = (region: Region) => change({ region });
  const setSpan = (span: Span) => change({ span });
  const go = (next: View, also: Partial<Address> = {}) => {
    change({ view: next, ...also });
    scrollTo({ top: 0 });
  };
  useEffect(() => {
    const hash = write(address, model);
    // Moving between views is a step Back should undo. Dragging the period is not.
    if (hash === location.hash) return;
    const moved = !location.hash.startsWith(`#${address.view}`);
    try {
      history[moved && location.hash ? "pushState" : "replaceState"](null, "", hash);
    } catch {
      // Some embedded viewers refuse. The page works without it.
    }
  }, [address, model]);
  useEffect(() => {
    const back = () => setAddress((a) => read(location.hash, model, a));
    addEventListener("popstate", back);
    return () => removeEventListener("popstate", back);
  }, [model]);

  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    // On a phone the row of views is wider than the screen.
    const row = tabs.current?.firstElementChild;
    const on = row?.querySelector<HTMLElement>("[aria-current]");
    if (row && on) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
  }, [view]);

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
  const open = (day: number) => go("market", { span: { from: day * PER_DAY, to: (day + 1) * PER_DAY } });
  const period = `${fullDay(time(span.from))}${Math.floor(span.from / PER_DAY) !== Math.floor((span.to - 1) / PER_DAY) ? ` to ${fullDay(time(span.to - 1))}` : ""}`;
  const shared = { model, region, span };
  const waiting = <p className="wait">{failed ? failedText : "Loading…"}</p>;
  const navigator = (
    <div className="panel strip">
      <Navigator {...shared} onChange={setSpan} />
    </div>
  );
  const scaleChoice = (
    <Choice
      label="Price scale"
      value={scale}
      onChange={setScale}
      options={[
        ["log", "Log price"],
        ["linear", "Linear"],
      ]}
    />
  );

  const views: Record<View, () => ReactNode> = {
    market: () => (
      <>
        <Panel title={REGION_NAMES[region]} note="Every five-minute dispatch interval. Output is half-hourly." tools={scaleChoice}>
          <Navigator {...shared} onChange={setSpan} />
          <Timeline {...shared} log={scale === "log"} threshold={threshold} />
        </Panel>
        <Panel title="Regions compared" note={`${period}. Prices in $/MWh.`}>
          <RegionTable {...shared} threshold={threshold} onSelect={setRegion} />
        </Panel>
      </>
    ),
    network: () => (
      <>
        {navigator}
        {more ? <NetworkView {...shared} {...more} onRegion={setRegion} /> : waiting}
      </>
    ),
    prices: () => (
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
        <Panel className="wide" title="Price separation between regions" note="Average spread, $/MWh">
          <Spreads {...shared} />
        </Panel>
        <Panel title="Frequency services" note="Average price, $/MW">
          {more ? <Frequency {...shared} daily={more.daily} /> : waiting}
        </Panel>
        {index.cumulative_price_threshold && (
          <Panel className="full" title="Cumulative price" note="Seven days of prices added up">
            <CumulativePrice {...shared} threshold={index.cumulative_price_threshold} />
          </Panel>
        )}
      </div>
    ),
    renewables: () => (
      <>
        {navigator}
        <Panel title="Used and curtailed output" note="Large wind and solar farms, half-hourly">
          <SpillTimeline {...shared} />
        </Panel>
        <div className="grid">
          <Panel className="half" title="Curtailed energy by region" note={period}>
            <SpillTable {...shared} onSelect={setRegion} />
          </Panel>
          <Panel className="half" title="Curtailed output by time of day" note="Average MW">
            <SpillByHour {...shared} />
          </Panel>
          <Panel className="full" title="Capture price by fuel" note="Average price weighted by output">
            <Capture {...shared} />
          </Panel>
        </div>
      </>
    ),
    spikes: () => (more ? <SpikesView {...shared} network={more.network} spikes={index.spikes} cap={index.price_cap} threshold={threshold} only={only} onOnly={setOnly} picked={spike} onPick={(id) => change({ spike: id })} /> : waiting),
    batteries: () => (
      <>
        <Panel title="What a battery could have earned" note={`${period}, energy trading only`} tools={scaleChoice}>
          <BatteryPanel {...shared} log={scale === "log"} />
          <p className="foot">
            The best possible result sees every price ahead, so it is a ceiling. The simple forecast expects each day to look like the median of the seven before it, then reacts to each price as it arrives. The battery starts empty and takes its losses when it sells. Frequency services, network charges, its own effect on price and its capital cost are left out.
          </p>
        </Panel>
        <Panel title="What the real batteries earned" note={`Large batteries in ${REGION_NAMES[region]}, estimated from public output data`}>
          {more ? <Fleet {...shared} daily={more.daily} onSelect={setRegion} /> : waiting}
        </Panel>
        <Panel title="Energy stored" note={REGION_NAMES[region]}>
          <Stored {...shared} />
        </Panel>
      </>
    ),
    data: () => <About {...shared} index={index} />,
  };

  return (
    <>
      <header className="top">
        <div className="wrap">
          <h1>NEM Insights</h1>
          <p>National Electricity Market, five-minute dispatch</p>
          <Pages at="analysis" />
        </div>
      </header>
      <Latest model={model} region={region} onSelect={setRegion} />
      <nav className="tabs" aria-label="Views" ref={tabs}>
        <div className="wrap">
          {VIEWS.map((v) => (
            <a
              key={v}
              href={write({ ...address, view: v, spike: null }, model)}
              aria-current={v === view ? "page" : undefined}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                go(v);
              }}
            >
              {TITLES[v]}
            </a>
          ))}
        </div>
      </nav>
      <div className="controls">
        <div className="wrap">
          {view !== "spikes" && <Choice label="Region" value={region} onChange={setRegion} options={REGIONS.map((r) => [r, code(r), REGION_NAMES[r]])} />}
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
        <h2 className="hidden">{TITLES[view]}</h2>
        {view === "market" && <Findings {...{ model, span, index, network: more?.network ?? null, go }} />}
        {views[view]()}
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

/** What stands out in the period, each worked out from the data and linked to its evidence. */
function Findings({ model, span, index, network, go }: { model: Model; span: Span; index: Index; network: Network | null; go: (view: View, also?: Partial<Address>) => void }) {
  const found = useMemo(() => {
    const averages = REGIONS.map((r) => ({ r, price: mean(model.regions[r].price.subarray(span.from, span.to)) })).sort((a, b) => b.price - a.price);
    const spills = REGIONS.map((r) => ({ r, ...spill(model.regions[r], span) })).sort((a, b) => b.all - a.all)[0]!;
    const spikes = spikesIn(model, index.spikes, span).sort((a, b) => b.peak - a.peak);
    const negative = REGIONS.map((r) => ({ r, below: summary(model.regions[r], span, index.spike_threshold).below })).sort((a, b) => b.below - a.below)[0]!;
    return { dear: averages[0]!, cheap: averages.at(-1)!, spills, spikes, negative };
  }, [model, span, index]);
  const link = useMemo(() => (network ? LINKS.map((l) => ({ ...l, ...linkUse(network[l.id], model.regions[l.from].price, model.regions[l.to].price, span) })).sort((a, b) => b.limited - a.limited)[0]! : null), [network, model, span]);
  const { dear, cheap, spills, spikes, negative } = found;
  const top = spikes[0];
  const items: { head: string; label: string; text: string; to: () => void }[] = [
    top
      ? { head: dollars(top.peak), label: "Highest price, per MWh", text: `${REGION_NAMES[top.region]}, ${fullDay(nem(top.start))}${top.peak >= index.price_cap ? ", the most the market allows" : ""}. ${spikes.length} ${spikes.length === 1 ? "spike" : "spikes"} across the NEM.`, to: () => go("spikes", { spike: spikeId(top) }) }
      : { head: percent(negative.below), label: "Most time below $0", text: `${REGION_NAMES[negative.r]}. No price spiked anywhere.`, to: () => go("prices", { region: negative.r }) },
    { head: dollars(dear.price - cheap.price), label: "Gap between regions, per MWh", text: `${REGION_NAMES[dear.r]} averaged ${dollars(dear.price)} and ${REGION_NAMES[cheap.r]} ${dollars(cheap.price)}.`, to: () => go("prices") },
    { head: percent(spills.share), label: "Wind and solar curtailed", text: `${REGION_NAMES[spills.r]} left ${whole(spills.all / 1000)} GWh unused, the most of any region.`, to: () => go("renewables", { region: spills.r }) },
    link
      ? { head: percent(link.limited), label: `${link.name} at a limit`, text: `The most constrained link. It joins ${REGION_NAMES[link.from]} and ${REGION_NAMES[link.to]}.`, to: () => go("network") }
      : { head: "–", label: "Most constrained link", text: "Loading…", to: () => go("network") },
  ];
  return (
    <section className="findings" aria-label="What stands out">
      {items.map((i) => (
        <button key={i.label} type="button" onClick={i.to}>
          <span>{i.label}</span>
          <b>{i.head}</b>
          <small>{i.text}</small>
        </button>
      ))}
    </section>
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
