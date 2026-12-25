/** The links between the site's two pages. */
export const Pages = ({ at }: { at: "live" | "analysis" }) => (
  <nav aria-label="Pages">
    <a href="./live.html" aria-current={at === "live" ? "page" : undefined}>
      Live
    </a>
    <a href="./index.html" aria-current={at === "analysis" ? "page" : undefined}>
      Four-week analysis
    </a>
  </nav>
);
