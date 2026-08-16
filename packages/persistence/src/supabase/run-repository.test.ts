import { describe, expect, it } from "vitest";

import type { NewRunEvent } from "../ports.js";
import {
  RunVersionConflictError,
  SupabaseRunRepository,
} from "./run-repository.js";
import type { SqlExecutor } from "./sql-executor.js";

const SNAPSHOT = {
  schemaVersion: 1 as const,
  team: {
    id: "30000000-0000-4000-8000-000000000001",
    ownerId: "10000000-0000-4000-8000-000000000001",
    name: "Team",
    description: "Team description",
    instructions: "Work sequentially.",
    coordinatorAgentId: "20000000-0000-4000-8000-000000000001",
    memoryBudgetPercent: 15,
    members: [],
    archivedAt: null,
  },
  agents: [],
  skills: [],
};

const RUN_ROW = {
  id: "60000000-0000-4000-8000-000000000001",
  owner_id: "10000000-0000-4000-8000-000000000001",
  task_id: "50000000-0000-4000-8000-000000000001",
  status: "planning",
  version: 1,
  config_snapshot: SNAPSHOT,
  input_token_budget: 20_000,
  memory_budget_percent: 15,
};

class ScriptedExecutor implements SqlExecutor {
  readonly statements: Array<{
    text: string;
    parameters: readonly unknown[];
  }> = [];

  constructor(
    private readonly responses: Array<readonly Record<string, unknown>[] | Error>,
  ) {}

  async query<T extends Record<string, unknown>>(
    text: string,
    parameters: readonly unknown[] = [],
  ): Promise<readonly T[]> {
    this.statements.push({ text, parameters });
    const response = this.responses.shift() ?? [];
    if (response instanceof Error) {
      throw response;
    }
    return response as readonly T[];
  }
}

function event(): NewRunEvent {
  return {
    ownerId: RUN_ROW.owner_id,
    runId: RUN_ROW.id,
    stepId: null,
    eventType: "planning_started",
    payload: { source: "worker" },
  };
}

describe("SupabaseRunRepository", () => {
  it("maps a durable run and its frozen configuration snapshot", async () => {
    const repository = new SupabaseRunRepository(
      new ScriptedExecutor([[RUN_ROW]]),
    );

    const run = await repository.findById(RUN_ROW.id);

    expect(run).toEqual({
      id: RUN_ROW.id,
      ownerId: RUN_ROW.owner_id,
      taskId: RUN_ROW.task_id,
      state: { status: "planning", version: 1 },
      configSnapshot: SNAPSHOT,
      inputTokenBudget: 20_000,
      memoryBudgetPercent: 15,
    });
  });

  it("returns the atomically transitioned run", async () => {
    const transitionedRow = {
      ...RUN_ROW,
      status: "ready",
      version: 2,
    };
    const executor = new ScriptedExecutor([[transitionedRow]]);
    const repository = new SupabaseRunRepository(executor);

    const run = await repository.transition(
      RUN_ROW.id,
      1,
      "ready",
      event(),
    );

    expect(run.state).toEqual({ status: "ready", version: 2 });
    expect(executor.statements[0]?.parameters).toEqual([
      RUN_ROW.id,
      1,
      "ready",
      { type: "planning_started", source: "worker", stepId: null },
    ]);
  });

  it("turns stale optimistic versions into a typed conflict", async () => {
    const databaseError = Object.assign(new Error("run version mismatch"), {
      code: "40001",
    });
    const repository = new SupabaseRunRepository(
      new ScriptedExecutor([databaseError]),
    );

    await expect(
      repository.transition(RUN_ROW.id, 0, "ready", event()),
    ).rejects.toBeInstanceOf(RunVersionConflictError);
  });

  it("appends the owner-scoped event with its optional step", async () => {
    const executor = new ScriptedExecutor([[]]);
    const repository = new SupabaseRunRepository(executor);
    const runEvent = { ...event(), stepId: "step-1" };

    await repository.appendEvent(runEvent);

    expect(executor.statements[0]?.parameters).toEqual([
      RUN_ROW.owner_id,
      RUN_ROW.id,
      "step-1",
      "planning_started",
      { source: "worker" },
    ]);
  });
});
