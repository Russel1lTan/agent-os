import { hostname } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import {
  createOpenAIRuntime,
  type ModelRuntime,
} from "@agent-os/model-runtime";
import {
  SupabaseMemoryRepository,
  SupabaseQueueRepository,
  SupabaseRunAuditRepository,
  createPostgresExecutor,
  type ExecutionFence,
  type QueueItem,
  type SqlExecutor,
} from "@agent-os/persistence";

import {
  executeClaimedRun,
  type ExecuteRunDependencies,
  type ExecuteRunStore,
} from "./execute-run.js";
import {
  runRecoveryIteration,
  type SafeWorkerError,
  type WorkerIterationDependencies,
  type WorkerIterationResult,
} from "./recovery.js";
import { describeTerminalError } from "./redact.js";
import { SupabaseExecutionStore } from "./supabase-execution-store.js";

export {
  runRecoveryIteration as runWorkerIteration,
  type WorkerIterationDependencies,
  type WorkerIterationResult,
} from "./recovery.js";

class WorkerCredentials {
  readonly #databaseUrl: string;
  readonly #openAIApiKey: string;

  constructor(databaseUrl: string, openAIApiKey: string) {
    this.#databaseUrl = databaseUrl;
    this.#openAIApiKey = openAIApiKey;
  }

  databaseUrl(): string {
    return this.#databaseUrl;
  }

  openAIApiKey(): string {
    return this.#openAIApiKey;
  }
}

export type WorkerConfiguration = Readonly<{
  workerId: string;
  maxConnections: number;
  leaseSeconds: number;
  pollMinMs: number;
  pollMaxMs: number;
  retryDelayMs: number;
  maxAttempts: number;
  credentials: WorkerCredentials;
}>;

function boundedInteger(
  defaultValue: number,
  minimum: number,
  maximum: number,
) {
  return z.coerce
    .number()
    .int()
    .min(minimum)
    .max(maximum)
    .default(defaultValue);
}

const WorkerEnvironmentSchema = z
  .object({
    AGENT_OS_DATABASE_URL: z
      .string()
      .regex(/^postgres(?:ql)?:\/\//u, "must be a PostgreSQL URL"),
    OPENAI_API_KEY: z.string().min(1),
    AGENT_OS_WORKER_ID: z.string().trim().min(1).max(128),
    AGENT_OS_WORKER_MAX_CONNECTIONS: boundedInteger(5, 1, 10),
    AGENT_OS_WORKER_LEASE_SECONDS: boundedInteger(60, 15, 3_600),
    AGENT_OS_WORKER_POLL_MIN_MS: boundedInteger(250, 25, 60_000),
    AGENT_OS_WORKER_POLL_MAX_MS: boundedInteger(5_000, 25, 60_000),
    AGENT_OS_WORKER_RETRY_DELAY_MS: boundedInteger(30_000, 1_000, 3_600_000),
    AGENT_OS_WORKER_MAX_ATTEMPTS: boundedInteger(3, 1, 20),
  })
  .superRefine((value, context) => {
    if (value.AGENT_OS_WORKER_POLL_MAX_MS < value.AGENT_OS_WORKER_POLL_MIN_MS) {
      context.addIssue({
        code: "custom",
        path: ["AGENT_OS_WORKER_POLL_MAX_MS"],
        message: "poll maximum must be greater than or equal to poll minimum",
      });
    }
  });

export function parseWorkerEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): WorkerConfiguration {
  const result = WorkerEnvironmentSchema.safeParse({
    ...environment,
    AGENT_OS_WORKER_ID:
      environment.AGENT_OS_WORKER_ID ?? `worker-${hostname()}-${process.pid}`,
  });
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid worker environment: ${details}`);
  }
  const value = result.data;
  return {
    workerId: value.AGENT_OS_WORKER_ID,
    maxConnections: value.AGENT_OS_WORKER_MAX_CONNECTIONS,
    leaseSeconds: value.AGENT_OS_WORKER_LEASE_SECONDS,
    pollMinMs: value.AGENT_OS_WORKER_POLL_MIN_MS,
    pollMaxMs: value.AGENT_OS_WORKER_POLL_MAX_MS,
    retryDelayMs: value.AGENT_OS_WORKER_RETRY_DELAY_MS,
    maxAttempts: value.AGENT_OS_WORKER_MAX_ATTEMPTS,
    credentials: new WorkerCredentials(
      value.AGENT_OS_DATABASE_URL,
      value.OPENAI_API_KEY,
    ),
  };
}

export function createProductionExecuteRunDependencies(input: {
  runtime: ModelRuntime;
  executor: SqlExecutor;
}): ExecuteRunDependencies {
  return {
    runtime: input.runtime,
    store: new SupabaseExecutionStore(input.executor),
    memory: new SupabaseMemoryRepository(input.executor),
    audits: new SupabaseRunAuditRepository(input.executor),
  };
}

async function waitForDelay(
  delayMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolveWait) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolveWait();
    };
    const onAbort = () => finish();
    timer = setTimeout(finish, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export type WorkerLoopDependencies = {
  signal: AbortSignal;
  pollMinMs: number;
  pollMaxMs: number;
  iteration(): Promise<WorkerIterationResult>;
  wait?(delayMs: number, signal: AbortSignal): Promise<void>;
  onError?(error: unknown): void;
};

export async function runWorkerLoop(
  dependencies: WorkerLoopDependencies,
): Promise<void> {
  const wait = dependencies.wait ?? waitForDelay;
  let idleDelayMs = dependencies.pollMinMs;

  while (!dependencies.signal.aborted) {
    let result: WorkerIterationResult;
    try {
      result = await dependencies.iteration();
    } catch (error) {
      dependencies.onError?.(error);
      await wait(idleDelayMs, dependencies.signal);
      idleDelayMs = Math.min(dependencies.pollMaxMs, idleDelayMs * 2);
      continue;
    }

    if (result.status === "idle") {
      await wait(idleDelayMs, dependencies.signal);
      idleDelayMs = Math.min(dependencies.pollMaxMs, idleDelayMs * 2);
    } else {
      idleDelayMs = dependencies.pollMinMs;
    }
  }
}

function safeLog(event: string, error: unknown): void {
  const terminal = describeTerminalError(error);
  console.error(
    JSON.stringify({
      level: "error",
      event,
      code: terminal.code,
      diagnostic: terminal.diagnostic,
    }),
  );
}

async function markExhaustedRunFailed(
  store: ExecuteRunStore,
  item: QueueItem,
  error: SafeWorkerError,
): Promise<void> {
  const run = await store.findRun(item.runId);
  if (run === null) {
    throw new Error(`Exhausted run ${item.runId} was not found`);
  }
  if (["completed", "failed", "cancelled"].includes(run.state.status)) {
    return;
  }
  if (
    ![
      "planning",
      "ready",
      "running",
      "synthesizing",
      "waiting_for_approval",
    ].includes(run.state.status)
  ) {
    throw new Error(`Cannot fail exhausted run from ${run.state.status}`);
  }
  const fence: ExecutionFence = {
    queueItemId: item.id,
    leaseToken: item.leaseToken,
  };
  await store.transition(
    fence,
    item.runId,
    run.state,
    { type: "FAIL" },
    "run_failed",
  );
  safeLog(`run_exhausted:${error.code}`, error);
}

export async function runProductionWorker(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<void> {
  const config = parseWorkerEnvironment(environment);
  const executor = createPostgresExecutor(
    config.credentials.databaseUrl(),
    config.maxConnections,
  );
  const runtime = createOpenAIRuntime(config.credentials.openAIApiKey());
  const queue = new SupabaseQueueRepository(executor);
  const execution = createProductionExecuteRunDependencies({
    runtime,
    executor,
  });
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  try {
    await runWorkerLoop({
      signal: controller.signal,
      pollMinMs: config.pollMinMs,
      pollMaxMs: config.pollMaxMs,
      iteration: () =>
        runRecoveryIteration({
          queue,
          workerId: config.workerId,
          leaseSeconds: config.leaseSeconds,
          retryDelayMs: config.retryDelayMs,
          maxAttempts: config.maxAttempts,
          signal: controller.signal,
          execute: (item, signal) => executeClaimedRun(execution, item, signal),
          onExhausted: (item, error) =>
            markExhaustedRunFailed(execution.store, item, error),
        }),
      onError: (error) => safeLog("worker_iteration_failed", error),
    });
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await executor.close();
  }
}

export function workerSmokeCheck() {
  return {
    status: "ok" as const,
    runtime: "openai-responses" as const,
    queue: "supabase-postgres" as const,
    liveModelCall: false,
  };
}

export async function runWorkerCli(
  arguments_: readonly string[],
): Promise<void> {
  if (arguments_.includes("--smoke")) {
    console.log(JSON.stringify(workerSmokeCheck()));
    return;
  }
  await runProductionWorker();
}

const entryPath = process.argv[1];
if (
  entryPath !== undefined &&
  import.meta.url === pathToFileURL(resolve(entryPath)).href
) {
  void runWorkerCli(process.argv.slice(2)).catch((error: unknown) => {
    safeLog("worker_start_failed", error);
    process.exitCode = 1;
  });
}
