import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

const developmentPackageAliases = {
  "@agent-os/domain": fileURLToPath(
    new URL("../../packages/domain/src/index.ts", import.meta.url),
  ),
  "@agent-os/model-runtime": fileURLToPath(
    new URL("../../packages/model-runtime/src/index.ts", import.meta.url),
  ),
  "@agent-os/persistence": fileURLToPath(
    new URL("../../packages/persistence/src/index.ts", import.meta.url),
  ),
};

const nextConfig: NextConfig = {
  transpilePackages: [
    "@agent-os/domain",
    "@agent-os/model-runtime",
    "@agent-os/persistence",
  ],
  webpack(config, { dev }) {
    if (dev) {
      config.resolve.alias = {
        ...config.resolve.alias,
        ...developmentPackageAliases,
      };
    }
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
      ".cjs": [".cts", ".cjs"],
    };
    return config;
  },
};

export default nextConfig;
