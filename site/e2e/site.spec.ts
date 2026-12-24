import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { overflow, test, violations } from "./market";

const VIEWS = { market: "Market", network: "Network", prices: "Prices", renewables: "Wind and solar", spikes: "Price spikes", batteries: "Batteries", data: "Data" };

const open = async (page: Page, hash = "") => {
  await page.goto(`/#${hash}`);
  await expect(page.getByRole("navigation", { name: "Views" })).toBeVisible();
  await expect(page.locator(".wait")).toHaveCount(0);
};

for (const [view, title] of Object.entries(VIEWS)) {
  test(`${title} fits the screen and passes the accessibility rules`, async ({ page }) => {
    await open(page, view);
    await expect(page.getByRole("link", { name: title, exact: true })).toHaveAttribute("aria-current", "page");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await violations(page)).toEqual([]);
  });
}

test("a headline leads to its evidence, and Back returns", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /^Highest price/ }).click();
  await expect(page.locator(".report h3")).toContainText("Dec,");
  await expect(page.locator(".report .lead")).toContainText("limit");
  await page.goBack();
  await expect(page.getByRole("link", { name: "Market", exact: true })).toHaveAttribute("aria-current", "page");
});

test("an address opens the same region and period", async ({ page }) => {
  await open(page, "batteries");
  await page.getByRole("group", { name: "Region" }).getByRole("button", { name: "SA, South Australia" }).click();
  await page.getByRole("button", { name: "3 days" }).click();
  await expect(page).toHaveURL(/SA/);
  const address = page.url();
  const period = await page.locator(".step span").textContent();
  await page.goto("about:blank");
  await page.goto(address);
  await expect(page.locator(".step span")).toHaveText(period!);
  await expect(page.getByRole("group", { name: "Region" }).getByRole("button", { name: "SA, South Australia" })).toHaveAttribute("aria-pressed", "true");
});

test("the network diagram moves through time", async ({ page }) => {
  await open(page, "network");
  const time = page.locator(".map-panel b").first();
  const before = await time.textContent();
  await page.locator('.map-panel input[type="range"]').focus();
  await page.keyboard.press("ArrowLeft");
  await expect(time).not.toHaveText(before!);
  await expect(page.locator(".links tbody tr")).toHaveCount(7);
});

test("a bigger battery earns more", async ({ page }) => {
  await open(page, "batteries");
  const total = page.locator(".battery dl dd").first();
  const dollars = async () => Number((await total.textContent())!.replace(/[^\d]/g, ""));
  const before = await dollars();
  await page.locator('.battery input[type="range"]').first().focus();
  await page.keyboard.press("End");
  await expect.poll(dollars).toBeGreaterThan(before);
});

test("the CSV credits AEMO and holds the chosen period", async ({ page }) => {
  await open(page, "data");
  await page.getByRole("button", { name: "1 day" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
  const lines = (await readFile(await download.path(), "utf8")).trim().split("\n");
  expect(lines[0]).toContain("AEMO");
  expect(lines).toHaveLength(2 + 288);
});
