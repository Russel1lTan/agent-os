import { describe, expect, it } from "vitest";

import {
  QueueLeaseLostError,
  SupabaseMemoryRepository,
  SupabaseRunAuditRepository,
  type QueueItem,
  type QueueRepository,
  type SqlExecutor,
} from "@agent-os/persistence";
import { FakeRuntime, RuntimeError } from "@agent-os/model-runtime";

import { createProductionExecuteRunDependencies, runWorkerIteration } from "./main.js";
import { SupabaseExecutionStore } from "./supabase-execution-store.js";

const QUEUE_ITEM: QueueItem = {
  id: "70000000-0000-4000-8000-000000000001",
  ownerId: "10000000-0000-4000-8000-000000000001",
  runId: "60000000-0000-4000-8000-000000000001",
  stepId: null,
  idempotencyKey: "run:60000000-0000-4000-8000-000000000001:execute",
  attemptCount: 1,
  leaseOwner: "worker-a",
  leaseToken: "90000000-0000-4000-8000-000000000001",
  executionId: "a0000000-0000-4000-8000-000000000001",
  leaseExpiresAt: "2026-08-17T01:01:00.000Z",
  payload: {},
};

class InMemoryQueue implements QueueRepository {
  readonly completed: string[] = [];
  readonly deadItems: string[] = [];
  readonly rescheduled = new Map<string, string>();

  constructor(private readonly item: QueueItem | null) {}

  async claim(): Promise<QueueItem | null> {
    return this.item;
  }

  async complete(queueItemId: string): Promise<void> {
    this.completed.push(queueItemId);
  }

  async reschedule(
    queueItemId: string,
    _workerId: string,
    availableAt: string,
  ): Promise<void> {
    this.rescheduled.set(queueItemId, availableAt);
  }

  async dead(queueItemId: string): Promise<void> {
    this.deadItems.push(queueItemId);
  }
}

describe("runWorkerIteration", () => {
  it("composes the fenced production store, memory, and atomic audit repositories", () => {
    const executor: SqlExecutor = { async query() { return []; } };
    const dependencies = createProductionExecuteRunDependencies({
      runtime: new FakeRuntime([]),
      executor,
    });

    expect(dependencies.store).toBeInstanceOf(SupabaseExecutionStore);
    expect(dependencies.memory).toBeInstanceOf(SupabaseMemoryRepository);
    expect(dependencies.audits).toBeInstanceOf(SupabaseRunAuditRepository);
  });

  it("stops without mutating the queue when execution has lost its lease", async () => {
    const queue = new InMemoryQueue(QUEUE_ITEM);

    const result = await runWorkerIteration({
      queue,
      workerId: "worker-a",
      execute: async () => {
        throw new QueueLeaseLostError();
      },
      onExhausted: async () => undefined,
      now: () => new Date("2026-08-17T01:00:00.000Z"),
    });

    expect(result).toEqual({ status: "lease_lost", queueItemId: QUEUE_ITEM.id });
    expect(queue.rescheduled.size).toBe(0);
    expect(queue.deadItems).toEqual([]);
  });

  it("reschedules a retryable failure without sleeping in the worker", async () => {
    const queue = new InMemoryQueue(QUEUE_ITEM);

    const result = await runWorkerIteration({
      queue,
      workerId: "worker-a",
      execute: async () => {
        throw new RuntimeError("rate_limited");
      },
      onExhausted: async () => undefined,
      now: () => new Date("2026-08-17T01:00:00.000Z"),
      retryDelayMs: 30_000,
    });

    expect(result).toEqual({ status: "rescheduled", queueItemId: QUEUE_ITEM.id });
    expect(queue.rescheduled.get(QUEUE_ITEM.id)).toBe(
      "2026-08-17T01:00:30.000Z",
    );
  });

  it("marks the run failed and dead-letters an exhausted retry", async () => {
    const exhaustedItem = { ...QUEUE_ITEM, attemptCount: 3 };
    const queue = new InMemoryQueue(exhaustedItem);
    const exhausted: Array<{ item: QueueItem; error: Error }> = [];

    const result = await runWorkerIteration({
      queue,
      workerId: "worker-a",
      execute: async () => {
        throw new RuntimeError("transient_network");
      },
      onExhausted: async (item, error) => {
        exhausted.push({ item, error });
      },
      now: () => new Date("2026-08-17T01:00:00.000Z"),
      maxAttempts: 3,
    });

    expect(result).toEqual({ status: "dead", queueItemId: QUEUE_ITEM.id });
    expect(exhausted[0]?.item).toEqual(exhaustedItem);
    expect(exhausted[0]?.error).toMatchObject({
      code: "transient_network",
      retryable: true,
    });
    expect(queue.deadItems).toEqual([QUEUE_ITEM.id]);
    expect(queue.rescheduled.size).toBe(0);
  });

  it.each(["authentication", "policy", "invalid_request"] as const)(
    "dead-letters terminal runtime error %s without rescheduling",
    async (code) => {
      const queue = new InMemoryQueue(QUEUE_ITEM);

      const result = await runWorkerIteration({
        queue,
        workerId: "worker-a",
        execute: async () => {
          throw new RuntimeError(code);
        },
        onExhausted: async () => undefined,
        now: () => new Date("2026-08-17T01:00:00.000Z"),
      });

      expect(result.status).toBe("dead");
      expect(queue.deadItems).toEqual([QUEUE_ITEM.id]);
      expect(queue.rescheduled.size).toBe(0);
    },
  );
});
