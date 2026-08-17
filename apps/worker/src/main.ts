import {
  SupabaseMemoryRepository,
  SupabaseRunAuditRepository,
  type SqlExecutor,
} from "@agent-os/persistence";
import { type ModelRuntime } from "@agent-os/model-runtime";

import type { ExecuteRunDependencies, ExecuteRunStore } from "./execute-run.js";
export {
  runRecoveryIteration as runWorkerIteration,
  type WorkerIterationDependencies,
  type WorkerIterationResult,
} from "./recovery.js";

export function createProductionExecuteRunDependencies(input: {
  runtime: ModelRuntime;
  store: ExecuteRunStore;
  executor: SqlExecutor;
}): ExecuteRunDependencies {
  return {
    runtime: input.runtime,
    store: input.store,
    memory: new SupabaseMemoryRepository(input.executor),
    audits: new SupabaseRunAuditRepository(input.executor),
  };
}
