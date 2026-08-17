import type { RunSnapshot, RunState } from "@agent-os/domain";

import type { PersistedRun, RunRepository } from "../ports.js";
import type { SqlExecutor } from "./sql-executor.js";

type RunRow = {
  id: string;
  owner_id: string;
  task_id: string;
  status: RunState["status"];
  version: number;
  config_snapshot: RunSnapshot;
  input_token_budget: number;
  memory_budget_percent: number;
};

function mapRun(row: RunRow): PersistedRun {
  return {
    id: row.id,
    ownerId: row.owner_id,
    taskId: row.task_id,
    state: {
      status: row.status,
      version: row.version,
    },
    configSnapshot: row.config_snapshot,
    inputTokenBudget: row.input_token_budget,
    memoryBudgetPercent: row.memory_budget_percent,
  };
}

export class SupabaseRunRepository implements RunRepository {
  constructor(private readonly executor: SqlExecutor) {}

  async findById(runId: string): Promise<PersistedRun | null> {
    const rows = await this.executor.query<RunRow>(
      `select id, owner_id, task_id, status, version, config_snapshot,
              input_token_budget, memory_budget_percent
       from public.runs
       where id = $1`,
      [runId],
    );
    const row = rows[0];
    return row === undefined ? null : mapRun(row);
  }
}
