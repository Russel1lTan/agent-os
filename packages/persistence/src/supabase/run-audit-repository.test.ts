import { describe, expect, it } from "vitest";

import { QueueLeaseLostError } from "./queue-repository.js";
import { SupabaseRunAuditRepository } from "./run-audit-repository.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const RUN_ID = "60000000-0000-4000-8000-000000000001";
const FENCE = {
  queueItemId: "70000000-0000-4000-8000-000000000001",
  leaseToken: "90000000-0000-4000-8000-000000000001",
};

describe("SupabaseRunAuditRepository", () => {
  it("persists zero-selection retrieval reasons and a per-request usage row with owner/run/step fields", async () => {
    const calls: Array<{ text: string; parameters: readonly unknown[] }> = [];
    const repository = new SupabaseRunAuditRepository({
      async query<T extends Record<string, unknown>>(
        text: string,
        parameters: readonly unknown[] = [],
      ): Promise<readonly T[]> {
        calls.push({ text, parameters });
        return [];
      },
    });

    await repository.saveAttemptAudit(FENCE, {
      retrieval: {
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        requestKey: "planning",
        attemptIndex: 0,
        outcome: "provider_error",
        queryTerms: ["evidence"],
        candidateCount: 2,
        selectedMemoryIds: [],
        rejectionReasons: [
          { id: "80000000-0000-4000-8000-000000000001", reason: "irrelevant" },
        ],
        memoryTokens: 0,
        taskTokens: 44,
        durationMs: 3,
      },
      usage: {
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        requestKey: "planning",
        attemptIndex: 0,
        outcome: "provider_error",
        model: "gpt-5",
        requestClass: "planning",
        inputTokens: 7,
        cachedInputTokens: 1,
        outputTokens: 2,
      },
    });

    expect(calls).toEqual([
      expect.objectContaining({
        text: expect.stringContaining("private.save_execution_attempt_audit"),
        parameters: [
          FENCE.queueItemId,
          FENCE.leaseToken,
          "planning",
          0,
          null,
          "provider_error",
          ["evidence"],
          2,
          [],
          JSON.stringify([
            {
              id: "80000000-0000-4000-8000-000000000001",
              reason: "irrelevant",
            },
          ]),
          0,
          44,
          3,
          "gpt-5",
          "planning",
          7,
          1,
          2,
        ],
      }),
    ]);
  });

  it("translates an audit lease guard failure into QueueLeaseLostError", async () => {
    const databaseError = Object.assign(new Error("queue lease lost"), {
      code: "55000",
    });
    const repository = new SupabaseRunAuditRepository({
      async query(): Promise<never> {
        throw databaseError;
      },
    });

    await expect(
      repository.saveAttemptAudit(FENCE, {
        retrieval: {
          ownerId: OWNER_ID,
          runId: RUN_ID,
          stepId: null,
          requestKey: "planning",
          attemptIndex: 0,
          outcome: "provider_error",
          queryTerms: [],
          candidateCount: 0,
          selectedMemoryIds: [],
          rejectionReasons: [],
          memoryTokens: 0,
          taskTokens: 10,
          durationMs: 1,
        },
        usage: {
          ownerId: OWNER_ID,
          runId: RUN_ID,
          stepId: null,
          requestKey: "planning",
          attemptIndex: 0,
          outcome: "provider_error",
          model: "gpt-5",
          requestClass: "planning",
          inputTokens: 1,
          cachedInputTokens: 0,
          outputTokens: 0,
        },
      }),
    ).rejects.toBeInstanceOf(QueueLeaseLostError);
  });
});
