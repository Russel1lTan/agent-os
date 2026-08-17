import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  use: { baseURL: "http://localhost:3100", launchOptions: { executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" } },
  webServer: { command: "npm run dev --workspace @agent-os/web -- --port 3100", url: "http://localhost:3100/tasks/new", reuseExistingServer: false, env: { ...process.env, AGENT_OS_DEMO_MODE: "1" } },
});
