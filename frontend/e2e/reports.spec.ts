import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function login(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("demo-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("main h1")).toBeVisible();
}
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
const openTrend = async (page: Page) => {
  await page.goto("/patients/1");
  await page.getByRole("button", { name: "Trend", exact: true }).click();
};

test("the trend of a patient is a chart with a readout, a range and a table", async ({ page }) => {
  await login(page, "nurse@example.test");
  await openTrend(page);
  const points = page.locator("svg [role=img]");
  await expect(points.first()).toBeVisible();
  expect(await points.count()).toBeGreaterThan(5); // 14 days, a few may have nothing to judge
  await points.nth(2).focus();
  await expect(page.getByText(/% compliant \(\d+ of \d+ observations\)/)).toBeVisible();
  await page.getByRole("button", { name: "7 days" }).click();
  expect(await points.count()).toBeLessThanOrEqual(7);
  await page.getByRole("button", { name: "30 days" }).click();
  expect(await points.count()).toBeGreaterThan(14);
  await page.getByRole("button", { name: "Show as table" }).click();
  await expect(page.getByRole("table", { name: "Days with the prescribed aid" })).toBeVisible();
  expect(await page.locator("tbody tr").count()).toBe(30);
  await page.getByRole("button", { name: "Show chart" }).click();
  await expect(points.first()).toBeVisible();
});

test("the trend has no accessibility violations and fits a phone, chart and table, light and dark", async ({ page }) => {
  await login(page, "nurse@example.test");
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await openTrend(page);
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      expect((await new AxeBuilder({ page }).analyze()).violations, `chart ${width} ${theme}`).toEqual([]);
      expect(await overflows(page), `overflow ${width}`).toBe(false);
      await page.getByRole("button", { name: "Show as table" }).click();
      expect((await new AxeBuilder({ page }).analyze()).violations, `table ${width} ${theme}`).toEqual([]);
      expect(await overflows(page), `table overflow ${width}`).toBe(false);
    }
  }
});

test("the weekly report shows a summary, a row per patient and moves between weeks", async ({ page }) => {
  await login(page, "admin@example.test");
  await page.getByRole("link", { name: "Reports" }).first().click();
  await expect(page.getByRole("heading", { name: "Weekly report" })).toBeVisible();
  await expect(page.getByText("Monday to Sunday")).toBeVisible();
  await expect(page.getByRole("table", { name: "Weekly report per patient" }).getByRole("row")).toHaveCount(3); // head + two patients
  const before = await page.locator("main header p").last().textContent();
  await page.getByRole("button", { name: "‹ Previous week" }).click();
  expect(await page.locator("main header p").last().textContent()).not.toBe(before);
  await expect(page.getByRole("button", { name: "Next week ›" })).toBeEnabled();
  await page.getByRole("button", { name: "Next week ›" }).click();
  await expect(page.getByRole("button", { name: "Next week ›" })).toBeDisabled(); // the current week is not complete
});

test("the report file holds codes and initials, never a full name", async ({ page }) => {
  await login(page, "admin@example.test");
  await page.goto("/reports");
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
  expect(file.suggestedFilename()).toMatch(/^weekly-report-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = await readFile((await file.path())!, "utf8");
  expect(text.split("\n")[0]).toContain("patient_code");
  expect(text).toContain("P-0042");
  expect(text).not.toContain("Demo Patient");
});

test("a nurse sees only assigned patients in the report; family have no report", async ({ page }) => {
  await login(page, "nurse2@example.test");
  await page.goto("/reports");
  const table = page.getByRole("table", { name: "Weekly report per patient" });
  await expect(table).toContainText("P-0043");
  await expect(table).not.toContainText("P-0042");
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await login(page, "family@example.test");
  await expect(page.getByRole("link", { name: "Reports" })).toHaveCount(0);
  await page.goto("/reports");
  await expect(page).toHaveURL(/\/home$/);
});

test("the report passes axe and fits a phone, in both themes", async ({ page }) => {
  await login(page, "admin@example.test");
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const theme of ["light", "dark"]) {
      await page.goto("/reports");
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      expect((await new AxeBuilder({ page }).analyze()).violations, `${width} ${theme}`).toEqual([]);
      expect(await overflows(page), `overflow ${width}`).toBe(false);
    }
  }
});
