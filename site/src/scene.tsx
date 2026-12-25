import { useEffect, useRef, useState, type RefObject } from "react";
import { MINUTE, REGIONS, REGION_NAMES, band, code, dollars, whole, type Region } from "./data";
import { ARCS, CAMERA, GRID, LABELS, OUTLINES, SIZE } from "./geography";
import { CORRIDORS, endOf, sunAt, trade, type Live, type Trade } from "./live";
import { useWidth } from "./plot";

type Point = readonly [number, number];
const [WIDE, HIGH] = SIZE;
const percentage = ([x, y]: Point) => ({ left: `${(100 * x) / WIDE}%`, top: `${(100 * y) / HIGH}%` });
/** Where each link's label goes, clear of the region labels, and which part of the label sits there. */
const TAGS: Record<keyof typeof ARCS, { place: Point; anchor: "start" | "middle" | "end" }> = {
  "NSW1-QLD1": { place: [584, 171], anchor: "end" },
  "VIC1-NSW1": { place: [699, 332], anchor: "end" },
  "VIC1-SA1": { place: [272, 408], anchor: "middle" },
  "NSW1-SA1": { place: [344, 217], anchor: "middle" },
  "TAS1-VIC1": { place: [510, 442], anchor: "start" },
};
/** How a trade is read out. */
const spoken = { free: "", full: ", at its limit", fixed: ", fixed by AEMO's limits", closed: "no flow" };

/** Changes when the reader asks for less motion. */
export function useStill() {
  const [still, setStill] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setStill(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return still;
}

/** The five regions coloured by price, and the power moving between them. */
export function Scene({ live, n, region, onSelect }: { live: Live; n: number; region: Region; onSelect: (region: Region) => void }) {
  const [ref, width] = useWidth();
  const trades = CORRIDORS.map((c) => ({ id: c.id, ...trade(live, c, n) }));
  return (
    <div ref={ref} className="scene" style={{ aspectRatio: `${WIDE} / ${HIGH}` }}>
      <svg viewBox={`0 0 ${WIDE} ${HIGH}`} aria-hidden="true">
        <path className="graticule" d={GRID} transform="scale(.1)" />
        <path className="others" d={OUTLINES.OTHERS} transform="scale(.1)" />
        <g className="slab">
          {REGIONS.map((r) => (
            <path key={r} d={OUTLINES[r]} transform="translate(0 7) scale(.1)" />
          ))}
        </g>
        {REGIONS.map((r) => {
          const hot = band(live.regions[r].price[n]!) >= 5;
          return <path key={r} className={hot ? "glow hot" : "glow"} d={OUTLINES[r]} transform="scale(.1)" />;
        })}
        {REGIONS.map((r) => {
          const b = band(live.regions[r].price[n]!);
          return <path key={r} className="land" d={OUTLINES[r]} transform="scale(.1)" style={{ fill: b < 0 ? "var(--panel)" : `var(--heat-${b})` }} onClick={() => onSelect(r)} />;
        })}
        <path className="chosen edge" d={OUTLINES[region]} transform="scale(.1)" />
        <path className="chosen" d={OUTLINES[region]} transform="scale(.1)" />
        {trades.map((t) => (
          <Arc key={t.id} trade={t} points={ARCS[t.id]} />
        ))}
      </svg>
      <Current trades={trades} width={width} />
      <ul aria-label="Trade between regions">
        {trades.map((t) => (
          <li key={t.id} className={`tag ${t.state} ${TAGS[t.id].anchor}`} style={percentage(TAGS[t.id].place)}>
            <span className="hidden">
              {REGION_NAMES[t.from]} to {REGION_NAMES[t.to]}: {t.state !== "closed" && `${whole(t.mw)} megawatts`}
              {spoken[t.state]}
            </span>
            <span aria-hidden="true">
              {t.state === "closed" ? "no flow" : `${whole(t.mw)} MW`}
              {t.state === "full" && <b>full</b>}
            </span>
          </li>
        ))}
      </ul>
      {REGIONS.map((r) => {
        const { price, demand } = live.regions[r];
        const b = band(price[n]!);
        // Tasmania is too small to hold its label, so it sits beside the island.
        const on = b >= 0 && r !== "TAS1" ? `var(--on-${b})` : "var(--ink)";
        return (
          <button key={r} type="button" className={`place ${r}`} aria-pressed={r === region} style={{ ...percentage(LABELS[r]), color: on }} onClick={() => onSelect(r)}>
            <span className="name" data-code={code(r)}>
              {REGION_NAMES[r]}
            </span>
            <b>{dollars(price[n]!)}</b>
            <small>{whole(demand[n]!)} MW</small>
          </button>
        );
      })}
    </div>
  );
}

const line = (points: readonly Point[]) => `M${points.map((p) => p.join(" ")).join("L")}`;
/** Too little to be worth an arrow. */
const quiet = (t: Trade) => t.state === "closed" || !(t.mw >= 5);
/** Wider for more power. Two gigawatts is about the most any pair of regions trades. */
const girth = (mw: number) => 2 + Math.min(12, mw / 130);

function Arc({ trade: t, points }: { trade: Trade; points: readonly Point[] }) {
  const idle = quiet(t);
  const path = line(points);
  const shade = `M${points[0]!.join(" ")}L${points.at(-1)!.join(" ")}`;
  // The arrowhead sits at the end that takes the power.
  const [tip, back] = t.backwards ? [points[0]!, points[2]!] : [points.at(-1)!, points.at(-3)!];
  const turn = (Math.atan2(tip[1] - back[1], tip[0] - back[0]) * 180) / Math.PI;
  const w = girth(t.mw);
  const h = 5 + w * 0.8;
  return (
    <g className={`arc ${t.state}`}>
      <path className="shade" d={shade} strokeWidth={idle ? 2 : w} />
      <path className="tube" d={path} strokeWidth={idle ? 1.5 : w} strokeDasharray={idle ? "3 5" : undefined} />
      {!idle && <path className="head" d={`M0 ${-h}L${1.5 * h} 0L0 ${h}Z`} transform={`translate(${tip[0]} ${tip[1]}) rotate(${turn})`} />}
    </g>
  );
}

/** Points of light that run along each arc the way the power goes: more of them for more power. */
function Current({ trades, width }: { trades: (Trade & { id: keyof typeof ARCS })[]; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const still = useStill();
  const flows = useRef(trades);
  flows.current = trades;
  const height = (width * HIGH) / WIDE;
  useEffect(() => {
    const canvas = ref.current!;
    if (still || !width) return;
    const context = canvas.getContext("2d")!;
    const ratio = Math.min(2, devicePixelRatio);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const scale = (width / WIDE) * ratio;
    const paths = Object.entries(ARCS).map(([id, points]) => {
      const along = [0];
      for (let i = 1; i < points.length; i++) along.push(along[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
      return { id, points: points as readonly Point[], along, length: along.at(-1)! };
    });
    const place = (p: (typeof paths)[number], distance: number): Point => {
      let i = 1;
      while (i < p.along.length - 1 && p.along[i]! < distance) i++;
      const t = (distance - p.along[i - 1]!) / (p.along[i]! - p.along[i - 1]!);
      const [a, b] = [p.points[i - 1]!, p.points[i]!];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, WIDE, HIGH);
      context.lineCap = "round";
      for (const p of paths) {
        const t = flows.current.find((f) => f.id === p.id)!;
        if (quiet(t)) continue;
        // Speed is the same everywhere, so the number of lights passing a point grows with the power.
        const gap = Math.max(9, Math.min(60, 9000 / t.mw));
        const w = girth(t.mw);
        const moved = ((now / 1000) * 42) % gap;
        context.lineWidth = Math.max(1.6, w * 0.42);
        for (let d = moved; d < p.length; d += gap) {
          const [head, tail] = [d, Math.max(0, d - Math.min(gap * 0.6, 11))];
          const fade = Math.min(1, d / 14, (p.length - d) / 14);
          const [x, y] = place(p, t.backwards ? p.length - head : head);
          const [u, v] = place(p, t.backwards ? p.length - tail : tail);
          context.strokeStyle = `rgb(255 255 255 / ${(0.95 * fade).toFixed(2)})`;
          context.beginPath();
          context.moveTo(u, v);
          context.lineTo(x, y);
          context.stroke();
        }
      }
    };
    // No work while the map is out of sight.
    const watch = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(frame);
      if (entry!.isIntersecting) frame = requestAnimationFrame(draw);
    });
    watch.observe(canvas);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [still, width, height]);
  return <canvas ref={ref} aria-hidden="true" />;
}

/** Pixels to each cell of the globe. It is blurred when it is drawn larger, which suits an atmosphere. */
const CELL = 3;
const [SIN, COS] = [Math.sin(CAMERA.lean), Math.cos(CAMERA.lean)];
const smooth = (low: number, high: number, v: number) => {
  const t = Math.max(0, Math.min(1, (v - low) / (high - low)));
  return t * t * (3 - 2 * t);
};

/**
 * The globe behind the map, lit from where the sun really was at the time shown. It works back from
 * each pixel to a point on the ground, with the same camera that drew the map.
 */
export function Globe({ live, n, scene }: { live: Live; n: number; scene: RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [cells, setCells] = useState<{ columns: number; rows: number; ground: Float32Array } | null>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const measure = () => {
      const map = scene.current?.querySelector(".scene");
      if (!map) return;
      const [here, there] = [canvas.getBoundingClientRect(), map.getBoundingClientRect()];
      if (!here.width || !there.width) return;
      const [columns, rows] = [Math.ceil(here.width / CELL), Math.ceil(here.height / CELL)];
      const unit = WIDE / there.width;
      // For each cell: the point it shows, turned so that the camera looks at (0, 0, 1), then how
      // much air the camera looks through. That is 1 at the globe's edge, and negative past it.
      const ground = new Float32Array(columns * rows * 4);
      const [cy, cz] = [-CAMERA.distance * SIN, 1 + CAMERA.distance * COS];
      for (let row = 0, i = 0; row < rows; row++)
        for (let column = 0; column < columns; column++, i += 4) {
          const x = ((column + 0.5) * CELL + here.left - there.left) * unit;
          const y = ((row + 0.5) * CELL + here.top - there.top) * unit;
          const [sx, sy] = [(x - CAMERA.centre[0]) / CAMERA.scale, (CAMERA.centre[1] - y) / CAMERA.scale];
          const [dx, dy, dz] = [sx, SIN + sy * COS, -COS + sy * SIN];
          const a = dx * dx + dy * dy + dz * dz;
          const b = cy * dy + cz * dz;
          const c = cy * cy + cz * cz - 1;
          const inside = b * b - a * c;
          const t = inside >= 0 ? (-b - Math.sqrt(inside)) / a : -b / a;
          const p = [t * dx, cy + t * dy, cz + t * dz] as const;
          const size = Math.hypot(...p);
          ground[i] = p[0] / size;
          ground[i + 1] = p[1] / size;
          ground[i + 2] = p[2] / size;
          const facing = (p[0] * dx + p[1] * dy + p[2] * dz) / Math.sqrt(a);
          ground[i + 3] = inside >= 0 ? Math.exp((Math.sqrt(1 - facing * facing) - 1) / 0.04) : -Math.exp((1 - size) / 0.012);
        }
      setCells({ columns, rows, ground });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    const map = scene.current?.querySelector(".scene");
    if (map) observer.observe(map);
    return () => observer.disconnect();
  }, [scene]);

  // Sunlight moves too slowly to see change in under ten minutes.
  const time = Math.round(endOf(live, n) / (10 * MINUTE)) * 10 * MINUTE;
  useEffect(() => {
    if (!cells) return;
    const canvas = ref.current!;
    const context = canvas.getContext("2d")!;
    const { columns, rows, ground } = cells;
    const image = context.createImageData(columns, rows);
    const [lon, lat] = sunAt(time).map((v) => (v * Math.PI) / 180) as [number, number];
    const [east, centre] = [lon - (CAMERA.look[0] * Math.PI) / 180, (CAMERA.look[1] * Math.PI) / 180];
    const sun = [
      Math.cos(lat) * Math.sin(east),
      Math.cos(centre) * Math.sin(lat) - Math.sin(centre) * Math.cos(lat) * Math.cos(east),
      Math.sin(centre) * Math.sin(lat) + Math.cos(centre) * Math.cos(lat) * Math.cos(east),
    ] as const;
    for (let i = 0; i < ground.length; i += 4) {
      const height = ground[i]! * sun[0] + ground[i + 1]! * sun[1] + ground[i + 2]! * sun[2];
      const day = smooth(-0.12, 0.5, height);
      const dusk = smooth(-0.2, 0, height) * (1 - smooth(0, 0.22, height));
      const air = ground[i + 3]!;
      const land = air > 0 ? 1 - air : 0;
      const haze = Math.abs(air) * (0.16 + 0.84 * day);
      image.data[i] = 6 + land * (3 + 13 * day + 14 * dusk) + 62 * haze;
      image.data[i + 1] = 8 + land * (4 + 25 * day + 6 * dusk) + 92 * haze;
      image.data[i + 2] = 9 + land * (5 + 33 * day + 2 * dusk) + 104 * haze;
      image.data[i + 3] = 255;
    }
    // A new size clears the canvas, so the old picture stays up until the new one is ready.
    if (canvas.width !== columns) canvas.width = columns;
    if (canvas.height !== rows) canvas.height = rows;
    context.putImageData(image, 0, 0);
  }, [cells, time]);
  return <canvas ref={ref} className="globe" aria-hidden="true" />;
}
