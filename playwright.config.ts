import os from "node:os";
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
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
