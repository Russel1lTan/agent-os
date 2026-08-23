import {
  transitionRun,
  type RunAction,
  type RunSnapshot,
  type RunState,
} from "@agent-os/domain";
import {
  translateRunVersionError,
  translateQueueLeaseError,
  type ExecutionFence,
  type SqlExecutor,
} from "@agent-os/persistence";

import type {
  ExecuteRunStore,
  ExecutionMessage,
  RunExecutionRecord,
  RunFailureDetails,
} from "./execute-run.js";
import { translateTransientPersistenceError } from "./persistence-error.js";

type ExecutionRunRow = {
  id: string;
  owner_id: string;
  goal: string;
  status: RunState["status"];
  version: number;
  plan: unknown | null;
  config_snapshot: RunSnapshot;
  input_token_budget: number;
  memory_budget_percent: number;
};

type TransitionRow = {
  id: string;
  status: RunState["status"];
  version: number;
};

type ControlSettlementRow = {
  run_status: RunState["status"];
  run_version: number;
  control_action: "pause" | "cancel";
};

type RecoveryRow = {
  recovery: {
    plan: unknown;
    steps: Array<{
      id: string;
      durableId: string;
      status: string;
      output: string | null;
      summary: string | null;
    }>;
    messages: ExecutionMessage[];
  } | null;
};

function fenceParameters(fence: ExecutionFence): readonly [string, string] {
  return [fence.queueItemId, fence.leaseToken];
}

export class SupabaseExecutionStore implements ExecuteRunStore {
  constructor(private readonly executor: SqlExecutor) {}

  private async fencedQuery<T extends Record<string, unknown>>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<readonly T[]> {
    try {
      return await this.executor.query<T>(text, parameters);
    } catch (error) {
      try {
        translateQueueLeaseError(error);
      } catch (leaseError) {
        try {
          translateRunVersionError(leaseError);
        } catch (versionError) {
          translateTransientPersistenceError(versionError);
        }
      }
    }
  }

  async findRun(runId: string): Promise<RunExecutionRecord | null> {
    const rows = await this.executor.query<ExecutionRunRow>(
      `select
         run.id,
         run.owner_id,
         task.goal,
         run.status,
         run.version,
         run.plan,
         run.config_snapshot,
         run.input_token_budget,
         run.memory_budget_percent
       from public.runs run
       join public.tasks task
         on task.id = run.task_id and task.owner_id = run.owner_id
       where run.id = $1`,
      [runId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    return {
      id: row.id,
      ownerId: row.owner_id,
      goal: row.goal,
      state: { status: row.status, version: row.version },
      durablePlan: row.plan,
      inputTokenBudget: row.input_token_budget,
      memoryBudgetPercent: row.memory_budget_percent,
      snapshot: row.config_snapshot,
    };
  }

  async isIdempotencyComplete(key: string): Promise<boolean> {
    const rows = await this.executor.query<{ complete: boolean }>(
      `select exists (
         select 1 from public.queue_items
         where idempotency_key = $1 and status = 'completed'
       ) as complete`,
      [key],
    );
    return rows[0]?.complete ?? false;
  }

  async loadRecoveryState(fence: ExecutionFence) {
    const rows = await this.fencedQuery<RecoveryRow>(
      "select private.load_execution_recovery($1, $2) as recovery",
      fenceParameters(fence),
    );
    const recovery = rows[0]?.recovery;
    if (recovery === null || recovery === undefined) {
      throw new Error("Durable recovery state returned no row");
    }
    return recovery;
  }

  async transition(
    fence: ExecutionFence,
    runId: string,
    state: RunState,
    action: RunAction,
    eventType: string,
    failure?: RunFailureDetails,
  ): Promise<RunState> {
    const next = transitionRun(state, action);
    let rows: readonly TransitionRow[];
    try {
      rows = await this.fencedQuery<TransitionRow>(
        "select * from private.transition_execution_run($1, $2, $3, $4, $5::jsonb)",
        [
          ...fenceParameters(fence),
          state.version,
          next.status,
          {
            type: eventType,
            action: action.type,
            ...(failure === undefined ? {} : { error: failure }),
          },
        ],
      );
    } catch (error) {
      translateRunVersionError(error);
    }
    const row = rows[0];
    if (row === undefined || row.id !== runId) {
      throw new Error(`Transition for run ${runId} returned no matching row`);
    }
    return { status: row.status, version: row.version };
  }

  async savePlan(
    fence: ExecutionFence,
    _runId: string,
    plan: unknown,
  ): Promise<void> {
    await this.fencedQuery(
      "select private.save_execution_plan($1, $2, $3::jsonb)",
      [...fenceParameters(fence), plan],
    );
  }

  async appendMessage(
    fence: ExecutionFence,
    runId: string,
    message: ExecutionMessage,
  ): Promise<void> {
    await this.fencedQuery(
      "select private.append_execution_message($1, $2, $3, $4::text::jsonb)",
      [...fenceParameters(fence), runId, JSON.stringify(message)],
    );
  }

  async completeStepWithMessage(
    fence: ExecutionFence,
    runId: string,
    stepId: string,
    output: string,
    message: ExecutionMessage,
  ): Promise<void> {
    await this.fencedQuery(
      "select private.complete_execution_step_with_message($1, $2, $3, $4, $5, $6::text::jsonb)",
      [
        ...fenceParameters(fence),
        runId,
        stepId,
        output,
        JSON.stringify(message),
      ],
    );
  }

  async completeRunWithMessage(
    fence: ExecutionFence,
    runId: string,
    output: string,
    message: ExecutionMessage,
  ): Promise<void> {
    try {
      await this.fencedQuery(
        "select private.complete_execution_run_with_message($1, $2, $3, $4, $5::text::jsonb)",
        [...fenceParameters(fence), runId, output, JSON.stringify(message)],
      );
    } catch (error) {
      translateRunVersionError(error);
    }
  }

  async startStep(
    fence: ExecutionFence,
    _runId: string,
    stepId: string,
    _agentId: string,
  ): Promise<void> {
    await this.fencedQuery("select private.start_execution_step($1, $2, $3)", [
      ...fenceParameters(fence),
      stepId,
    ]);
  }

  async completeStep(
    fence: ExecutionFence,
    _runId: string,
    stepId: string,
    output: string,
  ): Promise<void> {
    await this.fencedQuery(
      "select private.complete_execution_step($1, $2, $3, $4)",
      [...fenceParameters(fence), stepId, output],
    );
  }

  async saveFinalOutput(
    fence: ExecutionFence,
    _runId: string,
    output: string,
  ): Promise<void> {
    await this.fencedQuery(
      "select private.save_execution_final_output($1, $2, $3)",
      [...fenceParameters(fence), output],
    );
  }

  async settleRequestedControl(fence: ExecutionFence) {
    const rows = await this.fencedQuery<ControlSettlementRow>(
      "select * from private.settle_execution_control($1, $2)",
      fenceParameters(fence),
    );
    const row = rows[0];
    if (row === undefined) return null;
    return {
      action: row.control_action,
      state: { status: row.run_status, version: row.run_version },
    };
  }

  async completeQueueItem(
    fence: ExecutionFence,
    _idempotencyKey: string,
  ): Promise<void> {
    await this.fencedQuery(
      "select private.complete_queue_item($1, $2)",
      fenceParameters(fence),
    );
  }

  async acknowledgeTerminalQueueItem(
    fence: ExecutionFence,
    _status: "completed" | "failed" | "cancelled",
  ): Promise<void> {
    await this.fencedQuery(
      "select private.acknowledge_terminal_queue_item($1, $2)",
      fenceParameters(fence),
    );
  }
}
