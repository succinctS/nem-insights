# 0010: React with charts drawn directly in SVG

Status: Proposed, 2026-12-23

## Decision

The site is React and TypeScript, built with Vite into static files. Charts are SVG drawn by small
React components, using `d3-scale` and `d3-shape` for the arithmetic.

- One region and date filter at the top applies to every section. Price and demand are separate charts
  on one time axis, never two scales on one chart.
- When a price is more than ten times the spike threshold, the chart opens cut off at $300, with the
  true peak labelled. Otherwise one five-minute spike flattens the rest of the week.
- Fuel colours were checked for colour-blind separation between neighbours in the stack, in both light
  and dark themes. That is why black coal is not black.
- Charts work with a mouse, touch and the arrow keys. Price, demand and fuel mix also have a table.

## Alternatives

- **A chart library** such as ECharts or Recharts. Faster to start, but it adds several hundred
  kilobytes and its defaults are hard to shape for touch, keyboard and theme together.
- **Power BI or Grafana.** Quick for internal use, but public embedding costs money or needs a server.

## Consequences

- The page is about 90 KB of compressed script, plus its font and data.
- New chart types have to be written. Axes, tooltip and keyboard control are shared.
