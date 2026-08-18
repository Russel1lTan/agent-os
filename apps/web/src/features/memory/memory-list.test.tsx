import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { MemoryAudit } from "@/lib/memory-data";

import { MemoryList } from "./memory-list";

describe("MemoryList retrieval audit", () => {
  it("renders accessible selected IDs and structured rejection reasons", () => {
    const audit: MemoryAudit = {
      memories: [],
      retrievals: [
        {
          runId: "60000000-0000-4000-8000-000000000001",
          stepId: "70000000-0000-4000-8000-000000000001",
          queryTerms: ["evidence"],
          candidateCount: 3,
          selectedMemoryIds: ["80000000-0000-4000-8000-000000000001"],
          rejectionReasons: [
            {
              id: "80000000-0000-4000-8000-000000000002",
              reason: "irrelevant",
            },
            {
              id: "80000000-0000-4000-8000-000000000003",
              reason: "scope_mismatch",
            },
          ],
          memoryTokens: 40,
          taskTokens: 120,
          durationMs: 2,
          createdAt: "2026-08-17T00:00:00.000Z",
        },
      ],
    };

    render(<MemoryList audit={audit} />);

    expect(
      screen.getByRole("group", { name: "Retrieval details" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("Audit details"));
    expect(
      screen.getByText("80000000-0000-4000-8000-000000000001"),
    ).toBeVisible();
    expect(
      screen.getByText(/80000000-0000-4000-8000-000000000002/),
    ).toHaveTextContent("irrelevant");
    expect(
      screen.getByText(/80000000-0000-4000-8000-000000000003/),
    ).toHaveTextContent("scope mismatch");
  });
});
