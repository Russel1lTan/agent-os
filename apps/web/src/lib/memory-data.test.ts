import { describe, expect, it } from "vitest";

import { estimateSavedMemoryTokens } from "./memory-data";

describe("estimateSavedMemoryTokens", () => {
  it("stores a conservative UTF-8 estimate for summaries without whitespace", () => {
    const summary = "https://例え.テスト/path?long=value&code=連続文字列";
    expect(estimateSavedMemoryTokens(summary)).toBe(new TextEncoder().encode(summary).length);
  });
});
