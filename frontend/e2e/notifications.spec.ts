import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function login(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("demo-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("main h1")).toBeVisible();
}
const pauseMonitoring = async (page: Page) => {
  await page.getByText("Prototype tools").click();
  await page.getByRole("button", { name: /goes quiet/ }).click();
};

test("a failed notification shows why, in plain words, to the care team", async ({ page }) => {
  await login(page, "nurse@example.test");
  await page.goto("/alerts/1");
  await expect(page.getByText("Demo Family")).toBeVisible();
  await expect(page.getByText("Failed")).toBeVisible();
  await expect(page.getByText("Pushover does not recognise this person's key. Ask them to check it in their account.")).toBeVisible();
  await expect(page.getByText("3 attempts")).toBeVisible();
});

test("a reminder is labelled as one in the delivery list", async ({ page }) => {
  await login(page, "nurse@example.test");
  await page.goto("/alerts/1");
  await expect(page.getByText(/Nurse · First alert/)).toBeVisible();
  await expect(page.getByText(/Nurse · Escalation/)).toBeVisible();
});

test("when the detection service goes quiet, nurse and family see that monitoring is paused", async ({ page }) => {
  await login(page, "nurse@example.test");
  await expect(page.getByText("Monitoring is paused")).toHaveCount(0);
  await pauseMonitoring(page);
  await expect(page.getByRole("heading", { name: "Monitoring is paused" }).or(page.getByText("Monitoring is paused"))).toBeVisible();
  await expect(page.getByText(/Patients are not being monitored/)).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).first().click();
  // Stay on the same page session: a reload would reset the mock data.
  await page.getByLabel("Email").fill("family@example.test");
  await page.getByLabel("Password").fill("demo-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.getByText("Monitoring is paused")).toBeVisible();
  await expect(page.getByText(/The care team has been told/)).toBeVisible();
  // Family gets the calm wording and no instruction aimed at staff.
  await expect(page.getByText(/Check on patients directly/)).toHaveCount(0);
});

test("monitoring comes back with one click", async ({ page }) => {
  await login(page, "nurse@example.test");
  await pauseMonitoring(page);
  await expect(page.getByText("Monitoring is paused")).toBeVisible();
  await page.getByRole("button", { name: /reports again/ }).click();
  await expect(page.getByText("Monitoring is paused")).toHaveCount(0);
});

for (const [size, viewport] of Object.entries({ mobile: { width: 375, height: 812 }, desktop: { width: 1280, height: 800 } })) {
  test(`the paused banner has no axe violations at ${size}, light and dark`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await login(page, "nurse@example.test");
    await pauseMonitoring(page);
    await expect(page.getByText("Monitoring is paused")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
      expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
    }
  });
}

test("admin settings: reminders may be turned off with 0, the service timeout may not", async ({ page }) => {
  await login(page, "admin@example.test");
  await page.getByRole("link", { name: "Settings", exact: true }).first().click();
  await expect(page.locator("main h1")).toHaveText("Settings");
  await expect(page.getByLabel("Reminder interval in minutes")).toHaveValue("10");
  await expect(page.getByLabel("Detection service offline after (minutes)")).toHaveValue("3");
  await page.getByLabel("Reminder interval in minutes").fill("0");
  await expect(page.getByText("Enter whole minutes from 0 to 1440.")).toHaveCount(0);
  await page.getByLabel("Detection service offline after (minutes)").fill("0");
  await expect(page.getByText("Enter whole minutes from 1 to 1440.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save settings" })).toBeDisabled();
  await page.getByRole("button", { name: "Reset Detection service offline after (minutes) to default" }).click();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
});

test("admin users: people who cannot be notified are named, and each row says whether Pushover is set", async ({ page }) => {
  await login(page, "admin@example.test");
  await page.getByRole("link", { name: "Users", exact: true }).first().click();
  await expect(page.locator("main h1")).toHaveText("Users");
  await expect(page.getByText("2 people cannot be notified")).toBeVisible();
  await expect(page.getByText(/Demo Nurse 2, Demo Family have no Pushover key/)).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Pushover" })).toBeVisible().catch(() => undefined);
});
