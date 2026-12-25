import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { REGIONS, REGION_NAMES, clock, dollars, fullDay, percent, whole, type Region } from "./data";
import { BATTERY, CORRIDORS, LAST, LATE, ROOFTOP, SLOTS, age, ago, bar, endOf, headline, mix, moments, narration, nearest, parse, renewable, slotOf, solar, step, story, tense, trade, usual, usualDemand, type Live, type LiveFile, type LiveRegion, type Moment } from "./live";
import { LiveChart, sharedPriceScale } from "./liveChart";
import { Pages } from "./pages";
import { fillTo, path, useWidth } from "./plot";
import { Globe, Scene } from "./scene";
import { TimeMachine } from "./timeMachine";

const EVERY = 60_000;

/** The newest file, asked for again each minute while the page is on screen. */
function useLive() {
  const [live, setLive] = useState<Live | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let stopped = false;
    const get = async () => {
      setNow(Date.now());
      if (document.hidden) return;
      try {
        // "no-cache" still asks the server, but an unchanged file is not sent again.
        const response = await fetch("./data/live.json", { cache: "no-cache" });
        if (!response.ok) throw new Error(`live.json: ${response.status}`);
        const next = parse((await response.json()) as LiveFile);
        if (stopped) return;
        // Compare the export, not the interval: output can arrive after the price it belongs to.
        setLive((was) => (was?.exported === next.exported ? was : next));
        setFailed(false);
      } catch (error) {
        console.warn(error);
        if (!stopped) setFailed(true);
      }
    };
    void get();
    const timer = setInterval(get, EVERY);
    document.addEventListener("visibilitychange", get);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", get);
    };
  }, []);
  return { live, failed, now };
}

/** The chosen region, kept after the # so a link can carry it. */
function useRegion() {
  const read = () => REGIONS.find((r) => r === location.hash.slice(1)) ?? nearest();
  const [region, setRegion] = useState<Region>(read);
  useEffect(() => {
    const change = () => setRegion(read());
    addEventListener("hashchange", change);
    return () => removeEventListener("hashchange", change);
  }, []);
  const choose = useCallback((next: Region) => {
    history.replaceState(null, "", `#${next}`);
    setRegion(next);
  }, []);
  return [region, choose] as const;
}

/** The time the whole page shows. Until someone moves it, it follows the newest interval. */
function useTime(live: Live, stops: Moment[]) {
  const [time, setTime] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const n = time === null ? LAST : slotOf(live, time);
  const go = useCallback((to: number) => setTime(to === LAST ? null : endOf(live, to)), [live]);
  useEffect(() => {
    if (!playing) return;
    // It hurries through the ordinary hours and rests at each turning point, long enough to read it.
    const wait = n === LAST || stops.some((m) => m.n === n) ? 2600 : n < LAST ? 45 : 170;
    const timer = setTimeout(() => {
      if (n < live.length - 1) return go(step(live, n, 1));
      setPlaying(false);
      setTime(null);
    }, wait);
    return () => clearTimeout(timer);
  }, [playing, n, live, go, stops]);
  const move = useCallback(
    (to: number) => {
      setPlaying(false);
      go(to);
    },
    [go],
  );
  const play = () => {
    if (!playing && (n === LAST || n === live.length - 1)) go(0);
    setPlaying(!playing);
  };
  return { n, playing, move, play };
}

export function LivePage() {
  const { live, failed, now } = useLive();
  return (
    <>
      <header className="top">
        <div className="wrap">
          <p className="brand">NEM Insights</p>
          <Pages at="live" />
        </div>
      </header>
      {live ? (
        <Board live={live} now={now} failed={failed} />
      ) : (
        <main className="hero">
          <p className="wrap waiting" role="status">
            {failed ? "The market data could not be loaded. Trying again each minute." : "Loading the latest market data…"}
          </p>
        </main>
      )}
      <footer>
        <div className="wrap">
          <p>{live?.attribution ?? "Source: AEMO, NEMWeb reports."} Processed by NEM Insights.</p>
          <p>Independent of AEMO and not endorsed by it. Not for trading, settlement or operational decisions.</p>
          <p>Succinct Software, Brisbane</p>
        </div>
      </footer>
    </>
  );
}

function Board({ live, now, failed }: { live: Live; now: number; failed: boolean }) {
  const [region, choose] = useRegion();
  const found = useMemo(() => moments(live), [live]);
  const { n, playing, move, play } = useTime(live, found);
  // What is further down the page catches up when the map has been drawn, so a replay stays smooth.
  const settled = useDeferredValue(n);
  const stage = useRef<HTMLDivElement>(null);
  const [peek, setPeek] = useState<number | null>(null);
  useEffect(() => {
    document.title = `${dollars(live.regions[region].price[LAST]!)} ${REGION_NAMES[region]}, live electricity price | NEM Insights`;
  }, [live, region]);
  return (
    <main>
      <div className="hero">
        <div className="stage" ref={stage}>
          <Globe live={live} n={n} scene={stage} />
          <div className="wrap">
            <div className="words">
              <Status live={live} n={n} now={now} failed={failed} />
              <h1>{playing ? narration(live, found, n) : headline(live, n)}</h1>
              {playing ? <Passing live={live} n={n} /> : <p className="story">{story(live, n).join(" ")}</p>}
            </div>
            <Scene live={live} n={n} region={region} onSelect={choose} />
          </div>
        </div>
        <TimeMachine
          live={live}
          region={region}
          n={n}
          playing={playing}
          moments={found}
          onTime={move}
          onPlay={play}
          onMoment={(m) => {
            move(m.n);
            if (m.region) choose(m.region);
          }}
          onRegion={choose}
        />
      </div>
      <div className="wrap below">
        <Regions live={live} n={settled} region={region} onSelect={choose} />
        <section className="panel" aria-labelledby="detail">
          <header>
            <h2 id="detail">{REGION_NAMES[region]}</h2>
            <p>
              The last 24 hours{live.issued !== null && ", then AEMO's forecast as a dashed line"}.
              {live.usual && ` The grey band is the usual range for the time of day: the middle 80% of the last ${live.usual.days} days.`}
            </p>
          </header>
          <div className="detail">
            <LiveChart live={live} region={region} n={settled} peek={peek} onPeek={setPeek} onTime={move} />
            <Reading live={live} region={region} n={peek ?? settled} />
          </div>
        </section>
        <Notes live={live} />
      </div>
    </main>
  );
}

/** A few figures that hold still on the page while a replay changes them. */
function Passing({ live, n }: { live: Live; n: number }) {
  const { market } = live;
  const m = n === LAST ? market.metered : n;
  const middle = usualDemand(live, n);
  const figures: [string, string][] = [["Demand", `${whole(market.demand[n]!)} MW`]];
  if (n <= LAST) figures.push(["Renewable", percent(renewable(market, m))], ["Solar", `${whole(solar(market, m))} MW`]);
  else if (middle) figures.push(["Usual for the time", `${whole(middle)} MW`]);
  return (
    <dl className="passing">
      {figures.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Status({ live, n, now, failed }: { live: Live; n: number; now: number; failed: boolean }) {
  const minutes = age(live, now);
  const when = tense(n);
  const kind = when === "now" ? (minutes > LATE ? "late" : "live") : when;
  const time = endOf(live, n);
  // Most visitors in summer are an hour ahead of NEM time, so show both clocks when they differ.
  const elsewhere = new Date(now).getTimezoneOffset() !== -600;
  const local = new Date(time - 600 * 60_000).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (
    <p className={`status ${kind}`}>
      <b>{{ live: "Live", late: "Delayed", then: "Earlier", ahead: "Forecast" }[kind]}</b>
      <span>
        {fullDay(time)}, {clock(time)} NEM time{elsewhere && ` (${local} yours)`}
      </span>
      {when === "now" && (
        <span>
          {ago(minutes)}
          {failed && ". The last check for new data failed"}
        </span>
      )}
      {when === "ahead" && <span>issued by AEMO at {clock(live.issued!)}</span>}
    </p>
  );
}

/** How far a value is from the middle of its usual range, in words short enough for a table. */
function Usual({ live, region, what, n }: { live: Live; region: Region; what: "price" | "demand"; n: number }) {
  const range = usual(live, region, what, n);
  if (!range) return null;
  return <small>usually {what === "price" ? dollars(range[1]) : whole(range[1])}</small>;
}

const Regions = memo(function Regions({ live, n, region, onSelect }: { live: Live; n: number; region: Region; onSelect: (region: Region) => void }) {
  const prices = REGIONS.map((r) => live.regions[r].price);
  return (
    <section className="panel" aria-labelledby="regions">
      <header>
        <h2 id="regions">Region by region</h2>
        <p>
          {tense(n) === "now" ? "The newest interval" : fullDay(endOf(live, n))}, {clock(endOf(live, n))}
          {tense(n) === "ahead" && ", as AEMO expects it"}
        </p>
      </header>
      <table className="now">
        <thead>
          <tr>
            <th scope="col">Region</th>
            <th scope="col">Price, $/MWh</th>
            <th scope="col">{live.length > SLOTS ? "Last 24 hours and forecast" : "Last 24 hours"}</th>
            <th scope="col">Demand, MW</th>
            <th scope="col">Renewable</th>
            <th scope="col">Generation by fuel</th>
          </tr>
        </thead>
        <tbody>
          {REGIONS.map((r) => {
            const s = live.regions[r];
            const price = s.price[n]!;
            // Output can arrive an interval after price. For the newest interval, use the newest there is.
            const m = n === LAST ? s.metered : n;
            return (
              <tr key={r} className={r === region ? "on" : ""} onClick={() => onSelect(r)}>
                <th scope="row">
                  <button type="button" aria-pressed={r === region}>
                    {REGION_NAMES[r]}
                  </button>
                </th>
                <td className={`price ${price < 0 ? "cheap" : price >= live.threshold ? "dear" : ""}`}>
                  {dollars(price, 2)}
                  <Usual live={live} region={r} what="price" n={n} />
                </td>
                <td className="trend">
                  <Trend live={live} values={s.price} all={prices} n={n} />
                </td>
                <td className="demand">
                  {whole(s.demand[n]!)}
                  <span className="unit-mw"> MW</span>
                  <Usual live={live} region={r} what="demand" n={n} />
                </td>
                <td className="share">{percent(renewable(s, m))}</td>
                <td className="fuels">{n > LAST ? <small>Not in the forecast</small> : <FuelBar region={s} at={m} />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="foot">Generation inside each region, before trade with its neighbours. Solar includes AEMO's estimate for rooftops. Batteries are left out, because they store power that something else generated.</p>
    </section>
  );
});

/** Price over the page's whole time axis. All five share one scale, so their heights can be compared. */
function Trend({ live, values, all, n }: { live: Live; values: Float64Array; all: Float64Array[]; n: number }) {
  const [ref, width] = useWidth();
  const height = 36;
  const { y } = sharedPriceScale(all, 4, height - 4);
  const x = (n: number) => (n / live.length) * (width - 4);
  const line = path(values, 0, SLOTS, x, y);
  return (
    <div ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          <path d={fillTo(line, y(0))} fill="var(--soft)" opacity={0.14} />
          <line className="zero" x1={0} x2={width - 4} y1={y(0)} y2={y(0)} />
          <path d={line} className="series" stroke="var(--soft)" />
          <path d={path(values, LAST, live.length, x, y)} className="series later" stroke="var(--soft)" />
          <circle cx={x(n + 0.5)} cy={y(values[n]!)} r={3.5} fill={values[n]! < 0 ? "var(--cheap)" : "var(--dear)"} stroke="var(--panel)" />
        </svg>
      )}
    </div>
  );
}

function FuelBar({ region, at }: { region: LiveRegion; at: number }) {
  const [ref, width] = useWidth();
  const parts = bar(region, at);
  const text = parts.map((p) => `${p.label} ${percent(p.share)}`).join(", ");
  return (
    <div ref={ref} className="fuel-bar" role="img" aria-label={text || "No output data"}>
      {parts.map((p) => {
        const long = `${p.label} ${percent(p.share)}`;
        const room = p.share * width - 14;
        return (
          <span key={p.key} className={p.key} style={{ flexGrow: p.share }} title={long}>
            {room > long.length * 7.2 ? long : room > p.label.length * 7.2 ? p.label : ""}
          </span>
        );
      })}
    </div>
  );
}

/** Every number behind the chart, at one time. */
const Reading = memo(function Reading({ live, region: name, n }: { live: Live; region: Region; n: number }) {
  const region = live.regions[name];
  // Output can arrive an interval after price. For the newest interval, use the newest there is.
  const m = n === LAST ? region.metered : n;
  const rows = mix(region, m);
  const charging = region.charging[m] ?? NaN;
  const repeated = region.rooftop >= 0 && m > region.rooftop && !Number.isNaN(rows[ROOFTOP]!.mw);
  const used = (i: number) => region.fuel[i]!.some((v) => v >= 1);
  const trades = CORRIDORS.filter((c) => c.from === name || c.to === name).map((c) => trade(live, c, n));
  return (
    <div className="reading">
      <h3>
        {{ now: "Now", then: "At", ahead: "Expected" }[tense(n)]}{" "}
        <span>
          {clock(endOf(live, n))}, {fullDay(endOf(live, n))}
        </span>
      </h3>
      <dl>
        <div>
          <dt>Price</dt>
          <dd>
            {dollars(region.price[n]!, 2)}
            <Usual live={live} region={name} what="price" n={n} />
          </dd>
        </div>
        <div>
          <dt>Demand</dt>
          <dd>
            {whole(region.demand[n]!)} MW
            <Usual live={live} region={name} what="demand" n={n} />
          </dd>
        </div>
        {trades.map((t) => {
          const out = t.from === name;
          return (
            <div key={`${t.from}${t.to}`}>
              <dt>
                {out ? "To" : "From"} {REGION_NAMES[out ? t.to : t.from]}
              </dt>
              <dd>
                {whole(t.mw)} MW
                <small>{{ full: "at its limit", fixed: "fixed by limits", closed: "out of service", free: Number.isNaN(t.limit) ? "" : `limit ${whole(t.limit)}` }[t.state]}</small>
              </dd>
            </div>
          );
        })}
      </dl>
      {n <= LAST && (
        <table>
          <thead>
            <tr>
              <th scope="col">Output{m !== n && m >= 0 ? ` at ${clock(endOf(live, m))}` : ""}</th>
              <th scope="col">MW</th>
              <th scope="col">Share</th>
            </tr>
          </thead>
          <tbody>
            {rows
              .map((row, i) => ({ ...row, i }))
              .filter(({ i }) => i !== BATTERY && used(i))
              .reverse()
              .map(({ name, colour, mw, share, i }) => (
                <tr key={name}>
                  <th scope="row">
                    <div>
                      <i style={{ background: colour }} />
                      <span>
                        {name}
                        {i === ROOFTOP && <small>{repeated ? `estimate from ${clock(endOf(live, region.rooftop))}` : "estimate"}</small>}
                      </span>
                    </div>
                  </th>
                  <td>{whole(mw)}</td>
                  <td>{percent(share)}</td>
                </tr>
              ))}
            {used(BATTERY) &&
              (
                [
                  ["Batteries supplying", rows[BATTERY]!.mw],
                  ["Batteries charging", Math.abs(charging)],
                ] as const
              ).map(([label, mw], k) => (
                <tr key={label} className={k ? "" : "stored"}>
                  <th scope="row">
                    <div>
                      <i style={{ background: "var(--fuel-battery)" }} />
                      {label}
                    </div>
                  </th>
                  <td>{whole(mw)}</td>
                  <td>–</td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
    </div>
  );
});

function Notes({ live }: { live: Live }) {
  return (
    <section className="panel" aria-labelledby="notes">
      <header>
        <h2 id="notes">Reading the numbers</h2>
      </header>
      <dl className="terms">
        <dt>Price</dt>
        <dd>What generators are paid in each region for a five-minute interval, in dollars per megawatt hour. Divide by ten for cents per kilowatt hour. It is not what a household pays. It can fall below zero when there is more power than the region can use or send away.</dd>
        <dt>Demand</dt>
        <dd>Power drawn from the grid. Rooftop solar has already reduced it, so generation by fuel can add up to more than demand.</dd>
        <dt>Lines on the map</dt>
        <dd>They show which regions are trading and how much. They are not the routes of the cables. "Full" means every working link between the two regions is at the limit AEMO has set for it at that time, so prices on each side can drift apart.</dd>
        <dt>Forecast</dt>
        <dd>AEMO's pre-dispatch run, made again every half hour from generators' offers and expected demand. It shows what would happen if nothing changed, and prices often turn out differently.</dd>
        {live.usual && (
          <>
            <dt>Usual</dt>
            <dd>The middle value for that half hour of the day over the last {live.usual.days} days. Weekends and holidays are not treated separately.</dd>
          </>
        )}
        <dt>Rooftop solar</dt>
        <dd>AEMO's estimate for each half hour, not a meter reading. It arrives up to an hour late. Until then the last estimate is repeated, in a paler colour on the chart.</dd>
        <dt>Day and night</dt>
        <dd>The globe behind the map is lit from where the sun is at the time shown.</dd>
        <dt>Time</dt>
        <dd>NEM time is Brisbane time all year, with no daylight saving. Each time marks the end of a five-minute interval, or of a half hour in the forecast.</dd>
        <dt>Updates</dt>
        <dd>The page checks for new data every minute. New data is loaded from AEMO about every 15 minutes, and is shown only if it passes quality checks.</dd>
      </dl>
    </section>
  );
}
