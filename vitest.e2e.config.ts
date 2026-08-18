import { fileURLToPath } from "node:url";

import react from "./apps/web/node_modules/@vitejs/plugin-react/dist/index.js";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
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
    environment: "jsdom",
    include: ["tests/e2e/**/*.spec.ts"],
    setupFiles: ["./apps/web/src/test/setup.ts"],
  },
});
