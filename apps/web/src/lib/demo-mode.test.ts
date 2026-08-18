import { afterEach, describe, expect, it, vi } from "vitest";

import { isDemoMode } from "./demo-mode";

describe("isDemoMode", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("enables the fake boundary outside production only", () => {
    vi.stubEnv("AGENT_OS_DEMO_MODE", "1");
    vi.stubEnv("NODE_ENV", "development");
    expect(isDemoMode()).toBe(true);

    vi.stubEnv("NODE_ENV", "production");
    expect(isDemoMode()).toBe(false);
  });
});
