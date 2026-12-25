# 0010: React with charts drawn directly in SVG

Status: Accepted, 2026-12-23

## Decision

The site is React and TypeScript, built with Vite into static files. Charts are SVG drawn by small
React components, using `d3-scale` for the arithmetic. The price calendar has over 8,000 cells, so it
is drawn on a canvas.

- The page is split into seven views. The view, region and period are kept in the address, so any screen can
  be linked to.
- One region and one period apply to every view. Price, demand, fuel and flow are separate charts on
  one time axis with one cursor, never two scales on one chart.
- When there are more intervals than pixels, each pixel keeps its lowest and highest value. Averaging
  would hide the spikes.
- The price axis is symmetric-logarithmic by default: near linear around zero, logarithmic further out.
  Prices run from −$1,000 to the market cap of $23,200 but mostly sit near $100. A switch gives a
  linear axis.
- Crimson means dear and teal means below zero, everywhere on the page.
- Fuel colours were checked for colour-blind separation between neighbours in the stack, in both light
  and dark themes. That is why black coal is not black.
- The main charts work with a mouse, touch and the arrow keys. Region figures, capture prices, spreads
  and spikes are tables.

## Alternatives

- **A chart library** such as ECharts or Recharts. Faster to start, but it adds several hundred
  kilobytes and its defaults are hard to shape for touch, keyboard and theme together.
- **Power BI or Grafana.** Quick for internal use, but public embedding costs money or needs a server.

## Consequences

- The page is about 107 KB of compressed script, plus its font and data.
- New chart types have to be written. Axes, tooltip and keyboard control are shared.
