import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

describe("repository tooling coverage", () => {
  it("formats the maintained workspace comprehensively with explicit exclusions", () => {
    const packageJson = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { scripts: Record<string, string> };
    const ignored = readFileSync(
      new URL("../../../.prettierignore", import.meta.url),
      "utf8",
    );

    expect(packageJson.scripts["format:check"]).toBe(
      "prettier --check . --ignore-unknown",
    );
    expect(packageJson.scripts.format).toBe(
      "prettier --write . --ignore-unknown",
    );
    expect(ignored).toContain("node_modules/");
    expect(ignored).toContain("**/.next/");
    expect(ignored).toContain("**/dist/");
    expect(ignored).toContain("coverage/");
    expect(ignored).toContain("playwright-report/");
    expect(ignored).toContain("test-results/");
    expect(ignored).toContain(".superpowers/");
    expect(ignored).toContain("supabase/.temp/");
    expect(ignored).toContain("**/*.tsbuildinfo");
    expect(ignored).toContain("package-lock.json");
  });
});
