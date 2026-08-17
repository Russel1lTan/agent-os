import {
  SupabaseMemoryRepository,
  SupabaseRunAuditRepository,
  type SqlExecutor,
} from "@agent-os/persistence";
import { type ModelRuntime } from "@agent-os/model-runtime";

import type { ExecuteRunDependencies } from "./execute-run.js";
import { SupabaseExecutionStore } from "./supabase-execution-store.js";
export {
  runRecoveryIteration as runWorkerIteration,
  type WorkerIterationDependencies,
  type WorkerIterationResult,
} from "./recovery.js";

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
