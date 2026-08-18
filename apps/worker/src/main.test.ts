import { getEventListeners } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  QueueLeaseLostError,
  SupabaseMemoryRepository,
  SupabaseRunAuditRepository,
  type QueueItem,
  type QueueRepository,
  type SqlExecutor,
} from "@agent-os/persistence";
import { FakeRuntime, RuntimeError } from "@agent-os/model-runtime";

import {
  createProductionExecuteRunDependencies,
  parseWorkerEnvironment,
  runWorkerIteration,
  runWorkerLoop,
  workerSmokeCheck,
} from "./main.js";
import { SupabaseExecutionStore } from "./supabase-execution-store.js";

afterEach(() => {
  vi.useRealTimers();
});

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
  leaseRemainingMs: 60_000,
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

  async renew() {
    return {
      expiresAt: "2099-01-01T00:01:00.000Z",
      remainingMs: 60_000,
    };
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
    const executor: SqlExecutor = {
      async query() {
        return [];
      },
    };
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
      onExhausted: async () => "dead",
      now: () => new Date("2026-08-17T01:00:00.000Z"),
    });

    expect(result).toEqual({
      status: "lease_lost",
      queueItemId: QUEUE_ITEM.id,
    });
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
      onExhausted: async () => "dead",
      now: () => new Date("2026-08-17T01:00:00.000Z"),
      retryDelayMs: 30_000,
    });

    expect(result).toEqual({
      status: "rescheduled",
      queueItemId: QUEUE_ITEM.id,
    });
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
        return "dead";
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
        onExhausted: async () => "dead",
        now: () => new Date("2026-08-17T01:00:00.000Z"),
      });

      expect(result.status).toBe("dead");
      expect(queue.deadItems).toEqual([QUEUE_ITEM.id]);
      expect(queue.rescheduled.size).toBe(0);
    },
  );
});

describe("production worker lifecycle", () => {
  it("removes each completed poll-delay abort listener", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const iteration = vi.fn(async () => ({ status: "idle" as const }));
    const loop = runWorkerLoop({
      signal: controller.signal,
      pollMinMs: 100,
      pollMaxMs: 100,
      iteration,
    });

    await vi.advanceTimersByTimeAsync(350);
    expect(iteration.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(1);

    controller.abort();
    await loop;
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("parses bounded server-only settings without exposing credential values", () => {
    const config = parseWorkerEnvironment({
      AGENT_OS_DATABASE_URL:
        "postgresql://worker:secret@db.example.com/agent_os",
      OPENAI_API_KEY: "sk-private-worker-key",
      AGENT_OS_WORKER_ID: "worker-primary",
      AGENT_OS_WORKER_MAX_CONNECTIONS: "3",
      AGENT_OS_WORKER_LEASE_SECONDS: "90",
      AGENT_OS_WORKER_POLL_MIN_MS: "125",
      AGENT_OS_WORKER_POLL_MAX_MS: "1000",
      AGENT_OS_WORKER_MAX_ATTEMPTS: "4",
      AGENT_OS_WORKER_RETRY_DELAY_MS: "45000",
    });

    expect(config).toMatchObject({
      workerId: "worker-primary",
      maxConnections: 3,
      leaseSeconds: 90,
      pollMinMs: 125,
      pollMaxMs: 1_000,
      maxAttempts: 4,
      retryDelayMs: 45_000,
    });
    expect(JSON.stringify(config)).not.toContain("sk-private-worker-key");
    expect(JSON.stringify(config)).not.toContain("worker:secret");
  });

  it("rejects missing credentials and inverted polling bounds", () => {
    expect(() => parseWorkerEnvironment({})).toThrow();
    expect(() =>
      parseWorkerEnvironment({
        AGENT_OS_DATABASE_URL:
          "postgresql://worker:secret@db.example.com/agent_os",
        OPENAI_API_KEY: "sk-private-worker-key",
        AGENT_OS_WORKER_POLL_MIN_MS: "1000",
        AGENT_OS_WORKER_POLL_MAX_MS: "100",
      }),
    ).toThrow(/poll/i);
  });

  it("uses bounded exponential idle backoff and resets it after work", async () => {
    const controller = new AbortController();
    const waits: number[] = [];
    const results = [
      { status: "idle" as const },
      { status: "idle" as const },
      { status: "idle" as const },
      { status: "executed" as const, queueItemId: "queue-1" },
      { status: "idle" as const },
    ];
    const iteration = vi.fn(
      async () => results.shift() ?? { status: "idle" as const },
    );

    await runWorkerLoop({
      signal: controller.signal,
      pollMinMs: 100,
      pollMaxMs: 400,
      iteration,
      wait: async (delayMs) => {
        waits.push(delayMs);
        if (waits.length === 4) controller.abort();
      },
    });

    expect(waits).toEqual([100, 200, 400, 100]);
    expect(iteration).toHaveBeenCalledTimes(5);
  });

  it("provides a no-network executable smoke contract", () => {
    expect(workerSmokeCheck()).toEqual({
      status: "ok",
      runtime: "openai-responses",
      queue: "supabase-postgres",
      liveModelCall: false,
    });
  });
});
