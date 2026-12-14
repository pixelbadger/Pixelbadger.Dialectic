import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

// `pnpm e2e` assumes `pnpm build` has already been run (the server serves packages/client/dist).
// The server runs with the fake LLM on its own port and a fresh temp data dir.
// The dir is created once per run (workers re-load this config, so reuse the env value)
// and removed by e2e/global-teardown.ts.
process.env.DIALECTIC_E2E_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "dialectic-e2e-"));
const dataDir = process.env.DIALECTIC_E2E_DATA_DIR;

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  retries: 0,
  reporter: "list",
  globalTeardown: "./e2e/global-teardown.ts",
  outputDir: "test-results",
  use: { baseURL: "http://127.0.0.1:5310" },
  webServer: {
    command: "node packages/server/src/main.ts",
    url: "http://127.0.0.1:5310/api/templates",
    reuseExistingServer: false,
    timeout: 30000,
    env: { DIALECTIC_LLM: "fake", PORT: "5310", DIALECTIC_DATA_DIR: dataDir },
  },
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        launchOptions: {
          executablePath:
            process.env.PLAYWRIGHT_CHROMIUM ??
            `${os.homedir()}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`,
        },
      },
    },
  ],
});
