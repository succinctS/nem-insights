import { expect, type Page } from "@playwright/test";
import { REGIONS, REGION_NAMES, dollars, whole } from "../src/data";
import type { LiveFile } from "../src/live";
import { overflow, read, test, violations } from "./market";

test.use({ timezoneId: "Australia/Brisbane" });

/** The invented day ends at midnight. The browser's clock is set to four minutes past. */
const NOW = new Date("2026-12-22T00:04:00+10:00");
const market = async () => JSON.parse(await read("live.json")) as LiveFile;
const serve = (page: Page, file: () => LiveFile) => page.route("**/data/live.json", (route) => route.fulfill({ json: file() }));
const slider = (page: Page) => page.getByRole("slider", { name: /^Time shown/ });
const status = (page: Page) => page.locator(".status");
const open = async (page: Page, hash = "") => {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/live.html${hash}`);
  await expect(slider(page)).toBeVisible();
};

test("fits the screen and passes the accessibility rules, now and in the forecast", async ({ page }) => {
  await open(page);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await violations(page)).toEqual([]);
  await slider(page).press("End");
  await expect(status(page)).toContainText("Forecast");
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await violations(page)).toEqual([]);
});

test("shows the newest price and demand in every region", async ({ page }) => {
  const { regions } = await market();
  await open(page);
  await expect(status(page)).toHaveText("LiveTue, 22 Dec, 00:00 NEM time4 min ago");
  for (const r of REGIONS) {
    const [price, demand] = [regions[r].price.at(-1)!, regions[r].demand.at(-1)!];
    await expect(page.locator(`.place.${r} b`)).toHaveText(dollars(price));
    const row = page.getByRole("row", { name: new RegExp(`^${REGION_NAMES[r]}`) });
    await expect(row).toContainText(dollars(price, 2));
    await expect(row).toContainText(whole(demand));
  }
});

test("the slider moves the whole page through the day and into the forecast", async ({ page }) => {
  await open(page);
  const now = await page.locator("h1").textContent();
  await slider(page).press("ArrowLeft");
  await expect(status(page)).toHaveText("EarlierMon, 21 Dec, 23:55 NEM time");
  await expect(page.locator("#regions + p")).toHaveText("Mon, 21 Dec, 23:55");
  await expect(page.locator(".reading h3")).toHaveText("At 23:55, Mon, 21 Dec");
  await slider(page).press("End");
  await expect(status(page)).toHaveText("ForecastTue, 22 Dec, 20:00 NEM timeissued by AEMO at 00:02");
  await expect(page.locator("h1")).toContainText("AEMO expects");
  await slider(page).press("Escape");
  await expect(status(page)).toContainText("Live");
  await expect(page.locator("h1")).toHaveText(now!);
});

test("a replay runs until it is paused, and Back to live returns", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Replay the last 24 hours" }).click();
  await expect(status(page)).toContainText("Earlier");
  await expect.poll(async () => Number(await slider(page).getAttribute("aria-valuenow"))).toBeGreaterThan(5);
  await page.getByRole("button", { name: "Pause" }).click();
  const stopped = await slider(page).getAttribute("aria-valuetext");
  await page.waitForTimeout(400);
  await expect(slider(page)).toHaveAttribute("aria-valuetext", stopped!);
  await page.getByRole("button", { name: "Back to live" }).click();
  await expect(status(page)).toContainText("Live");
  await expect(page.getByRole("button", { name: "Replay the last 24 hours" })).toBeVisible();
});

test("a turning point opens its time and its region", async ({ page }) => {
  await open(page, "#SA1");
  await page.getByRole("list", { name: "Moments" }).getByRole("button", { name: /^Highest price/ }).click();
  await expect(page.locator("h1")).toHaveText(/^Victoria was in a price spike/);
  await expect(page).toHaveURL(/#VIC1$/);
  await expect(page.locator(".place.VIC1")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#detail")).toHaveText("Victoria");
});

test("names a forecast high by the end of its half hour", async ({ page }) => {
  const file = await market();
  file.forecast!.regions.QLD1.price[3] = 250; // The fourth half hour after midnight.
  await serve(page, () => file);
  await open(page, "#QLD1");
  await expect(page.locator("svg text", { hasText: /^Forecast high/ })).toHaveText("Forecast high $250 at 02:00");
});

test("both pages give the newest prices the same time", async ({ page }) => {
  await open(page);
  const time = "Tue, 22 Dec, 00:00";
  await expect(status(page)).toContainText(time);
  await page.getByRole("link", { name: "Four-week analysis" }).click();
  await expect(page.locator(".latest p")).toHaveText(`Latest loaded interval${time}`);
});

test("reads out the trade between regions, and tells a closed link from a full one", async ({ page }) => {
  await open(page);
  await slider(page).press("Home");
  const trades = page.getByRole("list", { name: "Trade between regions" });
  await expect(trades.getByRole("listitem")).toHaveCount(5);
  await expect(trades).toContainText("Victoria to New South Wales: 150 megawatts");
  await page.getByRole("list", { name: "Moments" }).getByRole("button", { name: /^Highest price/ }).click();
  await expect(trades).toContainText("Victoria to New South Wales: 420 megawatts, at its limit");
});

test("new data appears without a reload, and leaves a chosen time alone", async ({ page }) => {
  const file = await market();
  await page.clock.install({ time: NOW });
  await serve(page, () => file);
  await page.goto("/live.html#SA1");
  await expect(page.locator(".place.SA1 b")).toHaveText(dollars(file.regions.SA1.price.at(-1)!));
  file.exported_at = "2026-12-21T14:20:00+00:00";
  file.regions.SA1.price[287] = -777;
  await page.clock.runFor(61_000);
  await expect(page.locator(".place.SA1 b")).toHaveText("−$777");
  await expect(page).toHaveTitle(/^−\$777 South Australia/);
  await slider(page).press("ArrowLeft");
  file.exported_at = "2026-12-21T14:35:00+00:00";
  file.latest = "2026-12-22T00:05:00";
  await page.clock.runFor(61_000);
  await expect(status(page)).toContainText("23:55");
});

test.describe(() => {
  test.use({ expected: /500/ });
  test("says so when the data cannot be loaded, and recovers", async ({ page }) => {
    let broken = true;
    await page.clock.install({ time: NOW });
    await page.route("**/data/live.json", (route) => (broken ? route.fulfill({ status: 500 }) : route.fallback()));
    await page.goto("/live.html");
    await expect(page.getByRole("status")).toContainText("could not be loaded");
    broken = false;
    await page.clock.runFor(61_000);
    await expect(slider(page)).toBeVisible();
    broken = true;
    await page.clock.runFor(61_000);
    await expect(status(page)).toContainText("The last check for new data failed");
  });
});

test("works without a forecast or a usual range, and calls old data delayed", async ({ page }) => {
  const file = await market();
  await serve(page, () => ({ ...file, forecast: null, usual: null }));
  await page.clock.setFixedTime(new Date(+NOW + 45 * 60_000));
  await page.goto("/live.html");
  await expect(status(page)).toContainText("Delayed");
  await expect(slider(page)).toHaveAttribute("aria-valuemax", "287");
  await expect(page.getByRole("list", { name: "Moments" })).not.toContainText("Forecast");
  await expect(page.locator("main")).not.toContainText("usually");
});

test("lights run along the lines, but not for a reader who asks for less motion", async ({ page }) => {
  const painted = () => page.locator(".scene canvas").evaluate((canvas: HTMLCanvasElement) => canvas.width > 0 && canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.some((v) => v > 0));
  await open(page);
  expect(await painted()).toBe(false);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(painted).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(painted).toBe(false);
});

test("credits AEMO, and the two pages link to each other", async ({ page }) => {
  await open(page);
  await expect(page.locator("footer")).toContainText("Source: AEMO");
  await page.getByRole("link", { name: "Four-week analysis" }).click();
  await expect(page.getByRole("navigation", { name: "Views" })).toBeVisible();
  await page.getByRole("link", { name: "Live", exact: true }).click();
  await expect(slider(page)).toBeVisible();
});

test.describe(() => {
  test.use({ timezoneId: "Australia/Sydney" });
  test("shows a visitor on daylight saving their own time too, and opens on their region", async ({ page }) => {
    await open(page);
    await expect(status(page)).toContainText("00:00 NEM time (01:00 yours)");
    await expect(page.locator("#detail")).toHaveText("New South Wales");
  });
});
