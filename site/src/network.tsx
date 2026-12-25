import { useEffect, useMemo, useState } from "react";
import { setCursor, useCursor } from "./cursor";
import { BANDS, LINKS, MINUTE, REGIONS, band, clock, code, dollars, fullDay, percent, whole, type Daily, type LinkId, type Region } from "./data";
import { At, Frame, Key, linear } from "./frame";
import { PER_DAY, extent, heldAt, limitedBy, linkUse, type Link, type Model, type Network, type Span } from "./model";
import { Panel, fillTo, path, priceScale, priceTick } from "./plot";

interface Props {
  model: Model;
  network: Network;
  span: Span;
  region: Region;
  onRegion: (region: Region) => void;
}

export function NetworkView({ daily, ...props }: Props & { daily: Daily }) {
  const { model, network, span } = props;
  const { region } = props;
  // Opens on the region's link that cost the most: how often it was held, times the gap when it was.
  const tightest = useMemo(() => {
    const cost = (l: (typeof LINKS)[number]) => {
      const { limited, gapLimited } = linkUse(network[l.id], model.regions[l.from].price, model.regions[l.to].price, span);
      return limited * (gapLimited || 0);
    };
    return LINKS.filter((l) => l.from === region || l.to === region).reduce((a, b) => (cost(b) > cost(a) ? b : a)).id;
  }, [model, network, span, region]);
  const [link, setLink] = useState<LinkId>(tightest);
  useEffect(() => setLink(tightest), [tightest]);
  return (
    <div className="grid">
      <Panel className="map-panel" title="Prices and flows" note="One five-minute interval">
        <Diagram {...props} link={link} onLink={setLink} />
      </Panel>
      <div className="links-column">
        <Panel title="Interconnectors" note="How each link was used over the period">
          <Links {...props} link={link} onLink={setLink} />
        </Panel>
        <Panel title="Binding network constraints" note="Anywhere in the NEM, by days in the period">
          <Constraints model={model} span={span} daily={daily} />
        </Panel>
      </div>
      <Panel className="full" title={`${LINKS.find((l) => l.id === link)!.name} in detail`} note={ends(link)}>
        <LinkDetail model={model} network={network} span={span} id={link} />
      </Panel>
    </div>
  );
}

const ends = (id: LinkId) => {
  const link = LINKS.find((l) => l.id === id)!;
  return `${code(link.from)} and ${code(link.to)}. Positive flow is towards ${code(link.to)}.`;
};

/** Where each region sits on the diagram. It is a schematic, not a map. */
const PLACE: Record<Region, [number, number]> = { QLD1: [330, 58], NSW1: [330, 212], SA1: [88, 290], VIC1: [330, 372], TAS1: [330, 512] };
const BOX = { w: 128, h: 66 };
/** Each link's ends, in the direction of positive flow, and where its label goes. */
const WIRE: Record<LinkId, { ends: [number, number, number, number]; label: [number, number, "start" | "middle" | "end"] }> = {
  "NSW1-QLD1": { ends: [300, 179, 300, 91], label: [286, 131, "end"] },
  "N-Q-MNSP1": { ends: [366, 179, 366, 91], label: [380, 131, "start"] },
  "VIC1-NSW1": { ends: [330, 339, 330, 245], label: [346, 288, "start"] },
  "NSW1-SA1": { ends: [266, 206, 112, 257], label: [170, 206, "middle"] },
  "V-S-MNSP1": { ends: [266, 356, 152, 300], label: [236, 300, "middle"] },
  "V-SA": { ends: [266, 388, 88, 323], label: [140, 372, "middle"] },
  "T-V-MNSP1": { ends: [330, 479, 330, 405], label: [346, 440, "start"] },
};

function Diagram({ model, network, span, region, onRegion, link, onLink }: Props & { link: LinkId; onLink: (id: LinkId) => void }) {
  const cursor = useCursor();
  // Opens on the interval with the widest gap between regions, where the network matters most.
  const widest = useMemo(() => {
    let [best, gap] = [span.from, -1];
    for (let n = span.from; n < span.to; n++) {
      const prices = REGIONS.map((r) => model.regions[r].price[n]!);
      const apart = Math.max(...prices) - Math.min(...prices);
      if (apart > gap) [best, gap] = [n, apart];
    }
    return best;
  }, [model, span]);
  const [chosen, setChosen] = useState(widest);
  const [playing, setPlaying] = useState(false);
  useEffect(() => setChosen(widest), [widest]);
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setChosen((n) => (n + 1 >= span.to ? span.from : n + 1)), 160);
    return () => clearInterval(timer);
  }, [playing, span]);
  const at = !playing && cursor !== null && cursor >= span.from && cursor < span.to ? cursor : Math.max(span.from, Math.min(span.to - 1, chosen));
  const time = model.start + at * 5 * MINUTE;
  return (
    <>
      <p className="value when">
        <b>
          {fullDay(time)}, {clock(time)} to {clock(time + 5 * MINUTE)}
        </b>
        {at === widest && " The widest price gap in the period"}
      </p>
      <svg className="map" viewBox="0 0 470 560" role="group" aria-label={`Prices and interconnector flows at ${clock(time)} on ${fullDay(time)}`}>
        <defs>
          {["free", "held"].map((id) => (
            <marker key={id} id={`tip-${id}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="15" markerHeight="15" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
              <path d="M0,0L10,5L0,10Z" fill={id === "held" ? "var(--dear)" : "var(--ink)"} />
            </marker>
          ))}
        </defs>
        {LINKS.map(({ id, name }) => {
          const l = network[id];
          const flow = l.flow[at]!;
          const kind = heldAt(l, at);
          const { ends: [x1, y1, x2, y2], label: [tx, ty, anchor] } = WIRE[id];
          const still = Number.isNaN(flow) || Math.abs(flow) < 1;
          const held = kind !== null && kind !== "closed";
          const limit = flow >= 0 ? l.export[at]! : l.import[at]!;
          const tip = `url(#tip-${held ? "held" : "free"})`;
          return (
            <g key={id} className={`wire${id === link ? " on" : ""}`} onClick={() => onLink(id)}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={26} />
              <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={still ? "var(--quiet)" : held ? "var(--dear)" : "var(--ink)"} strokeWidth={still ? 1.5 : 2 + Math.min(9, Math.abs(flow) / 130)} strokeDasharray={kind === "closed" ? "3 5" : undefined} markerEnd={!still && flow > 0 ? tip : undefined} markerStart={!still && flow < 0 ? tip : undefined} />
              <text x={tx} y={ty} textAnchor={anchor}>
                <tspan className="name">{name === "Project EnergyConnect" ? "EnergyConnect" : name}</tspan>
                <tspan className="mw" x={tx} dy={16} fill={held ? "var(--dear)" : undefined}>
                  {kind === "closed" ? "No flow" : `${whole(Math.abs(flow))} MW`}
                </tspan>
                <title>{`${name}: ${whole(flow)} MW, limit ${whole(limit)} MW`}</title>
              </text>
            </g>
          );
        })}
        {REGIONS.map((r) => {
          const [cx, cy] = PLACE[r];
          const price = model.regions[r].price[at]!;
          const b = Number.isNaN(price) ? 2 : band(price);
          return (
            <g key={r} className="node" onClick={() => onRegion(r)}>
              <rect x={cx - BOX.w / 2} y={cy - BOX.h / 2} width={BOX.w} height={BOX.h} rx={2} fill={`var(${BANDS[b]![2]})`} stroke={r === region ? "var(--ink)" : "var(--panel)"} strokeWidth={r === region ? 3 : 2} />
              <g fill={`var(--on-${b})`}>
                <text className="code" x={cx - BOX.w / 2 + 10} y={cy - 11}>
                  {code(r)}
                </text>
                <text className="load" x={cx + BOX.w / 2 - 10} y={cy - 11} textAnchor="end">
                  {whole(model.regions[r].demand[at]!)} MW
                </text>
                <text className="cost" x={cx - BOX.w / 2 + 10} y={cy + 19}>
                  {dollars(price, Math.abs(price) < 1000 ? 2 : 0)}
                </text>
              </g>
            </g>
          );
        })}
      </svg>
      <div className="play">
        <button type="button" onClick={() => setPlaying(!playing)}>
          {playing ? "Pause" : "Play"}
        </button>
        <input
          type="range"
          aria-label="Time shown on the diagram"
          aria-valuetext={`${fullDay(time)}, ${clock(time)}`}
          min={span.from}
          max={span.to - 1}
          value={at}
          onChange={(e) => {
            setPlaying(false);
            setCursor(null);
            setChosen(Number(e.target.value));
          }}
        />
        <button type="button" onClick={() => (setPlaying(false), setChosen(widest))}>
          Widest gap
        </button>
      </div>
      <Key
        items={[
          ["var(--ink)", "Flow with room to spare"],
          ["var(--dear)", "Held at a limit"],
        ]}
      />
      <p className="foot">Box colour shows the price, $/MWh</p>
      <Key items={BANDS.map(([, label, name]) => [`var(${name})`, label] as const)} />
    </>
  );
}

function Links({ model, network, span, link, onLink }: Props & { link: LinkId; onLink: (id: LinkId) => void }) {
  const rows = useMemo(() => LINKS.map((l) => ({ ...l, ...linkUse(network[l.id], model.regions[l.from].price, model.regions[l.to].price, span) })), [model, network, span]);
  const top = Math.max(...rows.flatMap((r) => [r.gapFree || 0, r.gapLimited || 0]), 1);
  return (
    <>
      <div className="scroll">
        <table className="links">
          <thead>
            <tr>
              <th>Link</th>
              <th>Average flow</th>
              <th>At a limit</th>
              <th className="bar">Price gap: free, then at a limit</th>
              <th title="Share of time power flowed from a dearer region to a cheaper one, by more than $10">Against price</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={r.id === link ? "on" : ""} onClick={() => onLink(r.id)}>
                <th scope="row">
                  <button type="button" aria-pressed={r.id === link} onClick={() => onLink(r.id)}>
                    {r.name}
                  </button>
                  <small>
                    {code(r.from)} and {code(r.to)}
                  </small>
                </th>
                <td>
                  {whole(Math.abs(r.average))} MW
                  <small>to {code(r.average >= 0 ? r.to : r.from)}</small>
                </td>
                <td>
                  <b>{percent(r.limited)}</b>
                  {r.closed >= 0.01 && <small>{percent(r.closed)} no flow</small>}
                </td>
                <td className="bar two">
                  <div>
                    <i style={{ width: `${(100 * (r.gapFree || 0)) / top}%`, background: "var(--quiet)" }} />
                    <span>{dollars(r.gapFree)}</span>
                  </div>
                  <div>
                    <i style={{ width: `${(100 * (r.gapLimited || 0)) / top}%`, background: "var(--dear)" }} />
                    <span>{dollars(r.gapLimited)}</span>
                  </div>
                </td>
                <td>{percent(r.against)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="foot">
        The price gap is the average difference between the two regions, in $/MWh. "At a limit" compares AEMO's target flow with its limits, and includes times when constraints fixed the flow. Links into South Australia form a loop, so one link's limit can move prices across another.
      </p>
    </>
  );
}

function LinkDetail({ model, network, span, id }: { model: Model; network: Network; span: Span; id: LinkId }) {
  const l: Link = network[id];
  const { from, to } = LINKS.find((x) => x.id === id)!;
  const gap = useMemo(() => model.regions[to].price.map((v, n) => v - model.regions[from].price[n]!), [model, from, to]);
  const reasons = useMemo(() => limitedBy(l, span), [l, span]);
  const cut = (v: Float64Array) => extent(v.subarray(span.from, span.to));
  const low = Math.min(cut(l.import)[0], cut(l.flow)[0], 0);
  const high = Math.max(cut(l.export)[1], cut(l.flow)[1], 0);
  const total = reasons.reduce((a, r) => a + r.hours, 0);
  return (
    <div className="split">
      <div>
        <At model={model} span={span} rest="The shaded band is the room AEMO allowed. Red marks show when the flow was held at a limit.">
          {(at) => (
            <>
              <b>{whole(l.flow[at]!)} MW</b> between limits of {whole(l.import[at]!)} and {whole(l.export[at]!)} MW, with {code(to)} <b>{dollars(Math.abs(gap[at]!), 2)}</b> {gap[at]! >= 0 ? "dearer" : "cheaper"}
            </>
          )}
        </At>
        <Frame
          model={model}
          span={span}
          label="Flow, limits and price gap"
          deps={[l, gap]}
          tracks={[
            {
              title: "Flow and limits, MW",
              height: 210,
              scale: linear(low, high, 5),
              tick: whole,
              draw: (x, y, area) => {
                const upper = path(l.export, span.from, span.to, x, y);
                const lower = path(l.import, span.from, span.to, x, y).slice(1).split(/[LM]/).reverse().join("L");
                let marks = "";
                for (const r of l.runs) {
                  const [a, b] = [Math.max(span.from, r.from), Math.min(span.to, r.from + r.count)];
                  if (b > a && r.kind !== "closed") marks += `M${x(a).toFixed(1)},${area.bottom + 5}h${Math.max(0.8, x(b) - x(a)).toFixed(1)}`;
                }
                return (
                  <>
                    <path d={`${upper}L${lower}Z`} fill="var(--residual)" opacity={0.16} />
                    <path d={path(l.flow, span.from, span.to, x, y)} className="series" stroke="var(--ink)" />
                    <path d={marks} stroke="var(--dear)" strokeWidth={5} />
                  </>
                );
              },
            },
            {
              title: `${code(to)} price less ${code(from)} price, $/MWh`,
              height: 120,
              scale: (top, bottom) => priceScale(...cut(gap), top, bottom, true),
              tick: priceTick,
              draw: (x, y) => {
                const d = path(gap, span.from, span.to, x, y);
                return (
                  <>
                    <path d={fillTo(d, y(0))} fill="var(--soft)" opacity={0.25} />
                    <path d={d} className="series" stroke="var(--soft)" />
                  </>
                );
              },
            },
          ]}
        />
      </div>
      <div>
        <h4>What set the limit</h4>
        {reasons.length ? (
          <table>
            <thead>
              <tr>
                <th>AEMO constraint</th>
                <th>Hours</th>
                <th>Share</th>
              </tr>
            </thead>
            <tbody>
              {reasons.slice(0, 9).map((r) => (
                <tr key={r.name}>
                  <th scope="row" className="mono">
                    {r.name}
                  </th>
                  <td>{r.hours.toFixed(1)}</td>
                  <td>{percent(r.hours / total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="empty">This link was never at a limit in the period.</p>
        )}
        <p className="foot">AEMO names one constraint for each limit. Others can be just as tight at the same moment.</p>
      </div>
    </div>
  );
}

function Constraints({ model, span, daily }: { model: Model; span: Span; daily: Daily }) {
  const [all, setAll] = useState(false);
  const days = useMemo(() => {
    const out: string[] = [];
    for (let d = Math.floor(span.from / PER_DAY); d < Math.ceil(span.to / PER_DAY); d++) out.push(new Date(model.start + d * PER_DAY * 5 * MINUTE).toISOString().slice(0, 10));
    return out;
  }, [model, span]);
  const rows = useMemo(() => {
    const found = new Map<string, { count: number; value: number; by: Record<string, number> }>();
    for (const [day, name, count, value] of daily.constraints) {
      if (!days.includes(day)) continue;
      const row = found.get(name) ?? { count: 0, value: 0, by: {} };
      row.count += count;
      row.value += count * value;
      row.by[day] = count;
      found.set(name, row);
    }
    return [...found].map(([name, r]) => ({ name, hours: r.count / 12, value: r.value / r.count, by: r.by })).sort((a, b) => b.hours - a.hours);
  }, [daily, days]);
  return (
    <>
      <div className="scroll">
        <table className="constraints">
          <thead>
            <tr>
              <th>AEMO constraint</th>
              <th>Hours bound</th>
              <th>Share of time</th>
              <th title="What one more megawatt of room would have saved, on average while it bound">Marginal value</th>
              <th className="days">Hours each day</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, all ? 40 : 5).map((r) => (
              <tr key={r.name}>
                <th scope="row" className="mono">
                  {r.name}
                </th>
                <td>
                  <b>{r.hours.toFixed(1)}</b>
                </td>
                <td>{percent(r.hours / (days.length * 24))}</td>
                <td>{r.value > 1e5 ? "Hard limit" : dollars(r.value)}</td>
                <td className="days">
                  <span>
                    {days.map((d) => (
                      <i key={d} title={`${d}: ${((r.by[d] ?? 0) / 12).toFixed(1)} hours`} style={{ background: `color-mix(in oklab, var(--dear) ${Math.round(((r.by[d] ?? 0) / PER_DAY) * 100)}%, var(--rule))` }} />
                    ))}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 5 && (
        <button type="button" className="more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${Math.min(40, rows.length)}`}
        </button>
      )}
      <p className="foot">Each day lists its 40 longest-binding constraints. Those that only set how much frequency service to buy are left out. The marginal value is in $/MWh, averaged over the time it bound.</p>
    </>
  );
}
