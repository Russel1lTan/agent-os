import { describe, expect, it } from "vitest";

import {
  calculateMemoryBudget,
  estimateMemoryTokens,
  selectMemories,
  type MemoryItem,
} from "./index.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const FOREIGN_OWNER_ID = "10000000-0000-4000-8000-000000000002";
const TEAM_ID = "30000000-0000-4000-8000-000000000001";
const OTHER_TEAM_ID = "30000000-0000-4000-8000-000000000002";

function memory(id: string, overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id,
    ownerId: OWNER_ID,
    scope: { type: "team", id: TEAM_ID },
    summary: "Australian resume guidance prefers concise evidence.",
    tags: ["australia", "resume"],
    sourceRunId: "50000000-0000-4000-8000-000000000001",
    importance: 0.8,
    tokenEstimate: 80,
    createdAt: "2026-08-01T00:00:00.000Z",
    lastAccessedAt: "2026-08-10T00:00:00.000Z",
    archivedAt: null,
    version: 1,
    ...overrides,
  };
}

describe("calculateMemoryBudget", () => {
  it("reserves at most the default fifteen percent for memory", () => {
    expect(calculateMemoryBudget(20_000)).toBe(3_000);
  });

  it("rounds down so a fractional token cannot exceed the limit", () => {
    expect(calculateMemoryBudget(999, 15)).toBe(149);
  });
});

describe("estimateMemoryTokens", () => {
  it("uses a conservative UTF-8 byte bound for CJK, URLs, and punctuation without whitespace", () => {
    const serialized =
      "Selected memory:\n- https://例え.テスト/very-long-path?x=1&y=2\n- 連続した日本語の記憶";
    expect(estimateMemoryTokens(serialized)).toBe(
      new TextEncoder().encode(serialized).length,
    );
  });
});

describe("selectMemories", () => {
  it("filters scope before ranking and never overfills the budget", () => {
    const result = selectMemories(
      [
        memory("40000000-0000-4000-8000-000000000001", {
          importance: 0.95,
        }),
        memory("40000000-0000-4000-8000-000000000002", {
          summary: "Australian CVs should foreground measurable outcomes.",
          importance: 0.4,
          tokenEstimate: 90,
        }),
        memory("40000000-0000-4000-8000-000000000003", {
          scope: { type: "team", id: OTHER_TEAM_ID },
        }),
        memory("40000000-0000-4000-8000-000000000004", {
          ownerId: FOREIGN_OWNER_ID,
        }),
      ],
      {
        ownerId: OWNER_ID,
        allowedScopes: [{ type: "team", id: TEAM_ID }],
        queryTerms: ["australia", "resume"],
        plannedInputTokens: 1_000,
        budgetPercent: 15,
        now: "2026-08-17T00:00:00.000Z",
      },
    );

    expect(result.selected.map((item) => item.id)).toEqual([
      "40000000-0000-4000-8000-000000000001",
    ]);
    expect(result.usedTokens).toBe(80);
    expect(result.usedTokens).toBeLessThanOrEqual(150);
    expect(result.candidateCount).toBe(4);
    expect(result.rejected).toEqual(
      expect.arrayContaining([
        {
          id: "40000000-0000-4000-8000-000000000002",
          reason: "budget_exceeded",
        },
        {
          id: "40000000-0000-4000-8000-000000000003",
          reason: "scope_mismatch",
        },
        {
          id: "40000000-0000-4000-8000-000000000004",
          reason: "scope_mismatch",
        },
      ]),
    );
  });

  it("deduplicates equivalent summaries and excludes irrelevant memory", () => {
    const result = selectMemories(
      [
        memory("40000000-0000-4000-8000-000000000011"),
        memory("40000000-0000-4000-8000-000000000012", {
          summary: "  australian   resume guidance prefers concise evidence. ",
        }),
        memory("40000000-0000-4000-8000-000000000013", {
          summary: "A sourdough starter benefits from regular feeding.",
          tags: ["baking"],
        }),
      ],
      {
        ownerId: OWNER_ID,
        allowedScopes: [{ type: "team", id: TEAM_ID }],
        queryTerms: ["australia", "resume"],
        plannedInputTokens: 10_000,
        now: "2026-08-17T00:00:00.000Z",
      },
    );

    expect(result.selected).toHaveLength(1);
    expect(result.rejected).toEqual(
      expect.arrayContaining([
        {
          id: "40000000-0000-4000-8000-000000000012",
          reason: "duplicate",
        },
        {
          id: "40000000-0000-4000-8000-000000000013",
          reason: "irrelevant",
        },
      ]),
    );
  });

  it("injects no memory when the configured budget is zero", () => {
    const result = selectMemories(
      [memory("40000000-0000-4000-8000-000000000021")],
      {
        ownerId: OWNER_ID,
        allowedScopes: [{ type: "team", id: TEAM_ID }],
        queryTerms: ["resume"],
        plannedInputTokens: 2_000,
        budgetPercent: 0,
        now: "2026-08-17T00:00:00.000Z",
      },
    );

    expect(result.selected).toEqual([]);
    expect(result.usedTokens).toBe(0);
    expect(result.rejected).toEqual([
      {
        id: "40000000-0000-4000-8000-000000000021",
        reason: "budget_exceeded",
      },
    ]);
  });
});
