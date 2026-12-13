import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          environment: "node",
          include: ["packages/shared/**/*.test.ts", "packages/server/**/*.test.ts"],
          exclude: ["**/node_modules/**", "**/*.live.test.ts"],
        },
      },
      {
        test: {
          name: "client",
          environment: "jsdom",
          include: ["packages/client/**/*.test.{ts,tsx}"],
          exclude: ["**/node_modules/**", "**/*.live.test.ts", "**/*.live.test.tsx"],
        },
      },
      {
        test: {
          name: "live",
          environment: "node",
          include: ["packages/**/*.live.test.ts"],
          exclude: ["**/node_modules/**"],
          testTimeout: 180_000,
        },
      },
    ],
  },
});
