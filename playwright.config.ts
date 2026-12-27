import { defineConfig } from "@playwright/test";

const baseURL = process.env.RANKER_E2E_BASE_URL ?? "http://127.0.0.1:8097";
export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  timeout: 15000,
  workers: 2,
  use: { baseURL, actionTimeout: 4000 },
  projects: [
    { name: "desktop", use: { viewport: { width: 1240, height: 850 } } },
    {
      name: "mobile",
      use: {
        viewport: { width: 360, height: 780 },
        isMobile: true,
        hasTouch: true,
        colorScheme: "dark",
      },
    },
  ],
  webServer: process.env.RANKER_E2E_BASE_URL
    ? undefined
    : { command: "npx vite preview --host 127.0.0.1 --port 8097 --strictPort", url: baseURL },
});
