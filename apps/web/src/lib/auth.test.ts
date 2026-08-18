import { describe, expect, it } from "vitest";

import { DEMO_OWNER_ID, resolveDemoOwnerId } from "./auth";

describe("resolveDemoOwnerId", () => {
  it("uses a valid E2E demo owner namespace", () => {
    expect(resolveDemoOwnerId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")).toBe(
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    );
  });

  it("falls back to the interactive demo owner for an invalid namespace", () => {
    expect(resolveDemoOwnerId("not-a-uuid")).toBe(DEMO_OWNER_ID);
  });
});
