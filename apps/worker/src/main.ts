import {
  QueueLeaseLostError,
  SupabaseMemoryRepository,
  SupabaseRunAuditRepository,
  type QueueItem,
  type QueueRepository,
  type SqlExecutor,
} from "@agent-os/persistence";
import { RuntimeError, type ModelRuntime } from "@agent-os/model-runtime";

import type { ExecuteRunDependencies, ExecuteRunStore } from "./execute-run.js";

export function createProductionExecuteRunDependencies(input: { runtime: ModelRuntime; store: ExecuteRunStore; executor: SqlExecutor }): ExecuteRunDependencies {
  return { runtime: input.runtime, store: input.store, memory: new SupabaseMemoryRepository(input.executor), audits: new SupabaseRunAuditRepository(input.executor) };
}

export type WorkerIterationResult =
  | { status: "idle" }
  | { status: "executed"; queueItemId: string }
  | { status: "rescheduled"; queueItemId: string }
  | { status: "dead"; queueItemId: string }
  | { status: "lease_lost"; queueItemId: string };

export type WorkerIterationDependencies = {
  queue: QueueRepository;
  workerId: string;
  execute(item: QueueItem): Promise<void>;
  onExhausted(item: QueueItem, error: Error): Promise<void>;
  now?: () => Date;
  leaseSeconds?: number;
  retryDelayMs?: number;
  maxAttempts?: number;
};

export async function runWorkerIteration(
  dependencies: WorkerIterationDependencies,
): Promise<WorkerIterationResult> {
  const {
    queue,
    workerId,
    execute,
    onExhausted,
    now = () => new Date(),
    leaseSeconds = 60,
    retryDelayMs = 30_000,
    maxAttempts = 3,
  } = dependencies;
  const item = await queue.claim(workerId, leaseSeconds);

  if (item === null) {
    return { status: "idle" };
  }

  try {
    await execute(item);
    return { status: "executed", queueItemId: item.id };
  } catch (caught) {
    if (caught instanceof QueueLeaseLostError) {
      return { status: "lease_lost", queueItemId: item.id };
    }

    const error = caught instanceof Error
      ? caught
      : new Error(String(caught));

    if (
      error instanceof RuntimeError
      && error.retryable
      && item.attemptCount < maxAttempts
    ) {
      const availableAt = new Date(now().getTime() + retryDelayMs).toISOString();
      await queue.reschedule(item.id, workerId, availableAt);
      return { status: "rescheduled", queueItemId: item.id };
    }

    await onExhausted(item, error);
    await queue.dead(item.id, workerId);
    return { status: "dead", queueItemId: item.id };
  }
}
