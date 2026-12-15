import { defineConfig } from "@playwright/test";

// Live-mode tests: the real backend answers /api. Start everything with scripts/live-e2e.sh (temporary database, backend, this suite).
// Run by hand against a backend you started yourself: API_TARGET=http://127.0.0.1:3000 npx playwright test -c playwright.live.config.ts
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined;
const port = process.env.LIVE_PORT || "5176";
// SINGLE_URL: test the website as the backend serves it (one address), instead of through the Vite dev server.
const single = process.env.SINGLE_URL;

export default defineConfig({
  testDir: "e2e-live",
  timeout: 45_000,
  workers: 1, // one database, so the tests run one after the other
  reporter: [["list"]],
  use: { baseURL: single ?? `http://127.0.0.1:${port}`, trace: "off", launchOptions: { executablePath } },
  webServer: single ? undefined : {
    command: `npx vite --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { VITE_API: "live", API_TARGET: process.env.API_TARGET || "http://127.0.0.1:3000" },
  },
});
