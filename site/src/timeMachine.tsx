import { scaleLinear } from "d3-scale";
import { memo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { BANDS, REGIONS, band, clock, code, fullDay, type Region } from "./data";
import { LAST, SLOTS, endOf, snap, type Live, type Moment } from "./live";
import { FuelNames, fuelNames, hours, layers, move, ribbon, spoken } from "./liveChart";
import { path, useWidth } from "./plot";

const LEFT = 46;
const RIGHT = 14;
const STACK = { top: 36, bottom: 138 };
const ROW = 17;
const STRIPS = STACK.bottom + 12;
const FOOT = STRIPS + REGIONS.length * ROW;
const HEIGHT = FOOT + 24;

interface Props {
  live: Live;
  region: Region;
  n: number;
  playing: boolean;
  moments: Moment[];
  onTime: (n: number) => void;
  onPlay: () => void;
  onMoment: (moment: Moment) => void;
  onRegion: (region: Region) => void;
}

/** The page's clock: the last 24 hours, then AEMO's forecast. Everything on the page follows it. */
export function TimeMachine({ live, region, n, playing, moments, onTime, onPlay, onMoment, onRegion }: Props) {
  const [ref, width] = useWidth();
  const [over, setOver] = useState<number | null>(null);
  const [held, setHeld] = useState(false);
  const x = scaleLinear().domain([0, live.length]).range([LEFT, width - RIGHT]);
  const room = width - RIGHT - x(SLOTS);
  const find = (event: PointerEvent<SVGSVGElement>) => snap(live, Math.floor(x.invert(event.clientX - event.currentTarget.getBoundingClientRect().left)));
  const key = (event: KeyboardEvent) => {
    if (event.key === " ") {
      event.preventDefault();
      return onPlay();
    }
    const to = move(live, n, event.key);
    if (to === null) return;
    event.preventDefault();
    onTime(to);
  };
  return (
    <section className="machine" aria-label="Replay and forecast">
      <div className="wrap">
        <div className="deck">
          <button type="button" className="replay" onClick={onPlay}>
            <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
              <path d={playing ? "M4 3h4v14H4zM12 3h4v14h-4z" : "M5 2.5v15l12-7.5z"} />
            </svg>
            {playing ? "Pause" : n === LAST ? "Replay the last 24 hours" : "Play from here"}
          </button>
          {n !== LAST && (
            <button type="button" className="back" onClick={() => onTime(LAST)}>
              Back to live
            </button>
          )}
          <ul className="scale" aria-label="Price, dollars per megawatt hour">
            {BANDS.map(([, label], i) => (
              <li key={label}>
                <i style={{ background: `var(--heat-${i})` }} />
                {label.replace(" or more", "+")}
              </li>
            ))}
            <li className="unit">$/MWh</li>
          </ul>
        </div>
        <div ref={ref} style={{ height: HEIGHT }}>
          {width > LEFT + RIGHT && (
            <svg
              className="track"
              width={width}
              height={HEIGHT}
              role="slider"
              tabIndex={0}
              aria-label="Time shown on the page. Arrow keys move five minutes, or half an hour in the forecast. Space plays or pauses."
              aria-valuemin={0}
              aria-valuemax={live.length - 1}
              aria-valuenow={n}
              aria-valuetext={spoken(live, n)}
              onKeyDown={key}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setHeld(true);
                onTime(find(e));
                const strip = REGIONS[Math.floor((e.clientY - e.currentTarget.getBoundingClientRect().top - STRIPS) / ROW)];
                if (strip) onRegion(strip);
              }}
              onPointerMove={(e) => {
                setOver(e.pointerType === "mouse" ? find(e) : null);
                if (held) onTime(find(e));
              }}
              onPointerUp={() => setHeld(false)}
              onPointerCancel={() => setHeld(false)}
              onPointerLeave={() => setOver(null)}
            >
              <Track live={live} region={region} width={width} />
              {moments.map((m) => (
                <circle key={m.title} className="pin" cx={x(m.n + 0.5)} cy={FOOT + 1} r={2.5} />
              ))}
              {over !== null && over !== n && !held && (
                <g className="ghost">
                  <line x1={x(over + 0.5)} x2={x(over + 0.5)} y1={STACK.top - 6} y2={FOOT} />
                  {Math.abs(x(over) - x(n)) > 50 && (
                    <text x={x(over + 0.5)} y={17} textAnchor="middle">
                      {clock(endOf(live, over))}
                    </text>
                  )}
                </g>
              )}
              {n <= LAST && room > 80 && (
                <text className="tick" x={x(SLOTS) + 10} y={STACK.top - 1}>
                  {room > 210 ? `AEMO's forecast, issued ${clock(live.issued!)}` : "Forecast"}
                </text>
              )}
              <Playhead x={x(n + 0.5)} width={width} text={clock(endOf(live, n))} />
            </svg>
          )}
        </div>
        <ol className="moments" aria-label="Moments">
          {moments.map((m) => (
            <li key={m.title}>
              <button type="button" aria-pressed={m.n === n} onClick={() => onMoment(m)}>
                <span>{m.title}</span>
                <b>{m.detail}</b>
                <time dateTime={new Date(endOf(live, m.n)).toISOString().slice(0, 16) + "+10:00"}>
                  {fullDay(endOf(live, m.n)).split(",")[0]} {clock(endOf(live, m.n))}
                </time>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Playhead({ x, width, text }: { x: number; width: number; text: string }) {
  const half = 25;
  const at = Math.max(half + 1, Math.min(width - half - 1, x));
  return (
    <g className="playhead">
      <line x1={x} x2={x} y1={STACK.top - 10} y2={FOOT} />
      <rect x={at - half} y={0} width={2 * half} height={24} rx={4} />
      <text x={at} y={17} textAnchor="middle">
        {text}
      </text>
    </g>
  );
}

/** Everything that stays put while the time moves. */
const Track = memo(function Track({ live, region, width }: { live: Live; region: Region; width: number }) {
  const { market, length } = live;
  const right = width - RIGHT;
  const x = scaleLinear().domain([0, length]).range([LEFT, right]);
  const now = x(SLOTS);
  const output = layers(market);
  const { known, stack, total } = output;
  const demand = market.demand.filter((v) => !Number.isNaN(v));
  const y = scaleLinear().domain([0, Math.max(...total, ...demand) * 1.02]).range([STACK.bottom, STACK.top]);
  const ticks = hours(live, right - LEFT);
  const values = y.ticks(3).filter((v) => v > 0);

  const names = fuelNames(output, x, y, market.demand);

  // The demand line is named where nothing is behind it, just above it.
  const middle = Math.round(length > SLOTS ? SLOTS + 0.68 * (length - SLOTS) : 0.68 * SLOTS);
  const reach = Math.ceil(30 / (x(1) - x(0)));
  const above = Math.min(...Array.from(market.demand.slice(middle - reach, middle + reach + 1), y).filter((v) => !Number.isNaN(v)));

  return (
    <>
      <defs>
        <pattern id="later" width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width={2.2} height={6} />
        </pattern>
      </defs>
      <text className="tick" x={0} y={STACK.top - 14}>
        GW
      </text>
      {values.map((v) => (
        <g key={v}>
          <line className="rule" x1={LEFT} x2={right} y1={y(v)} y2={y(v)} />
          <text className="tick" x={LEFT - 7} y={y(v)} dy="0.34em" textAnchor="end">
            {v / 1000}
          </text>
        </g>
      ))}
      {stack.map((s) => s.used && <path key={s.name} d={ribbon(s.top, s.base, known, x, y)} fill={s.colour} />)}
      <FuelNames names={names} />
      <path className="demand-line" d={path(market.demand, 0, SLOTS, x, y)} />
      <path className="demand-line later" d={path(market.demand, LAST, length, x, y)} />
      {Number.isFinite(above) && (
        <text className="demand-name" x={x(middle)} y={above - 7} textAnchor="middle">
          Demand
        </text>
      )}
      {REGIONS.map((r, i) => {
        const top = STRIPS + i * ROW;
        const { price } = live.regions[r];
        const runs: { from: number; to: number; b: number }[] = [];
        for (let n = 0; n < length; n++) {
          const b = band(price[n]!);
          const last = runs.at(-1);
          if (last && last.b === b && last.to === n) last.to++;
          else runs.push({ from: n, to: n + 1, b });
        }
        return (
          <g key={r}>
            <text className={r === region ? "tick on" : "tick"} x={LEFT - 7} y={top + ROW / 2} dy="0.3em" textAnchor="end">
              {code(r)}
            </text>
            {runs.map((run) => run.b >= 0 && <rect key={run.from} x={x(run.from)} y={top} width={x(run.to) - x(run.from) + 0.3} height={ROW - 3} fill={`var(--heat-${run.b})`} />)}
          </g>
        );
      })}
      {length > SLOTS && <rect x={now} y={STRIPS} width={right - now} height={FOOT - STRIPS} fill="url(#later)" className="hatch" />}
      <line className="now-line" x1={now} x2={now} y1={STACK.top - 6} y2={FOOT} />
      {ticks.map((t) => (
        <text key={t.n} className={t.midnight ? "tick day" : "tick"} x={Math.min(x(t.n), right)} y={HEIGHT - 5} textAnchor={x(t.n) > right - 24 ? "end" : "middle"}>
          {t.label}
        </text>
      ))}
    </>
  );
});
