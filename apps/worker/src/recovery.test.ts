import { describe, expect, it } from "vitest";

import { RuntimeError } from "@agent-os/model-runtime";
import {
  QueueLeaseLostError,
  type QueueItem,
  type QueueRepository,
} from "@agent-os/persistence";

import { recoverExecutionState, runRecoveryIteration } from "./recovery.js";
import { describeTerminalError, redactSecrets } from "./redact.js";

const QUEUE_ITEM: QueueItem = {
  id: "70000000-0000-4000-8000-000000000010",
  ownerId: "10000000-0000-4000-8000-000000000001",
  runId: "60000000-0000-4000-8000-000000000001",
  stepId: null,
  idempotencyKey: "run:60000000-0000-4000-8000-000000000001:recovery",
  attemptCount: 2,
  leaseOwner: "worker-recovery",
  leaseToken: "90000000-0000-4000-8000-000000000010",
  executionId: "a0000000-0000-4000-8000-000000000010",
  leaseExpiresAt: "2026-08-17T01:01:00.000Z",
  payload: {},
};

class ReclaimingQueue implements QueueRepository {
  claims = 0;
  completed: string[] = [];

  async claim(): Promise<QueueItem | null> {
    this.claims += 1;
    return this.claims === 1 ? QUEUE_ITEM : null;
  }

  async complete(queueItemId: string, _workerId: string): Promise<void> {
    this.completed.push(queueItemId);
  }

  async reschedule(): Promise<void> {}
  async dead(): Promise<void> {}
}

describe("recovery", () => {
  it("reclaims expired work once through the durable queue claim", async () => {
    const queue = new ReclaimingQueue();

    const result = await runRecoveryIteration({
      queue,
      workerId: "worker-recovery",
      execute: async (item) => queue.complete(item.id, item.leaseToken),
      onExhausted: async () => undefined,
    });

    expect(result).toEqual({ status: "executed", queueItemId: QUEUE_ITEM.id });
    expect(queue.claims).toBe(1);
    expect(queue.completed).toEqual([QUEUE_ITEM.id]);
  });

  it("does not let a worker that lost its lease commit recovery work", async () => {
    const queue = new ReclaimingQueue();

    const result = await runRecoveryIteration({
      queue,
      workerId: "worker-recovery",
      execute: async () => {
        throw new QueueLeaseLostError();
      },
      onExhausted: async () => undefined,
    });

    expect(result).toEqual({
      status: "lease_lost",
      queueItemId: QUEUE_ITEM.id,
    });
    expect(queue.completed).toEqual([]);
  });

  it("reuses completed steps after restart", () => {
    const recovered = recoverExecutionState(
      [
        { id: "research", dependsOn: [] },
        { id: "review", dependsOn: ["research"] },
      ],
      [{ id: "research", status: "completed", output: "Verified evidence" }],
    );

    expect(recovered.completedOutputs).toEqual(
      new Map([["research", "Verified evidence"]]),
    );
    expect(recovered.remainingStepIds).toEqual(["review"]);
    expect(recovered.canRun("review")).toBe(true);
  });

  it("does not allow partial output to satisfy a dependency", () => {
    const recovered = recoverExecutionState(
      [
        { id: "research", dependsOn: [] },
        { id: "review", dependsOn: ["research"] },
      ],
      [{ id: "research", status: "running", output: "Partial draft" }],
    );

    expect(recovered.completedOutputs.size).toBe(0);
    expect(recovered.canRun("review")).toBe(false);
  });
});

describe("safe diagnostics", () => {
  it("replaces API keys and bearer tokens with a redaction marker", () => {
    expect(
      redactSecrets(
        "OPENAI_API_KEY=sk-proj-0123456789abcdefgh Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature",
      ),
    ).toBe("OPENAI_API_KEY=[REDACTED] Authorization: Bearer [REDACTED]");
  });

  it("redacts Supabase secret keys and legacy service-role JWTs without masking ordinary text", () => {
    expect(
      redactSecrets(
        "Invalid API key sb_secret_0123456789abcdefghijklmnopqrstuvwxyz",
      ),
    ).toBe("Invalid API key [REDACTED]");
    expect(
      redactSecrets(
        "service key eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.signature",
      ),
    ).toBe("service key [REDACTED]");
    expect(redactSecrets("publishable status remains readable")).toBe(
      "publishable status remains readable",
    );
  });

  it("returns a safe user summary and structured code for terminal errors", () => {
    const error = new RuntimeError("authentication");
    error.message =
      "OpenAI runtime error: authentication (sk-proj-0123456789abcdefgh)";

    expect(describeTerminalError(error)).toEqual({
      code: "authentication",
      userSummary:
        "The model credentials were rejected. Check the server-side runtime configuration.",
      diagnostic: "OpenAI runtime error: authentication ([REDACTED])",
    });
  });
});
