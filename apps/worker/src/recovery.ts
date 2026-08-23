import {
  QueueLeaseLostError,
  type QueueItem,
  type QueueRepository,
} from "@agent-os/persistence";
import { RuntimeError } from "@agent-os/model-runtime";

import { describeTerminalError, type TerminalError } from "./redact.js";
import type { ExhaustedDisposition } from "./exhaustion.js";
import { TransientPersistenceError } from "./persistence-error.js";

export type WorkerIterationResult =
  | { status: "idle" }
  | { status: "executed"; queueItemId: string }
  | { status: "rescheduled"; queueItemId: string }
  | { status: "acknowledged"; queueItemId: string }
  | { status: "dead"; queueItemId: string }
  | { status: "lease_lost"; queueItemId: string }
  | { status: "interrupted"; queueItemId: string };

export type SafeWorkerError = Error & TerminalError & { retryable: boolean };

export type WorkerIterationDependencies = {
  queue: QueueRepository;
  workerId: string;
  execute(item: QueueItem, signal: AbortSignal): Promise<void>;
  onExhausted(
    item: QueueItem,
    error: SafeWorkerError,
  ): Promise<ExhaustedDisposition>;
  signal?: AbortSignal;
  now?: () => Date;
  leaseSeconds?: number;
  retryDelayMs?: number;
  maxAttempts?: number;
};

class WorkerInterruptedError extends Error {
  constructor() {
    super("Worker interrupted");
    this.name = "WorkerInterruptedError";
  }
}

export type RecoveryStep = Readonly<{
  id: string;
  dependsOn: readonly string[];
}>;
export type PersistedRecoveryStep = Readonly<{
  id: string;
  status: string;
  output: string | null;
}>;

export type RecoveredExecutionState = Readonly<{
  completedOutputs: Map<string, string>;
  remainingStepIds: readonly string[];
  canRun(stepId: string): boolean;
}>;

function safetyDeadlineMs(remainingMs: number): number {
  if (remainingMs <= 0) return 0;
  const marginMs = Math.max(1, Math.min(5_000, Math.floor(remainingMs / 5)));
  return Math.max(0, remainingMs - marginMs);
}

function retryableWorkerError(error: Error): boolean {
  return (
    (error instanceof RuntimeError && error.retryable) ||
    error instanceof TransientPersistenceError
  );
}

function safeWorkerError(error: Error): SafeWorkerError {
  const terminal = describeTerminalError(error);
  return Object.assign(new Error(terminal.diagnostic), terminal, {
    name: "SafeWorkerError",
    retryable: retryableWorkerError(error),
  });
}

export function recoverExecutionState(
  plan: readonly RecoveryStep[],
  persisted: readonly PersistedRecoveryStep[],
): RecoveredExecutionState {
  const knownStepIds = new Set(plan.map((step) => step.id));
  const completedOutputs = new Map<string, string>();

  for (const step of persisted) {
    if (
      step.status === "completed" &&
      step.output?.trim() &&
      knownStepIds.has(step.id)
    ) {
      completedOutputs.set(step.id, step.output);
    }
  }

  const byId = new Map(plan.map((step) => [step.id, step]));
  return {
    completedOutputs,
    remainingStepIds: plan
      .filter((step) => !completedOutputs.has(step.id))
      .map((step) => step.id),
    canRun(stepId) {
      const step = byId.get(stepId);
      return (
        step !== undefined &&
        step.dependsOn.every((dependency) => completedOutputs.has(dependency))
      );
    },
  };
}

export async function runRecoveryIteration(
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

  if (item === null) return { status: "idle" };

  const executionController = new AbortController();
  const renewalController = new AbortController();
  let renewalTimer: ReturnType<typeof setTimeout> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let renewalTask: Promise<void> | undefined;
  let stopped = false;
  let stopExecution!: (error: Error) => void;
  const stoppedExecution = new Promise<never>((_resolve, reject) => {
    stopExecution = reject;
  });

  const clearLeaseTimers = () => {
    if (renewalTimer !== undefined) clearTimeout(renewalTimer);
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
  };

  const abortExecution = (error: Error) => {
    if (stopped) return;
    stopped = true;
    clearLeaseTimers();
    renewalController.abort(error);
    executionController.abort(error);
    stopExecution(error);
  };

  const scheduleDeadline = (remainingMs: number) => {
    if (stopped) return;
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    deadlineTimer = setTimeout(
      () => abortExecution(new QueueLeaseLostError()),
      safetyDeadlineMs(remainingMs),
    );
  };

  const scheduleRenewal = () => {
    if (stopped) return;
    const cadenceMs = Math.max(1, Math.floor((leaseSeconds * 1_000) / 3));
    renewalTimer = setTimeout(() => {
      if (stopped) return;
      renewalTask = (async () => {
        try {
          const renewed = await queue.renew(
            item.id,
            item.leaseToken,
            leaseSeconds,
            renewalController.signal,
          );
          if (stopped) return;
          scheduleDeadline(renewed.remainingMs);
          scheduleRenewal();
        } catch {
          abortExecution(new QueueLeaseLostError());
        }
      })();
    }, cadenceMs);
  };

  const stopLeaseMaintenance = async () => {
    stopped = true;
    clearLeaseTimers();
    if (!renewalController.signal.aborted) renewalController.abort();
    await renewalTask;
  };

  const onInterrupted = () => abortExecution(new WorkerInterruptedError());
  if (dependencies.signal?.aborted) {
    onInterrupted();
  } else {
    dependencies.signal?.addEventListener("abort", onInterrupted, {
      once: true,
    });
  }
  if (!stopped) {
    scheduleDeadline(item.leaseRemainingMs);
    scheduleRenewal();
  }

  try {
    const execution = Promise.resolve().then(() =>
      execute(item, executionController.signal),
    );
    await Promise.race([execution, stoppedExecution]);
    await stopLeaseMaintenance();
    return { status: "executed", queueItemId: item.id };
  } catch (caught) {
    await stopLeaseMaintenance();
    if (caught instanceof WorkerInterruptedError) {
      return { status: "interrupted", queueItemId: item.id };
    }
    if (caught instanceof QueueLeaseLostError) {
      return { status: "lease_lost", queueItemId: item.id };
    }

    const error = caught instanceof Error ? caught : new Error(String(caught));
    if (retryableWorkerError(error) && item.attemptCount < maxAttempts) {
      await queue.reschedule(
        item.id,
        item.leaseToken,
        new Date(now().getTime() + retryDelayMs).toISOString(),
      );
      return { status: "rescheduled", queueItemId: item.id };
    }

    const disposition = await onExhausted(item, safeWorkerError(error));
    if (disposition === "handled") {
      return { status: "acknowledged", queueItemId: item.id };
    }
    await queue.dead(item.id, item.leaseToken);
    return { status: "dead", queueItemId: item.id };
  } finally {
    dependencies.signal?.removeEventListener("abort", onInterrupted);
  }
}
