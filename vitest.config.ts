import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "core",
          environment: "node",
          include: ["packages/**/*.test.ts", "apps/worker/**/*.test.ts"],
        },
      },
      "apps/web/vitest.config.ts",
    ],
  },
});
