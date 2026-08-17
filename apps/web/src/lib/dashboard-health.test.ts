import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  deriveDashboardHealth,
  loadDashboardHealth,
  submitTaskRun,
} from "./run-data";

const OWNER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("dashboard health", () => {
  beforeEach(() => {
    vi.stubEnv("AGENT_OS_DEMO_MODE", "1");
  });

  it("reports unknown when configuration exists without observed activity", async () => {
    const health = await loadDashboardHealth(OWNER_ID);

    expect(health).toMatchObject({
      runtime: "Fake runtime",
      runtimeStatus: "unknown",
      runtimeEvidence: "No recent durable activity",
      queueStatus: "unknown",
      runStatus: "unknown",
    });
  });

  it("reports healthy only after recent owner-scoped durable activity", async () => {
    await submitTaskRun(OWNER_ID, {
      teamId: "44444444-4444-4444-8444-444444444444",
      goal: "Observe recent activity",
      inputTokenBudget: 2_000,
      memoryBudgetPercent: 15,
    });

    const health = await loadDashboardHealth(OWNER_ID);

    expect(health).toMatchObject({
      runtimeStatus: "healthy",
      queueStatus: "healthy",
      runStatus: "healthy",
      observedRuns: 1,
    });
    await expect(
      loadDashboardHealth("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
    ).resolves.toMatchObject({ runtimeStatus: "unknown", observedRuns: 0 });
  });

  it("reports degraded for stale leases and recent terminal failures", () => {
    expect(
      deriveDashboardHealth({
        runtime: "Server runtime",
        now: new Date("2026-08-17T01:00:00.000Z"),
        runs: [{ status: "failed", updatedAt: "2026-08-17T00:45:00.000Z" }],
        queueItems: [
          {
            status: "leased",
            leaseExpiresAt: "2026-08-17T00:59:00.000Z",
            updatedAt: "2026-08-17T00:58:00.000Z",
          },
        ],
        usageCreatedAt: [],
      }),
    ).toMatchObject({
      runtimeStatus: "degraded",
      queueStatus: "degraded",
      runStatus: "degraded",
      staleLeaseCount: 1,
      recentFailureCount: 1,
    });
  });
});
