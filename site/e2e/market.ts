import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { expect, test as base, type Page } from "@playwright/test";

const DATA = fileURLToPath(new URL("./data/", import.meta.url));
/** One of the files made by tests/make_site_data.py. */
export const read = (name: string) => readFile(DATA + name, "utf8");

/** Every test runs on that invented market, and fails on any page error it does not expect. */
export const test = base.extend<{ expected: RegExp | null }>({
  expected: [null, { option: true }],
  page: async ({ page, expected }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.route("**/data/**", async (route) => route.fulfill({ contentType: "application/json", body: await read(new URL(route.request().url()).pathname.split("/data/")[1]!) }));
    await use(page);
    expect(errors.filter((e) => !expected?.test(e))).toEqual([]);
  },
});

/** Accessibility rules broken in either theme. */
export async function violations(page: Page) {
  const found: string[] = [];
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    found.push(...violations.map((v) => `${colorScheme} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 4).join(" | ")}`));
  }
  return found;
}
/** How far the page runs past the side of the screen. */
export const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
