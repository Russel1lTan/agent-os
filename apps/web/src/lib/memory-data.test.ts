import { describe, expect, it } from "vitest";

import {
  estimateSavedMemoryTokens,
  normalizeRejectionReasons,
} from "./memory-data";

describe("estimateSavedMemoryTokens", () => {
  it("stores a conservative UTF-8 estimate for summaries without whitespace", () => {
    const summary = "https://例え.テスト/path?long=value&code=連続文字列";
    expect(estimateSavedMemoryTokens(summary)).toBe(
      new TextEncoder().encode(summary).length,
    );
  });
});

describe("normalizeRejectionReasons", () => {
  it("keeps only structured string ID/reason pairs from database JSON", () => {
    expect(
      normalizeRejectionReasons([
        { id: "memory-1", reason: "irrelevant" },
        { id: 2, reason: "invalid" },
        null,
      ]),
    ).toEqual([{ id: "memory-1", reason: "irrelevant" }]);
  });
});
