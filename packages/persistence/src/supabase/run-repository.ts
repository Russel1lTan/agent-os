import type { RunSnapshot, RunState } from "@agent-os/domain";

import type {
  NewRunEvent,
  PersistedRun,
  RunRepository,
} from "../ports.js";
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

type DatabaseError = Error & { code?: string };

export class RunVersionConflictError extends Error {
  constructor(options?: ErrorOptions) {
    super("Run version mismatch", options);
    this.name = "RunVersionConflictError";
  }
}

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

function translateVersionError(error: unknown): never {
  const databaseError = error as DatabaseError;
  if (
    databaseError instanceof Error
    && databaseError.code === "40001"
    && databaseError.message.includes("run version mismatch")
  ) {
    throw new RunVersionConflictError({ cause: databaseError });
  }
  throw error;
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

  async transition(
    runId: string,
    expectedVersion: number,
    nextStatus: RunState["status"],
    event: NewRunEvent,
  ): Promise<PersistedRun> {
    try {
      const rows = await this.executor.query<RunRow>(
        "select * from private.transition_run($1, $2, $3, $4::jsonb)",
        [
          runId,
          expectedVersion,
          nextStatus,
          {
            type: event.eventType,
            ...event.payload,
            stepId: event.stepId,
          },
        ],
      );
      const row = rows[0];
      if (row === undefined) {
        throw new Error(`Transition for run ${runId} returned no row`);
      }
      return mapRun(row);
    } catch (error) {
      translateVersionError(error);
    }
  }

  async appendEvent(event: NewRunEvent): Promise<void> {
    await this.executor.query(
      `insert into public.run_events (
         owner_id, run_id, step_id, event_type, payload
       ) values ($1, $2, $3, $4, $5::jsonb)`,
      [
        event.ownerId,
        event.runId,
        event.stepId,
        event.eventType,
        event.payload,
      ],
    );
  }
}
