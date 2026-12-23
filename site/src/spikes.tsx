import { useMemo } from "react";
import { LINKS, MINUTE, REGIONS, REGION_NAMES, clock, code, dollars, fullDay, nem, percent, station, whole, type Region, type Spike } from "./data";
import { Frame, linear } from "./frame";
import { departures, extent, heldAt, type Model, type Network, type Span } from "./model";
import { Choice, Panel, fillTo, path, priceScale, priceTick } from "./plot";

export const spikeId = (s: Spike) => `${s.region}-${s.start}`;
const indexOf = (model: Model, time: string) => Math.round((nem(time) - model.start) / (5 * MINUTE));
export const spikesIn = (model: Model, spikes: Spike[], span: Span) => spikes.filter((s) => indexOf(model, s.end) > span.from && indexOf(model, s.start) < span.to);

interface Props {
  model: Model;
  network: Network;
  spikes: Spike[];
  threshold: number;
  cap: number;
  only: Region | null;
  onOnly: (region: Region | null) => void;
  picked: string | null;
  onPick: (id: string) => void;
}

export function SpikesView({ model, network, spikes, threshold, cap, only, onOnly, picked, onPick, span }: Props & { span: Span }) {
  const list = useMemo(() => spikesIn(model, spikes, span).filter((s) => !only || s.region === only).sort((a, b) => b.peak - a.peak), [model, spikes, span, only]);
  const spike = list.find((s) => spikeId(s) === picked) ?? list[0];
  return (
    <div className="grid spikes-view">
      <Panel
        className="list-panel"
        title={`${list.length} price ${list.length === 1 ? "spike" : "spikes"}`}
        note={`Unbroken runs at ${dollars(threshold)}/MWh or more, highest first`}
        tools={
          <Choice
            label="Region"
            value={only ?? "all"}
            onChange={(v) => onOnly(v === "all" ? null : v)}
            options={[["all", "All"], ...REGIONS.map((r) => [r, code(r), REGION_NAMES[r]] as [Region, string, string])]}
          />
        }
      >
        {list.length ? (
          <div className="list">
            <table className="spikes">
              <thead>
                <tr>
                  <th>Region</th>
                  <th>Start</th>
                  <th>Minutes</th>
                  <th>Peak</th>
                </tr>
              </thead>
              <tbody>
                {list.map((s) => (
                  <tr key={spikeId(s)} className={s === spike ? "on" : ""} onClick={() => onPick(spikeId(s))}>
                    <th scope="row">{code(s.region)}</th>
                    <td>
                      <button type="button" aria-pressed={s === spike} onClick={() => onPick(spikeId(s))}>
                        {fullDay(nem(s.start))}, {clock(nem(s.start))}
                      </button>
                    </td>
                    <td>{s.minutes}</td>
                    <td>
                      <b>{dollars(s.peak)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">No price reached {dollars(threshold)}/MWh. Choose a longer period or another region.</p>
        )}
      </Panel>
      {spike && <Report key={spikeId(spike)} {...{ model, network, spike, threshold, cap }} />}
    </div>
  );
}

const HELD = { export: "at its limit", import: "at its limit", fixed: "fixed by constraints", closed: "carrying no flow" };

function Report({ model, network, spike, threshold, cap }: { model: Model; network: Network; spike: Spike; threshold: number; cap: number }) {
  const { region } = spike;
  const event: Span = { from: indexOf(model, spike.start), to: indexOf(model, spike.end) };
  const series = model.regions[region];
  const rows = useMemo(() => departures(series, event), [series, event.from, event.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const peakAt = event.from + series.price.subarray(event.from, event.to).indexOf(extent(series.price.subarray(event.from, event.to))[1]);
  const around: Span = { from: Math.max(0, Math.floor((event.from - 36) / 6) * 6), to: Math.min(model.length, Math.ceil((event.to + 24) / 6) * 6) };
  const links = LINKS.filter((l) => l.from === region || l.to === region).map((l) => {
    const flow = network[l.id].flow[peakAt]!;
    const inward = l.to === region ? flow : -flow;
    const other = l.to === region ? l.from : l.to;
    return { ...l, inward, other, gap: series.price[peakAt]! - model.regions[other].price[peakAt]!, held: heldAt(network[l.id], peakAt) };
  });
  const biggest = Math.max(1, ...rows.map((r) => Math.abs(r.change)));
  const falls = spike.stations.filter((s) => s[3] < s[2]).slice(0, 5);
  const rises = spike.stations
    .filter((s) => s[3] > s[2])
    .sort((a, b) => b[3] - b[2] - (a[3] - a[2]))
    .slice(0, 5);
  const title = `${REGION_NAMES[region]}, ${fullDay(nem(spike.start))}, ${clock(nem(spike.start))}`;
  return (
    <Panel className="report" title={title} note={spike.minutes === 5 ? `One five-minute interval at ${dollars(spike.peak, 2)}/MWh` : `${spike.minutes} minutes at an average of ${dollars(spike.average)}/MWh, reaching ${dollars(spike.peak, 2)}`}>
      <p className="lead">
        {spike.peak >= cap && "The price hit the market price cap. "}
        {describe(region, rows, links)}
      </p>
      <Frame
        model={model}
        span={around}
        label="Price and demand around the spike"
        deps={[spike]}
        tracks={[
          {
            title: "Price, $/MWh",
            height: 170,
            scale: (top, bottom) => priceScale(...extent(series.price.subarray(around.from, around.to)), top, bottom, true),
            tick: priceTick,
            draw: (x, y, area) => {
              const d = path(series.price, around.from, around.to, x, y);
              return (
                <>
                  <rect x={x(event.from)} width={Math.max(2, x(event.to) - x(event.from))} y={area.top} height={area.bottom - area.top} fill="var(--dear)" opacity={0.12} />
                  <path d={fillTo(d, y(0))} fill="var(--dear)" opacity={0.16} />
                  <line className="limit" x1={area.left} x2={area.right} y1={y(threshold)} y2={y(threshold)} />
                  <path d={d} className="series" stroke="var(--dear)" strokeWidth={2} />
                </>
              );
            },
          },
          {
            title: "Grid demand, MW",
            height: 90,
            scale: linear(...extent(series.demand.subarray(around.from, around.to)), 3),
            tick: whole,
            draw: (x, y, area) => (
              <>
                <rect x={x(event.from)} width={Math.max(2, x(event.to) - x(event.from))} y={area.top} height={area.bottom - area.top} fill="var(--dear)" opacity={0.12} />
                <path d={path(series.demand, around.from, around.to, x, y)} className="series" stroke="var(--ink)" strokeWidth={2} />
              </>
            ),
          },
        ]}
      />
      <h4>Against a usual day at that time</h4>
      <div className="scroll">
        <table className="departures">
          <thead>
            <tr>
              <th>MW</th>
              <th>During</th>
              <th>Usual</th>
              <th className="bar">Difference</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <th scope="row">{r.name}</th>
                <td>
                  <b>{whole(r.during)}</b>
                </td>
                <td>{whole(r.usual)}</td>
                <td className="bar both">
                  <div>
                    <span>
                      <i style={{ [r.change < 0 ? "right" : "left"]: "50%", width: `${(50 * Math.abs(r.change)) / biggest}%`, background: r.change * r.tightens > 0 ? "var(--dear)" : "var(--cheap)" }} />
                    </span>
                    <em>{r.change > 0 ? `+${whole(r.change)}` : whole(r.change)}</em>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="foot">Usual is the median of the other days loaded, at the same time of day. Red made supply tighter and teal eased it. Rooftop solar is an AEMO estimate, and has already reduced grid demand.</p>

      <div className="pair">
        <div>
          <h4>Links at the peak</h4>
          <table>
            <tbody>
              {links.map((l) => (
                <tr key={l.id}>
                  <th scope="row">
                    {l.name}
                    <small>
                      {code(l.other)} at {dollars(model.regions[l.other].price[peakAt]!)}
                    </small>
                  </th>
                  <td>
                    <b>{Math.abs(l.inward) < 1 ? "0 MW" : `${whole(Math.abs(l.inward))} MW ${l.inward > 0 ? "in" : "out"}`}</b>
                    <small className={l.held && l.held !== "closed" ? "dear" : ""}>{l.held ? HELD[l.held] : "room to spare"}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <h4>Tightest network constraints</h4>
          {spike.constraints.length ? (
            <table>
              <tbody>
                {spike.constraints.map(([name, count, value]) => (
                  <tr key={name}>
                    <th scope="row" className="mono">
                      {name}
                    </th>
                    <td>
                      {value > 1e5 ? "Hard limit" : `${dollars(value)}/MWh`}
                      <small>{percent(count / (spike.minutes / 5))} of the spike</small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="empty">None bound.</p>
          )}
        </div>
      </div>
      <div className="pair">
        <Moves title="Output that fell in the hour before" rows={falls} />
        <Moves title="Output that rose in the hour before" rows={rises} />
      </div>
      <p className="foot">Constraints are for the whole NEM, so some act far from {REGION_NAMES[region]}. Stations are listed if they moved by 50 MW or more. These are facts around the spike, not proof of its cause: offers and rebids are not loaded.</p>
    </Panel>
  );
}

function Moves({ title, rows }: { title: string; rows: Spike["stations"] }) {
  return (
    <div>
      <h4>{title}</h4>
      {rows.length ? (
        <table>
          <tbody>
            {rows.map(([name, fuel, before, after]) => (
              <tr key={name}>
                <th scope="row">
                  {station(name)}
                  <small>{fuel === "Solar (grid-scale)" ? "Grid solar" : fuel}</small>
                </th>
                <td>
                  <b>{after > before ? `+${whole(after - before)}` : whole(after - before)} MW</b>
                  <small>
                    {whole(before)} to {whole(after)}
                  </small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">No station moved by 50 MW or more.</p>
      )}
    </div>
  );
}

/** Plain sentences built from the largest departures. They state what was measured, not why. */
export function describe(region: Region, rows: ReturnType<typeof departures>, links: { name: string; held: string | null; inward: number; other: Region; gap: number }[]): string {
  const demand = rows.find((r) => r.name === "Grid demand");
  const size = Math.max(100, 0.1 * (demand?.usual ?? 0));
  const out: string[] = [];
  const say = (r: (typeof rows)[number]) => `${r.name.toLowerCase()} was ${whole(Math.abs(r.change))} MW ${r.change > 0 ? "above" : "below"} usual`;
  const tight = rows.filter((r) => r.change * r.tightens > 0 && Math.abs(r.change) >= size).sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  // Cloud over rooftops shows up as grid demand, so naming both would count it twice.
  const named = tight.slice(0, 3).map(say);
  if (named.length) {
    const text = named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : named[0]!;
    out.push(`${text[0]!.toUpperCase()}${text.slice(1)}.`);
  } else out.push(`Demand and supply in ${REGION_NAMES[region]} were close to usual.`);
  const held = links.filter((l) => l.held && l.held !== "closed").map((l) => l.name);
  if (held.length === links.length) out.push(links.length === 1 ? `${held[0]}, its only link, was at a limit.` : "Every link to other regions was at a limit.");
  else if (held.length) out.push(`${held.length > 1 ? `${held.slice(0, -1).join(", ")} and ${held.at(-1)} were` : `${held[0]} was`} at a limit.`);
  else out.push("No link to another region was at a limit.");
  // Power leaving a region that is short of it is the first thing a trader would ask about.
  const away = links.filter((l) => l.inward <= -20 && l.gap >= 50).sort((a, b) => a.inward - b.inward)[0];
  if (away) out.push(`${away.name} was still sending ${whole(-away.inward)} MW out to ${REGION_NAMES[away.other]}, where power was ${dollars(away.gap)}/MWh cheaper.`);
  return out.join(" ");
}
