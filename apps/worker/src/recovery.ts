import {
  QueueLeaseLostError,
  type QueueItem,
  type QueueRepository,
} from "@agent-os/persistence";
import { RuntimeError } from "@agent-os/model-runtime";

import { describeTerminalError, type TerminalError } from "./redact.js";

export type WorkerIterationResult =
  | { status: "idle" }
  | { status: "executed"; queueItemId: string }
  | { status: "rescheduled"; queueItemId: string }
  | { status: "dead"; queueItemId: string }
  | { status: "lease_lost"; queueItemId: string };

export type SafeWorkerError = Error & TerminalError & { retryable: boolean };

export type WorkerIterationDependencies = {
  queue: QueueRepository;
  workerId: string;
  execute(item: QueueItem): Promise<void>;
  onExhausted(item: QueueItem, error: SafeWorkerError): Promise<void>;
  now?: () => Date;
  leaseSeconds?: number;
  retryDelayMs?: number;
  maxAttempts?: number;
};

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

function safeWorkerError(error: Error): SafeWorkerError {
  const terminal = describeTerminalError(error);
  return Object.assign(new Error(terminal.diagnostic), terminal, {
    name: "SafeWorkerError",
    retryable: error instanceof RuntimeError && error.retryable,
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

  try {
    await execute(item);
    return { status: "executed", queueItemId: item.id };
  } catch (caught) {
    if (caught instanceof QueueLeaseLostError) {
      return { status: "lease_lost", queueItemId: item.id };
    }

    const error = caught instanceof Error ? caught : new Error(String(caught));
    if (
      error instanceof RuntimeError &&
      error.retryable &&
      item.attemptCount < maxAttempts
    ) {
      await queue.reschedule(
        item.id,
        item.leaseToken,
        new Date(now().getTime() + retryDelayMs).toISOString(),
      );
      return { status: "rescheduled", queueItemId: item.id };
    }

    await onExhausted(item, safeWorkerError(error));
    await queue.dead(item.id, item.leaseToken);
    return { status: "dead", queueItemId: item.id };
  }
}
