import { scaleLinear } from "d3-scale";
import { useMemo, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { setCursor, useCursor } from "./cursor";
import { MINUTE, clock, fullDay } from "./data";
import type { Model, Span } from "./model";
import { YAxis, timeTicks, useWidth } from "./plot";

export interface FrameTrack {
  title: string;
  height: number;
  /** Builds the value scale for a pixel range. */
  scale: (top: number, bottom: number) => { y: (value: number) => number; ticks: number[] };
  tick: (value: number) => string;
  draw: (x: (index: number) => number, y: (value: number) => number, area: { left: number; right: number; top: number; bottom: number }) => ReactNode;
}

const LEFT = 48;
const RIGHT = 10;
const GAP = 38;

export const linear = (low: number, high: number, count = 4) => (top: number, bottom: number) => {
  const y = scaleLinear().domain([low, high === low ? low + 1 : high]).range([bottom, top]);
  return { y, ticks: y.ticks(count) };
};

/** Tracks stacked on one time axis, with the page's shared cursor and keyboard control. */
export function Frame({ model, span, tracks, label, deps }: { model: Model; span: Span; tracks: FrameTrack[]; label: string; deps: unknown[] }) {
  const [ref, width] = useWidth();
  const cursor = useRef(span.from);
  const height = tracks.reduce((sum, t) => sum + t.height + GAP, 14);
  const x = scaleLinear().domain([span.from, span.to]).range([LEFT, width - RIGHT]);
  const inside = (index: number) => Math.max(span.from, Math.min(span.to - 1, index));
  const point = (event: PointerEvent<SVGSVGElement>) => setCursor(inside(Math.floor(x.invert(event.clientX - event.currentTarget.getBoundingClientRect().left))));
  const key = (event: KeyboardEvent) => {
    if (event.key === "Escape") return setCursor(null);
    const by = { ArrowLeft: -1, ArrowRight: 1, PageUp: -12, PageDown: 12 }[event.key];
    if (!by) return;
    event.preventDefault();
    cursor.current = inside(cursor.current + by);
    setCursor(cursor.current);
  };
  const drawn = useMemo(() => {
    if (!width) return null;
    const ticks = timeTicks(model.start, span, x);
    let top = 26;
    return (
      <>
        {tracks.map((t) => {
          const area = { left: LEFT, right: width - RIGHT, top, bottom: top + t.height };
          top = area.bottom + GAP;
          const { y, ticks: values } = t.scale(area.top, area.bottom);
          return (
            <g key={t.title}>
              <text className="title" x={0} y={area.top - 11}>
                {t.title}
              </text>
              {ticks.map((tick) => tick.x > LEFT && <line key={tick.x} className={tick.strong ? "rule strong" : "rule"} x1={tick.x} x2={tick.x} y1={area.top} y2={area.bottom} />)}
              <YAxis y={y} ticks={values} left={LEFT} right={area.right} tick={t.tick} />
              {t.draw(x, y, area)}
            </g>
          );
        })}
        {ticks.map((tick) => (
          <text key={tick.x} className={tick.strong ? "tick day" : "tick"} x={Math.min(tick.x, width - 2)} y={height - 6} textAnchor={tick.x > width - 24 ? "end" : tick.x <= LEFT + 4 ? "start" : "middle"}>
            {tick.label}
          </text>
        ))}
      </>
    );
    // The caller lists what its tracks draw from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, span.from, span.to, ...deps]);
  return (
    <div ref={ref} style={{ height }} className="frame">
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={`${label}. Use the arrow keys to read values.`} tabIndex={0} onKeyDown={key} onPointerMove={point} onPointerDown={point} onPointerLeave={(e) => e.pointerType === "mouse" && setCursor(null)} onBlur={() => setCursor(null)}>
          {drawn}
          <Cross x={x} span={span} bottom={height - GAP + 14} />
        </svg>
      )}
    </div>
  );
}

function Cross({ x, span, bottom }: { x: (index: number) => number; span: Span; bottom: number }) {
  const at = useCursor();
  if (at === null || at < span.from || at >= span.to) return null;
  return <line className="cross" x1={x(at + 0.5)} x2={x(at + 0.5)} y1={26} y2={bottom} />;
}

/** A line of values at the cursor, or a resting note when there is none. */
export function At({ model, span, rest, children }: { model: Model; span: Span; rest: ReactNode; children: (at: number) => ReactNode }) {
  const at = useCursor();
  if (at === null || at < span.from || at >= span.to) return <p className="value">{rest}</p>;
  const time = model.start + at * 5 * MINUTE;
  return (
    <p className="value">
      {fullDay(time)}, {clock(time)}: {children(at)}
    </p>
  );
}

export function Key({ items }: { items: readonly (readonly [string, string])[] }) {
  return (
    <ul className="legend square">
      {items.map(([colour, name]) => (
        <li key={name}>
          <i style={{ background: colour }} />
          {name}
        </li>
      ))}
    </ul>
  );
}
