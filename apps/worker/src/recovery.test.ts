import { afterEach, describe, expect, it, vi } from "vitest";

import { RuntimeError } from "@agent-os/model-runtime";
import {
  QueueLeaseLostError,
  type LeaseWindow,
  type QueueItem,
  type QueueRepository,
  type SqlExecutor,
} from "@agent-os/persistence";

import { TransientPersistenceError } from "./persistence-error.js";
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
  leaseRemainingMs: 30_000,
  payload: {},
};

class ReclaimingQueue implements QueueRepository {
  claims = 0;
  completed: string[] = [];
  deadItems: string[] = [];
  rescheduled: Array<{ id: string; token: string; availableAt: string }> = [];
  renewals: Array<{ id: string; token: string; seconds: number }> = [];

  constructor(
    private readonly item: QueueItem = QUEUE_ITEM,
    private readonly renewal: LeaseWindow | Error = {
      expiresAt: "2099-01-01T00:01:00.000Z",
      remainingMs: 60_000,
    },
  ) {}

  async claim(): Promise<QueueItem | null> {
    this.claims += 1;
    return this.claims === 1 ? this.item : null;
  }

  async renew(
    queueItemId: string,
    leaseToken: string,
    leaseSeconds: number,
    _signal?: AbortSignal,
  ): Promise<LeaseWindow> {
    this.renewals.push({
      id: queueItemId,
      token: leaseToken,
      seconds: leaseSeconds,
    });
    if (this.renewal instanceof Error) throw this.renewal;
    return this.renewal;
  }

  async complete(queueItemId: string, _workerId: string): Promise<void> {
    this.completed.push(queueItemId);
  }

  async reschedule(
    queueItemId: string,
    leaseToken: string,
    availableAt: string,
  ): Promise<void> {
    this.rescheduled.push({ id: queueItemId, token: leaseToken, availableAt });
  }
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
      onExhausted: async () => "dead",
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
      onExhausted: async () => "dead",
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
        return "dead";
      },
    });

    expect(result).toEqual({
      status: "lease_lost",
      queueItemId: QUEUE_ITEM.id,
    });
    expect(exhausted).toEqual([]);
    expect(queue.deadItems).toEqual([]);
  });

  it("reschedules a transient collaboration persistence failure", async () => {
    const queue = new ReclaimingQueue();
    const result = await runRecoveryIteration({
      queue,
      workerId: "worker-recovery",
      now: () => new Date("2026-08-17T01:00:00.000Z"),
      retryDelayMs: 30_000,
      execute: async () => {
        throw new TransientPersistenceError();
      },
      onExhausted: async () => "dead",
    });

    expect(result).toEqual({
      status: "rescheduled",
      queueItemId: QUEUE_ITEM.id,
    });
    expect(queue.rescheduled).toEqual([
      {
        id: QUEUE_ITEM.id,
        token: QUEUE_ITEM.leaseToken,
        availableAt: "2026-08-17T01:00:30.000Z",
      },
    ]);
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

  it("returns acknowledged without dead-lettering when exhausted work is already terminal", async () => {
    const queue = new ReclaimingQueue();

    const result = await runRecoveryIteration({
      queue,
      workerId: "worker-recovery",
      execute: async () => {
        throw new RuntimeError("authentication");
      },
      onExhausted: async () => "handled",
    });

    expect(result).toEqual({
      status: "acknowledged",
      queueItemId: QUEUE_ITEM.id,
    });
    expect(queue.deadItems).toEqual([]);
  });

  it("leaves terminal work reclaimable when acknowledgement fails transiently", async () => {
    const failingQueue = new ReclaimingQueue();
    const reclaimedItem = {
      ...QUEUE_ITEM,
      leaseToken: "90000000-0000-4000-8000-000000000011",
      executionId: "a0000000-0000-4000-8000-000000000011",
    };
    const reclaimedFences: Array<{ id: string; leaseToken: string }> = [];

    await expect(
      runRecoveryIteration({
        queue: failingQueue,
        workerId: "worker-recovery",
        execute: async () => {
          throw new RuntimeError("authentication");
        },
        onExhausted: async () => {
          throw new Error("temporary acknowledgement failure");
        },
      }),
    ).rejects.toThrow("temporary acknowledgement failure");
    expect(failingQueue.deadItems).toEqual([]);

    const reclaimedQueue = new ReclaimingQueue(reclaimedItem);
    await expect(
      runRecoveryIteration({
        queue: reclaimedQueue,
        workerId: "worker-recovery",
        execute: async () => {
          throw new RuntimeError("authentication");
        },
        onExhausted: async (item) => {
          reclaimedFences.push({ id: item.id, leaseToken: item.leaseToken });
          return "handled";
        },
      }),
    ).resolves.toEqual({ status: "acknowledged", queueItemId: QUEUE_ITEM.id });
    expect(reclaimedFences).toEqual([
      { id: reclaimedItem.id, leaseToken: reclaimedItem.leaseToken },
    ]);
    expect(reclaimedQueue.deadItems).toEqual([]);
  });
});

describe("lease heartbeat", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renews a long-running claim before its deadline and passes one abort signal", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-08-17T01:00:00.000Z");
    const claimed = {
      ...QUEUE_ITEM,
      leaseExpiresAt: "2026-08-17T01:01:00.000Z",
    };
    const queue = new ReclaimingQueue(claimed, {
      expiresAt: "2026-08-17T01:01:20.000Z",
      remainingMs: 60_000,
    });
    let finish!: () => void;
    const execution = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let executionSignal: AbortSignal | undefined;

    const resultPromise = runRecoveryIteration({
      queue,
      workerId: "worker-recovery",
      leaseSeconds: 60,
      execute: async (_item, signal) => {
        executionSignal = signal;
        await execution;
      },
      onExhausted: async () => "dead",
    });
    await vi.advanceTimersByTimeAsync(20_000);

    expect(queue.renewals).toEqual([
      { id: claimed.id, token: claimed.leaseToken, seconds: 60 },
    ]);
    expect(executionSignal?.aborted).toBe(false);
    finish();
    await expect(resultPromise).resolves.toEqual({
      status: "executed",
      queueItemId: claimed.id,
    });
  });

  it("aborts without queue mutation when another worker has reclaimed the lease", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-08-17T01:00:00.000Z");
    const claimed = {
      ...QUEUE_ITEM,
      leaseExpiresAt: "2026-08-17T01:01:00.000Z",
    };
    const queue = new ReclaimingQueue(claimed, new QueueLeaseLostError());
    const exhausted: Error[] = [];

    const resultPromise = runRecoveryIteration({
      queue,
      workerId: "worker-recovery",
      leaseSeconds: 60,
      execute: async (_item, signal) =>
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
      onExhausted: async (_item, error) => {
        exhausted.push(error);
        return "dead";
      },
    });
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(resultPromise).resolves.toEqual({
      status: "lease_lost",
      queueItemId: claimed.id,
    });
    expect(exhausted).toEqual([]);
    expect(queue.completed).toEqual([]);
    expect(queue.deadItems).toEqual([]);
  });

  it("aborts a hung renewal before the authoritative lease expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-08-17T01:00:00.000Z");
    const claimed = {
      ...QUEUE_ITEM,
      leaseExpiresAt: "2026-08-17T01:00:30.000Z",
      leaseRemainingMs: 30_000,
    };
    const queue = new ReclaimingQueue(claimed);
    let renewalAborted = false;
    let settleRenewal!: () => void;
    const renewalSettlement = new Promise<void>((resolve) => {
      settleRenewal = resolve;
    });
    queue.renew = async (_id, _token, _seconds, signal) =>
      await new Promise<never>((_resolve, reject) => {
        signal?.addEventListener(
          "abort",
          async () => {
            renewalAborted = true;
            await renewalSettlement;
            reject(signal.reason);
          },
          { once: true },
        );
      });

    const resultPromise = runRecoveryIteration({
      queue,
      workerId: "worker-recovery",
      leaseSeconds: 60,
      execute: async (_item, signal) =>
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
      onExhausted: async () => "dead",
    });
    let iterationSettled = false;
    void resultPromise.finally(() => {
      iterationSettled = true;
    });
    await vi.advanceTimersByTimeAsync(25_000);

    expect(renewalAborted).toBe(true);
    expect(iterationSettled).toBe(false);
    settleRenewal();
    await expect(resultPromise).resolves.toEqual({
      status: "lease_lost",
      queueItemId: claimed.id,
    });
    expect(iterationSettled).toBe(true);
    expect(queue.completed).toEqual([]);
    expect(queue.deadItems).toEqual([]);
  });

  it("returns interrupted without mutating the claim during shutdown", async () => {
    const controller = new AbortController();
    const queue = new ReclaimingQueue();

    const resultPromise = runRecoveryIteration({
      queue,
      workerId: "worker-recovery",
      signal: controller.signal,
      execute: async (_item, signal) =>
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
      onExhausted: async () => "dead",
    });
    controller.abort();

    await expect(resultPromise).resolves.toEqual({
      status: "interrupted",
      queueItemId: QUEUE_ITEM.id,
    });
    expect(queue.deadItems).toEqual([]);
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
