import { useMemo } from "react";
import { scaleLinear } from "d3-scale";
import { REGIONS, REGION_NAMES, dollars, percent, whole, type Region } from "./data";
import { At, Frame, Key, linear } from "./frame";
import { HALF, extent, mean, spill, type Model, type Series, type Span } from "./model";
import { YAxis, fillTo, path, priceScale, priceTick, useWidth } from "./plot";

interface Props {
  model: Model;
  region: Region;
  span: Span;
}

/** Stacked half-hourly layers, drawn as filled bands. */
function layers(parts: Float64Array[]) {
  const base = new Float64Array(parts[0]!.length);
  return parts.map((p) => {
    const low = base.slice();
    for (let n = 0; n < p.length; n++) base[n]! += p[n]! || 0;
    return { low, high: base.slice() };
  });
}

const gwh = (mwh: number) => (mwh / 1000).toLocaleString("en-AU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const spilled = (s: Series) => s.windAvailable.map((v, n) => Math.max(0, v - s.windUsed[n]!) + Math.max(0, s.solarAvailable[n]! - s.solarUsed[n]!));

export function SpillTimeline({ model, region, span }: Props) {
  const s = model.regions[region];
  const [a, b] = [span.from / HALF, span.to / HALF];
  const lost = useMemo(() => spilled(s), [s]);
  const stack = useMemo(() => layers([s.windUsed, s.solarUsed, lost]), [s, lost]);
  const top = Math.max(1, extent(stack[2]!.high.subarray(a, b))[1]);
  return (
    <>
      <At model={model} span={span} rest="Wind and grid solar dispatched, and the output that was available but not used">
        {(at) => {
          const n = Math.floor(at / HALF);
          return (
            <>
              <b>{whole(lost[n]!)} MW</b> curtailed of {whole(s.windAvailable[n]! + s.solarAvailable[n]!)} MW available, price <b>{dollars(s.halfPrice[n]!, 2)}</b>
            </>
          );
        }}
      </At>
      <Frame
        model={model}
        span={span}
        label="Wind and solar dispatched and curtailed, with price"
        deps={[s]}
        tracks={[
          {
            title: "Wind and grid solar, MW",
            height: 250,
            scale: linear(0, top, 5),
            tick: whole,
            draw: (x, y) => {
              const xh = (h: number) => x(h * HALF);
              const band = ({ low, high }: { low: Float64Array; high: Float64Array }) => `${path(high, a, b, xh, y)}L${path(low, a, b, xh, y).slice(1).split(/[LM]/).reverse().join("L")}Z`;
              return (
                <>
                  <defs>
                    <pattern id="spill" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                      <rect width="5" height="5" fill="var(--dear)" opacity="0.22" />
                      <rect width="2" height="5" fill="var(--dear)" />
                    </pattern>
                  </defs>
                  <path d={band(stack[0]!)} fill="var(--fuel-wind)" />
                  <path d={band(stack[1]!)} fill="var(--fuel-solar)" />
                  <path d={band(stack[2]!)} fill="url(#spill)" />
                </>
              );
            },
          },
          {
            title: "Price, $/MWh",
            height: 110,
            scale: (t, bottom) => priceScale(...extent(s.halfPrice.subarray(a, b)), t, bottom, true),
            tick: priceTick,
            draw: (x, y) => {
              const d = path(s.halfPrice, a, b, (h) => x(h * HALF), y);
              return (
                <>
                  <path d={fillTo(d, y(0))} fill="var(--soft)" opacity={0.2} />
                  <path d={d} className="series" stroke="var(--ink)" />
                </>
              );
            },
          },
        ]}
      />
      <Key
        items={[
          ["var(--fuel-wind)", "Wind used"],
          ["var(--fuel-solar)", "Grid solar used"],
          ["repeating-linear-gradient(45deg, var(--dear) 0 2px, transparent 2px 4px)", "Curtailed"],
        ]}
      />
    </>
  );
}

export function SpillTable({ model, region, span, onSelect }: Props & { onSelect: (region: Region) => void }) {
  const rows = useMemo(() => REGIONS.map((r) => ({ r, ...spill(model.regions[r], span) })), [model, span]);
  const top = Math.max(0.01, ...rows.map((r) => r.share || 0));
  const all = rows.reduce((t, r) => ({ available: t.available + r.available, all: t.all + r.all, belowZero: t.belowZero + r.belowZero }), { available: 0, all: 0, belowZero: 0 });
  return (
    <>
      <div className="scroll">
        <table className="spill">
          <thead>
            <tr>
              <th>Region</th>
              <th>Available, GWh</th>
              <th>Curtailed, GWh</th>
              <th className="bar">Share curtailed</th>
              <th title="Share of the curtailed energy when the half-hour price was below zero">While price below $0</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.r} className={r.r === region ? "on" : ""} onClick={() => onSelect(r.r)}>
                <th scope="row">
                  <button type="button" onClick={() => onSelect(r.r)} aria-pressed={r.r === region}>
                    {REGION_NAMES[r.r]}
                  </button>
                </th>
                <td>{gwh(r.available)}</td>
                <td>{gwh(r.all)}</td>
                <td className="bar two">
                  <div>
                    <i style={{ width: `${(100 * (r.share || 0)) / top}%`, background: "var(--dear)" }} />
                    <span>{percent(r.share, 1)}</span>
                  </div>
                </td>
                <td>{r.all >= 50 ? percent(r.belowZero / r.all) : "–"}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">All regions</th>
              <td>{gwh(all.available)}</td>
              <td>{gwh(all.all)}</td>
              <td className="bar two">
                <div>
                  <span>{percent(all.all / all.available, 1)}</span>
                </div>
              </td>
              <td>{percent(all.belowZero / all.all)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="foot">Curtailment below $0 is mostly generators choosing not to run at a loss. At a positive price it points to a network limit. The two can overlap, so read this as a guide.</p>
    </>
  );
}

/** Average spilled output at each time of day, wind and solar stacked. */
export function SpillByHour({ model, region, span }: Props) {
  const [ref, width] = useWidth();
  const s = model.regions[region];
  const slots = useMemo(
    () =>
      Array.from({ length: 48 }, (_, slot) => {
        const [wind, solar]: [number[], number[]] = [[], []];
        for (let n = span.from / HALF; n < span.to / HALF; n++)
          if (n % 48 === slot) {
            wind.push(Math.max(0, s.windAvailable[n]! - s.windUsed[n]!));
            solar.push(Math.max(0, s.solarAvailable[n]! - s.solarUsed[n]!));
          }
        return { wind: mean(wind) || 0, solar: mean(solar) || 0 };
      }),
    [s, span],
  );
  const [left, height] = [48, 232];
  const y = scaleLinear().domain([0, Math.max(1, ...slots.map((v) => v.wind + v.solar))]).range([height - 24, 10]);
  const x = scaleLinear().domain([0, 48]).range([left, width - 6]);
  return (
    <div ref={ref}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Average curtailed wind and solar by time of day">
          <YAxis y={y} ticks={y.ticks(4)} left={left} right={width - 6} tick={whole} />
          {slots.map((v, n) => (
            <g key={n}>
              <title>{`${String(Math.floor(n / 2)).padStart(2, "0")}:${n % 2 ? "30" : "00"}: wind ${whole(v.wind)} MW, solar ${whole(v.solar)} MW`}</title>
              <rect x={x(n) + 0.5} width={Math.max(1, x(1) - x(0) - 1)} y={y(v.wind)} height={y(0) - y(v.wind)} fill="var(--fuel-wind)" />
              <rect x={x(n) + 0.5} width={Math.max(1, x(1) - x(0) - 1)} y={y(v.wind + v.solar)} height={y(v.wind) - y(v.wind + v.solar)} fill="var(--fuel-solar)" />
            </g>
          ))}
          {[0, 12, 24, 36, 48].map((v) => (
            <text key={v} className="tick" x={x(v)} y={height - 6} textAnchor={v === 0 ? "start" : v === 48 ? "end" : "middle"}>
              {String(v / 2).padStart(2, "0")}:00
            </text>
          ))}
        </svg>
      )}
      <Key
        items={[
          ["var(--fuel-wind)", "Wind"],
          ["var(--fuel-solar)", "Grid solar"],
        ]}
      />
    </div>
  );
}
