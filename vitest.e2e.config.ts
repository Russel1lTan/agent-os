import react from "./apps/web/node_modules/@vitejs/plugin-react/dist/index.js";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    include: ["tests/e2e/**/*.spec.ts"],
    setupFiles: ["./apps/web/src/test/setup.ts"],
  },
});
