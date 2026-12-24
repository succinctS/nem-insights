import { useCallback, useEffect, useState } from "react";
import { REGIONS, REGION_NAMES, clock, dollars, fullDay, percent, whole, type Region } from "./data";
import { BATTERY, LATE, ROOFTOP, SLOTS, age, ago, bar, endOf, headline, mix, parse, renewable, type Live, type LiveFile, type LiveRegion } from "./live";
import { LiveChart, sharedPriceScale } from "./liveChart";
import { path, fillTo, useWidth } from "./plot";

const LAST = SLOTS - 1;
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
  const read = () => REGIONS.find((r) => r === location.hash.slice(1)) ?? "NSW1";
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

export function LivePage() {
  const { live, failed, now } = useLive();
  const [region, choose] = useRegion();
  const [cursor, setCursor] = useState<number | null>(null);
  return (
    <>
      <header className="top">
        <div className="wrap">
          <p className="brand">NEM Insights</p>
          <nav aria-label="Pages">
            <a href="./live.html" aria-current="page">
              Live
            </a>
            <a href="./index.html">Four-week analysis</a>
          </nav>
        </div>
      </header>
      <main className="wrap live">
        {live ? (
          <>
            <Status live={live} now={now} failed={failed} />
            <h1>{headline(live)}</h1>
            <p className="lead">
              Wholesale price per megawatt hour, set every five minutes. Divide by ten for cents per kilowatt hour. It is not what a household pays.
            </p>
            <Regions live={live} region={region} onSelect={choose} />
            <section className="panel" aria-labelledby="detail">
              <header>
                <h2 id="detail">{REGION_NAMES[region]}, last 24 hours</h2>
              </header>
              <div className="detail">
                <LiveChart live={live} region={region} cursor={cursor} onCursor={setCursor} />
                <Reading live={live} region={live.regions[region]} at={cursor} />
              </div>
            </section>
            <Notes />
          </>
        ) : (
          <p role="status">{failed ? "The market data could not be loaded. Trying again each minute." : "Loading the latest market data…"}</p>
        )}
      </main>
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

function Status({ live, now, failed }: { live: Live; now: number; failed: boolean }) {
  const minutes = age(live, now);
  const late = minutes > LATE;
  // Most visitors in summer are an hour ahead of NEM time, so show both clocks when they differ.
  const elsewhere = new Date(now).getTimezoneOffset() !== -600;
  const local = new Date(live.latest - 600 * 60_000).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (
    <p className={late ? "status late" : "status"}>
      <b>{late ? "Delayed" : "Live"}</b>
      <span>
        Five minutes to {clock(live.latest)}, {fullDay(live.latest)}, NEM time{elsewhere && ` (${local} your time)`}
      </span>
      <span>
        {ago(minutes)}
        {failed && ". The last check for new data failed"}
      </span>
    </p>
  );
}

function Regions({ live, region, onSelect }: { live: Live; region: Region; onSelect: (region: Region) => void }) {
  const prices = REGIONS.map((r) => live.regions[r].price);
  return (
    <section className="panel" aria-label="Regions now">
      <table className="now">
        <thead>
          <tr>
            <th scope="col">Region</th>
            <th scope="col">Price, $/MWh</th>
            <th scope="col">Last 24 hours</th>
            <th scope="col">Demand, MW</th>
            <th scope="col">Renewable</th>
            <th scope="col">Generation by fuel</th>
          </tr>
        </thead>
        <tbody>
          {REGIONS.map((r) => {
            const s = live.regions[r];
            const price = s.price[LAST]!;
            return (
              <tr key={r} className={r === region ? "on" : ""} onClick={() => onSelect(r)}>
                <th scope="row">
                  <button type="button" aria-pressed={r === region}>
                    {REGION_NAMES[r]}
                  </button>
                </th>
                <td className={`price ${price < 0 ? "cheap" : price >= live.threshold ? "dear" : ""}`}>{dollars(price, 2)}</td>
                <td className="trend">
                  <Trend values={s.price} all={prices} />
                </td>
                <td className="demand">{whole(s.demand[LAST]!)}</td>
                <td className="share">{percent(renewable(s, s.metered))}</td>
                <td className="fuels">
                  <FuelBar region={s} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="foot">Generation inside each region, before trade with its neighbours. Solar includes AEMO's estimate for rooftops. Batteries are left out, because they store power that something else generated.</p>
    </section>
  );
}

/** A day of price. All five share one scale, so their heights can be compared. */
function Trend({ values, all }: { values: Float64Array; all: Float64Array[] }) {
  const [ref, width] = useWidth();
  const height = 34;
  const { y } = sharedPriceScale(all, 3, height - 3);
  const line = path(values, 0, SLOTS, (n) => (n / SLOTS) * (width - 4), y);
  return (
    <div ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          <path d={fillTo(line, y(0))} fill="var(--soft)" opacity={0.14} />
          <line className="zero" x1={0} x2={width - 4} y1={y(0)} y2={y(0)} />
          <path d={line} className="series" stroke="var(--soft)" />
          <circle cx={((LAST + 0.5) / SLOTS) * (width - 4)} cy={y(values[LAST]!)} r={3} fill={values[LAST]! < 0 ? "var(--cheap)" : "var(--dear)"} />
        </svg>
      )}
    </div>
  );
}

function FuelBar({ region }: { region: LiveRegion }) {
  const [ref, width] = useWidth();
  const parts = bar(region, region.metered);
  const text = parts.map((p) => `${p.label} ${percent(p.share)}`).join(", ");
  return (
    <div ref={ref} className="fuel-bar" role="img" aria-label={text || "No output data"}>
      {parts.map((p) => {
        const long = `${p.label} ${percent(p.share)}`;
        const room = p.share * width - 14;
        return (
          <span key={p.key} className={p.key} style={{ flexGrow: p.share }} title={long}>
            {room > long.length * 6.8 ? long : room > p.label.length * 6.8 ? p.label : ""}
          </span>
        );
      })}
    </div>
  );
}

/** Every number behind the chart, now or at the cursor. */
function Reading({ live, region, at }: { live: Live; region: LiveRegion; at: number | null }) {
  const n = at ?? LAST;
  // Output can arrive an interval after price. Without a cursor, use the newest there is.
  const m = at ?? region.metered;
  const rows = mix(region, m);
  const flow = region.flow[n]!;
  const charging = region.charging[m] ?? NaN;
  const repeated = region.rooftop >= 0 && m > region.rooftop && !Number.isNaN(rows[ROOFTOP]!.mw);
  const used = (i: number) => region.fuel[i]!.some((v) => v >= 1);
  return (
    <div className="reading">
      <h3>
        {at === null ? "Now" : "At"} <span>{clock(endOf(live, n))}, {fullDay(endOf(live, n))}</span>
      </h3>
      <dl>
        <div>
          <dt>Price</dt>
          <dd>{dollars(region.price[n]!, 2)}</dd>
        </div>
        <div>
          <dt>Demand</dt>
          <dd>{whole(region.demand[n]!)} MW</dd>
        </div>
        <div>
          <dt>{flow < 0 ? "Net import" : "Net export"}</dt>
          <dd>{whole(Math.abs(flow))} MW</dd>
        </div>
      </dl>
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
                  <div><i style={{ background: colour }} />
                  <span>
                    {name}
                    {i === ROOFTOP && <small>{repeated ? `estimate from ${clock(endOf(live, region.rooftop))}` : "estimate"}</small>}
                  </span></div>
                </th>
                <td>{whole(mw)}</td>
                <td>{percent(share)}</td>
              </tr>
            ))}
          {used(BATTERY) && (
            <>
              <tr className="stored">
                <th scope="row">
                  <div><i style={{ background: "var(--fuel-battery)" }} />
                  Batteries supplying</div>
                </th>
                <td>{whole(rows[BATTERY]!.mw)}</td>
                <td>–</td>
              </tr>
              <tr>
                <th scope="row">
                  <div><i style={{ background: "var(--fuel-battery)" }} />
                  Batteries charging</div>
                </th>
                <td>{whole(Math.abs(charging))}</td>
                <td>–</td>
              </tr>
            </>
          )}
        </tbody>
      </table>
    </div>
  );
}

function Notes() {
  return (
    <section className="panel" aria-labelledby="notes">
      <header>
        <h2 id="notes">Reading the numbers</h2>
      </header>
      <dl className="terms">
        <dt>Price</dt>
        <dd>What generators are paid in each region for a five-minute interval. It can fall below zero when there is more power than the region can use or send away.</dd>
        <dt>Demand</dt>
        <dd>Power drawn from the grid. Rooftop solar has already reduced it, so generation by fuel can add up to more than demand.</dd>
        <dt>Rooftop solar</dt>
        <dd>AEMO's estimate for each half hour, not a meter reading. It arrives up to an hour late. Until then the last estimate is repeated, in a paler colour on the chart.</dd>
        <dt>Gas and other</dt>
        <dd>Includes diesel and bioenergy.</dd>
        <dt>Time</dt>
        <dd>NEM time is Brisbane time all year, with no daylight saving. Each time marks the end of a five-minute interval.</dd>
        <dt>Updates</dt>
        <dd>The page checks for new data every minute. New data is loaded from AEMO about every 15 minutes, and is shown only if it passes quality checks.</dd>
      </dl>
    </section>
  );
}
