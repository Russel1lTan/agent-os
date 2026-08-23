import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  completeDemoRun,
  deriveDashboardHealth,
  loadDashboardHealth,
  loadRunDetail,
  loadRunHistory,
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
      runtimeEvidence: "No recent worker claim or successful model usage",
      queueStatus: "unknown",
      runStatus: "unknown",
    });
  });

  it("does not treat a newly queued owner-scoped task as healthy", async () => {
    await submitTaskRun(OWNER_ID, {
      teamId: "44444444-4444-4444-8444-444444444444",
      goal: "Wait for worker evidence",
      inputTokenBudget: 2_000,
      memoryBudgetPercent: 15,
    });

    const health = await loadDashboardHealth(OWNER_ID);

    expect(health).toMatchObject({
      runtimeStatus: "unknown",
      queueStatus: "unknown",
      runStatus: "unknown",
      observedRuns: 1,
    });
    await expect(
      loadDashboardHealth("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
    ).resolves.toMatchObject({ runtimeStatus: "unknown", observedRuns: 0 });
  });

  it("keeps multi-agent demo history after production execution", async () => {
    const runId = await submitTaskRun(OWNER_ID, {
      teamId: "44444444-4444-4444-8444-444444444444",
      goal: "Prepare an evidence-led product brief",
      inputTokenBudget: 2_000,
      memoryBudgetPercent: 15,
    });

    await completeDemoRun(OWNER_ID, runId);

    await expect(loadRunHistory(OWNER_ID)).resolves.toContainEqual(
      expect.objectContaining({ id: runId, status: "completed" }),
    );
    const detail = await loadRunDetail(OWNER_ID, runId);
    expect(detail?.messages.map(({ sender }) => sender.name)).toEqual(
      expect.arrayContaining(["Research lead", "Editor"]),
    );
    expect(detail?.messages.map(({ messageType }) => messageType)).toEqual(
      expect.arrayContaining([
        "planning",
        "delegation",
        "review",
        "revision",
        "final",
      ]),
    );
    expect(detail?.finalOutput).toContain("editorial");
    expect(detail?.usage.length).toBeGreaterThan(0);
  });
  it("reports a recent unexpired worker claim as healthy evidence", () => {
    expect(
      deriveDashboardHealth({
        runtime: "Server runtime",
        now: new Date("2026-08-17T01:00:00.000Z"),
        runs: [],
        queueItems: [
          {
            status: "leased",
            leaseExpiresAt: "2026-08-17T01:01:00.000Z",
            updatedAt: "2026-08-17T00:59:30.000Z",
          },
        ],
        usageCreatedAt: [],
        successfulUsageCreatedAt: [],
      }),
    ).toMatchObject({
      runtimeStatus: "healthy",
      runtimeEvidence: "Observed an active worker claim",
      queueStatus: "healthy",
      runStatus: "unknown",
    });
  });

  it("requires successful model usage rather than a recent failed attempt", () => {
    expect(
      deriveDashboardHealth({
        runtime: "Server runtime",
        now: new Date("2026-08-17T01:00:00.000Z"),
        runs: [{ status: "running", updatedAt: "2026-08-17T00:59:30.000Z" }],
        queueItems: [],
        usageCreatedAt: ["2026-08-17T00:59:45.000Z"],
        successfulUsageCreatedAt: [],
      }),
    ).toMatchObject({
      runtimeStatus: "unknown",
      queueStatus: "unknown",
      runStatus: "unknown",
      usageRequests: 1,
    });
  });

  it("reports recent successful model usage as healthy runtime and run evidence", () => {
    expect(
      deriveDashboardHealth({
        runtime: "Server runtime",
        now: new Date("2026-08-17T01:00:00.000Z"),
        runs: [{ status: "running", updatedAt: "2026-08-17T00:59:30.000Z" }],
        queueItems: [],
        usageCreatedAt: ["2026-08-17T00:59:45.000Z"],
        successfulUsageCreatedAt: ["2026-08-17T00:59:45.000Z"],
      }),
    ).toMatchObject({
      runtimeStatus: "healthy",
      runtimeEvidence: "Observed successful model usage",
      queueStatus: "unknown",
      runStatus: "healthy",
    });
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
        successfulUsageCreatedAt: [],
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
