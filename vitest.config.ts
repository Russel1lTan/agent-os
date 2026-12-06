import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@agent-os/domain": fileURLToPath(
        new URL("./packages/domain/src/index.ts", import.meta.url),
      ),
      "@agent-os/model-runtime": fileURLToPath(
        new URL("./packages/model-runtime/src/index.ts", import.meta.url),
      ),
      "@agent-os/persistence": fileURLToPath(
        new URL("./packages/persistence/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "core",
          environment: "node",
          include: ["packages/**/*.test.ts", "apps/worker/**/*.test.ts"],
          exclude: [
            "packages/**/*.integration.test.ts",
            "apps/worker/**/*.integration.test.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "database-integration",
          environment: "node",
          include: [
            "packages/**/*.integration.test.ts",
            "apps/worker/**/*.integration.test.ts",
          ],
          fileParallelism: false,
        },
      },
      "apps/web/vitest.config.ts",
    ],
  },
});
