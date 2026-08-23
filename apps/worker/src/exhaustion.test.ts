import { describe, expect, it } from "vitest";

import { type RunAction, type RunState } from "@agent-os/domain";
import { type ExecutionFence, type QueueItem } from "@agent-os/persistence";

import {
  type ExecuteRunStore,
  type RunExecutionRecord,
} from "./execute-run.js";
import { handleExhaustedRun } from "./exhaustion.js";
import { type SafeWorkerError } from "./recovery.js";

const QUEUE_ITEM: QueueItem = {
  id: "70000000-0000-4000-8000-000000000010",
  ownerId: "10000000-0000-4000-8000-000000000001",
  runId: "60000000-0000-4000-8000-000000000001",
  stepId: null,
  idempotencyKey: "run:60000000-0000-4000-8000-000000000001:recovery",
  attemptCount: 3,
  leaseOwner: "worker-recovery",
  leaseToken: "90000000-0000-4000-8000-000000000010",
  executionId: "a0000000-0000-4000-8000-000000000010",
  leaseExpiresAt: "2026-08-17T01:01:00.000Z",
  leaseRemainingMs: 30_000,
  payload: {},
};

const safeError = Object.assign(new Error("safe failure"), {
  code: "worker_failure" as const,
  userSummary: "The run could not be completed.",
  diagnostic: "safe failure",
  retryable: false,
}) satisfies SafeWorkerError;

type ExhaustionStore = Pick<
  ExecuteRunStore,
  "findRun" | "transition" | "acknowledgeTerminalQueueItem"
>;

class TerminalRunStore implements ExhaustionStore {
  readonly acknowledgedStatuses: Array<"completed" | "failed" | "cancelled"> =
    [];
  readonly acknowledgementFences: ExecutionFence[] = [];
  readonly transitions: Array<{
    fence: ExecutionFence;
    action: RunAction;
    eventType: string;
    error: Pick<SafeWorkerError, "code" | "userSummary" | "diagnostic">;
  }> = [];

  constructor(
    private readonly record: RunExecutionRecord,
    private readonly acknowledgementError?: Error,
  ) {}

  async findRun(runId: string): Promise<RunExecutionRecord | null> {
    return runId === this.record.id ? this.record : null;
  }

  async transition(
    fence: ExecutionFence,
    _runId: string,
    state: RunState,
    action: RunAction,
    eventType: string,
    error?: Pick<SafeWorkerError, "code" | "userSummary" | "diagnostic">,
  ): Promise<RunState> {
    this.transitions.push({
      fence,
      action,
      eventType,
      error: error ?? {
        code: "worker_failure",
        userSummary: "missing",
        diagnostic: "missing",
      },
    });
    return {
      status: action.type === "FAIL" ? "failed" : state.status,
      version: state.version + 1,
    };
  }

  async acknowledgeTerminalQueueItem(
    fence: ExecutionFence,
    status: "completed" | "failed" | "cancelled",
  ): Promise<void> {
    if (this.acknowledgementError !== undefined) {
      throw this.acknowledgementError;
    }
    this.acknowledgementFences.push(fence);
    this.acknowledgedStatuses.push(status);
  }
}

function runRecord(status: RunState["status"]): RunExecutionRecord {
  return {
    id: QUEUE_ITEM.runId,
    ownerId: QUEUE_ITEM.ownerId,
    goal: "Recover terminal work",
    state: { status, version: 4 },
    durablePlan: null,
    inputTokenBudget: 1_000,
    memoryBudgetPercent: 10,
    snapshot: {} as RunExecutionRecord["snapshot"],
  };
}

describe("handleExhaustedRun", () => {
  it("acknowledges terminal completed work without a failure transition", async () => {
    const terminalStore = new TerminalRunStore(runRecord("completed"));

    expect(await handleExhaustedRun(terminalStore, QUEUE_ITEM, safeError)).toBe(
      "handled",
    );
    expect(terminalStore.acknowledgedStatuses).toEqual(["completed"]);
    expect(terminalStore.acknowledgementFences).toEqual([
      {
        queueItemId: QUEUE_ITEM.id,
        leaseToken: QUEUE_ITEM.leaseToken,
      },
    ]);
    expect(terminalStore.transitions).toEqual([]);
  });

  it("fails an active running run with its queue fence before dead-lettering", async () => {
    const activeStore = new TerminalRunStore(runRecord("running"));

    await expect(
      handleExhaustedRun(activeStore, QUEUE_ITEM, safeError),
    ).resolves.toBe("dead");
    expect(activeStore.transitions).toEqual([
      {
        fence: {
          queueItemId: QUEUE_ITEM.id,
          leaseToken: QUEUE_ITEM.leaseToken,
        },
        error: {
          code: "worker_failure",
          userSummary: "The run could not be completed.",
          diagnostic: "safe failure",
        },
        action: { type: "FAIL" },
        eventType: "run_failed",
      },
    ]);
    expect(activeStore.acknowledgedStatuses).toEqual([]);
  });

  it("propagates terminal acknowledgement errors without a failure transition", async () => {
    const terminalStore = new TerminalRunStore(
      runRecord("cancelled"),
      new Error("temporary acknowledgement failure"),
    );

    await expect(
      handleExhaustedRun(terminalStore, QUEUE_ITEM, safeError),
    ).rejects.toThrow("temporary acknowledgement failure");
    expect(terminalStore.transitions).toEqual([]);
  });
});
