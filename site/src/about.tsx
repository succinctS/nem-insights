import { useEffect, useMemo, useState } from "react";
import { MINUTE, REGIONS, REGION_NAMES, clock, fullDay, loadRun, nem, whole, type Index, type Region, type RunDetail } from "./data";
import { PER_DAY, csv, type Model, type Span } from "./model";
import { Panel } from "./plot";

const LAYERS = { silver: "Silver: cleaned and typed", gold: "Gold: ready to use" } as const;

export function About({ index, model, region, span }: { index: Index; model: Model; region: Region; span: Span }) {
  const passed = index.runs.reduce((a, r) => a + r.passed, 0);
  const total = index.runs.reduce((a, r) => a + r.total, 0);
  const updated = Date.parse(index.exported_at) + 600 * MINUTE;
  const [day, setDay] = useState(index.runs.at(-1)!.date);
  // A day outside the chosen period would be a surprise, so the newest day in it is shown.
  useEffect(() => setDay(index.days[Math.ceil(span.to / PER_DAY) - 1]!), [index, span.to]);
  return (
    <div className="grid">
      <Panel className="full" title="Quality checks" note={`${passed} of ${total} passed. Updated ${fullDay(updated)}, ${clock(updated)}.`}>
        <ul className="checks">
          {index.runs.map((r) => (
            <li key={r.date}>
              <button type="button" className={r.passed < r.total ? "warn" : ""} aria-pressed={r.date === day} aria-label={`${fullDay(nem(r.date))}: ${r.passed} of ${r.total} passed`} onClick={() => setDay(r.date)}>
                {new Date(nem(r.date)).getUTCDate()}
              </button>
            </li>
          ))}
        </ul>
        <p className="foot">Choose a day to see its checks and where each table came from. A line under a day marks a warning. A day with an error is never shown on this site.</p>
      </Panel>
      <Run day={day} />
      <Panel className="half" title="Source and definitions">
        <dl className="terms">
          <dt>Source</dt>
          <dd>AEMO's public NEMWeb reports: dispatch prices, demand, interconnectors and constraints, unit output, rooftop solar estimates and generator details. The original files are kept unchanged.</dd>
          <dt>Time</dt>
          <dd>NEM time, which is AEST all year. Times show when an interval starts.</dd>
          <dt>Grid demand</dt>
          <dd>Demand met through the grid. Rooftop solar has already reduced it.</dd>
          <dt>Residual demand</dt>
          <dd>Grid demand less wind and grid solar. Coal, gas, hydro, batteries and imports have to meet it.</dd>
          <dt>Rooftop solar</dt>
          <dd>An estimate by AEMO for each half hour, not a meter reading.</dd>
          <dt>Curtailed output</dt>
          <dd>What AEMO's forecast says the wind and sun allowed, less what was dispatched.</dd>
          <dt>Interconnector limits</dt>
          <dd>The limits AEMO's dispatch engine worked out for each interval. They change constantly with network conditions.</dd>
          <dt>Gas and other</dt>
          <dd>Includes diesel and bioenergy.</dd>
        </dl>
      </Panel>
      <Download model={model} region={region} span={span} attribution={index.attribution} />
    </div>
  );
}

function Run({ day }: { day: string }) {
  const [run, setRun] = useState<RunDetail | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setFailed(false);
    loadRun(day)
      .then((r) => current && setRun(r))
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [day]);
  if (failed) return <p className="wait full">The record for {fullDay(nem(day))} could not be loaded.</p>;
  if (!run) return <p className="wait full">Loading…</p>;
  const seconds = (Date.parse(run.finished_at) - Date.parse(run.started_at)) / 1000;
  return (
    <>
      <Panel className="half" title={`Checks for ${fullDay(nem(run.date))}`} note={`${run.checks.filter((c) => c.passed).length} of ${run.checks.length} passed`}>
        <div className="scroll">
          <table className="audit">
            <thead>
              <tr>
                <th>Check</th>
                <th>Found</th>
                <th>Expected</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {run.checks.map((c) => (
                <tr key={c.name}>
                  <th scope="row">{sentence(c.name)}</th>
                  <td>{tidy(c.observed, c.expected === "0")}</td>
                  <td>{tidy(c.expected, c.expected === "0")}</td>
                  <td>
                    <b className={c.passed ? "pass" : "fail"}>{c.passed ? "Passed" : c.severity === "error" ? "Failed" : "Warning"}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Panel className="half" title="Where each table came from" note={`Built in ${seconds} seconds`}>
        <div className="scroll">
          <table className="audit lineage">
            <thead>
              <tr>
                <th>Table</th>
                <th>Rows</th>
                <th>Built from</th>
              </tr>
            </thead>
            {(["silver", "gold"] as const).map((layer) => (
              <tbody key={layer}>
                <tr>
                  <th colSpan={3} scope="rowgroup">
                    {LAYERS[layer]}
                  </th>
                </tr>
                {run.tables
                  .filter((t) => t.name.startsWith(`${layer}.`))
                  .map((t) => (
                    <tr key={t.name}>
                      <th scope="row" className="mono" title={`SHA-256 ${t.sha256}`}>
                        {breakable(t.name.split(".")[1]!)}
                      </th>
                      <td>{whole(t.rows)}</td>
                      <td className="mono">
                        {t.inputs.map((i) => (
                          <span key={i.name}>{i.url ? <a href={i.url}>{i.files > 1 ? `${i.files} AEMO files` : breakable(i.url.split("/").at(-1)!)}</a> : breakable(i.name)}</span>
                        ))}
                      </td>
                    </tr>
                  ))}
              </tbody>
            ))}
          </table>
        </div>
        <p className="foot">Each AEMO file is kept as it arrived and fingerprinted, so any number here can be traced to its source and rebuilt. Where a table reads many files, the link opens the first.</p>
      </Panel>
    </>
  );
}

const sentence = (text: string) => {
  const [table, rest] = text.split(": ");
  return rest ? `${rest[0]!.toUpperCase()}${rest.slice(1)} (${table})` : `${text[0]!.toUpperCase()}${text.slice(1)}`;
};
/** Lists arrive as Python writes them, and a count of faults as a bare number. */
const tidy = (text: string, faults: boolean) => {
  if (faults) return text === "0" ? "None" : `${text} rows at fault`;
  if (!text.startsWith("[")) return text;
  const items = text.slice(1, -1).replace(/'/g, "").split(", ");
  return items.length > 5 ? `${items.length} names` : items.map((i) => i.replace(/1$/, "")).join(", ");
};
/** Lets a long table name wrap where a person would break it. */
const breakable = (name: string) => name.split(/(?<=[_.])/).flatMap((part, n) => (n ? [<wbr key={n} />, part] : [part]));

function Download({ model, region, span, attribution }: { model: Model; region: Region; span: Span; attribution: string }) {
  const [every, setEvery] = useState(false);
  const regions = useMemo(() => (every ? [...REGIONS] : [region]), [every, region]);
  const save = () => {
    const url = URL.createObjectURL(new Blob([csv(model, regions, span, attribution)], { type: "text/csv" }));
    const day = (n: number) => new Date(model.start + n * 5 * MINUTE).toISOString().slice(0, 10);
    const link = Object.assign(document.createElement("a"), { href: url, download: `nem-${every ? "all" : region.slice(0, -1).toLowerCase()}-${day(span.from)}-to-${day(span.to - 1)}.csv` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <Panel className="half" title="Download" note={`${whole((span.to - span.from) * regions.length)} rows`}>
      <p>Price, grid demand and net flow for every five-minute interval in the period chosen above, as a CSV file.</p>
      <div className="save">
        <label>
          <input type="checkbox" checked={every} onChange={(e) => setEvery(e.target.checked)} /> Every region, not only {REGION_NAMES[region]}
        </label>
        <button type="button" className="more" onClick={save}>
          Download CSV
        </button>
      </div>
      <p className="foot">Credit AEMO if you use it. The first line of the file says so.</p>
    </Panel>
  );
}
