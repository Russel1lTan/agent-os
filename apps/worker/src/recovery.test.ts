import { describe, expect, it } from "vitest";

import { RuntimeError } from "@agent-os/model-runtime";
import {
  QueueLeaseLostError,
  type QueueItem,
  type QueueRepository,
  type SqlExecutor,
} from "@agent-os/persistence";

import { recoverExecutionState, runRecoveryIteration } from "./recovery.js";
import { describeTerminalError, redactSecrets } from "./redact.js";
import { SupabaseExecutionStore } from "./supabase-execution-store.js";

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
  deadItems: string[] = [];

  async claim(): Promise<QueueItem | null> {
    this.claims += 1;
    return this.claims === 1 ? QUEUE_ITEM : null;
  }

  async complete(queueItemId: string, _workerId: string): Promise<void> {
    this.completed.push(queueItemId);
  }

  async reschedule(): Promise<void> {}
  async dead(queueItemId: string): Promise<void> {
    this.deadItems.push(queueItemId);
  }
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

  it("returns lease_lost when a fenced transition reports SQLSTATE 55000", async () => {
    const queue = new ReclaimingQueue();
    const exhausted: Error[] = [];
    const databaseError = Object.assign(new Error("queue lease lost"), {
      code: "55000",
    });
    const executor: SqlExecutor = {
      async query(): Promise<never> {
        throw databaseError;
      },
    };
    const store = new SupabaseExecutionStore(executor);

    const result = await runRecoveryIteration({
      queue,
      workerId: "worker-recovery",
      execute: async (item) => {
        await store.transition(
          { queueItemId: item.id, leaseToken: item.leaseToken },
          item.runId,
          { status: "queued", version: 0 },
          { type: "START_PLANNING" },
          "planning_started",
        );
      },
      onExhausted: async (_item, error) => {
        exhausted.push(error);
      },
    });

    expect(result).toEqual({
      status: "lease_lost",
      queueItemId: QUEUE_ITEM.id,
    });
    expect(exhausted).toEqual([]);
    expect(queue.deadItems).toEqual([]);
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

  it("redacts decoded service-role JWTs with realistic payload ordering only", () => {
    const serviceRoleJwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InByb2plY3QtcmVmIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc4Njk0MDAwMCwiZXhwIjoxNzg2OTQzNjAwfQ.realistic-signature";
    const authenticatedJwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InByb2plY3QtcmVmIiwicm9sZSI6ImF1dGhlbnRpY2F0ZWQiLCJzdWIiOiJ1c2VyLWlkIiwiaWF0IjoxNzg2OTQwMDAwfQ.realistic-signature";

    expect(serviceRoleJwt).not.toContain("c2VydmljZV9yb2xl");
    expect(redactSecrets(`database rejected ${serviceRoleJwt}`)).toBe(
      "database rejected [REDACTED]",
    );
    expect(redactSecrets(`database rejected ${serviceRoleJwt}-`)).toBe(
      "database rejected [REDACTED]",
    );
    expect(redactSecrets(`ordinary token ${authenticatedJwt}`)).toBe(
      `ordinary token ${authenticatedJwt}`,
    );
    expect(
      redactSecrets(
        "Supabase service key: eyJhbGciOiJIUzI1NiJ9.bm90LWpzb24.signature",
      ),
    ).toBe("Supabase service key: [REDACTED]");
    expect(
      redactSecrets("publishable key sb_publishable_0123456789abcdefgh"),
    ).toBe("publishable key sb_publishable_0123456789abcdefgh");
    expect(
      redactSecrets(
        "SUPABASE_PUBLISHABLE_KEY=sb_publishable_0123456789abcdefgh",
      ),
    ).toBe("SUPABASE_PUBLISHABLE_KEY=sb_publishable_0123456789abcdefgh");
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
