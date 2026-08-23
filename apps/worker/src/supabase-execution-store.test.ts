import { describe, expect, it } from "vitest";

import {
  QueueLeaseLostError,
  RunVersionConflictError,
  type ExecutionFence,
  type SqlExecutor,
} from "@agent-os/persistence";

import { TransientPersistenceError } from "./persistence-error.js";
import { SupabaseExecutionStore } from "./supabase-execution-store.js";

const RUN_ID = "60000000-0000-4000-8000-000000000001";
const FENCE: ExecutionFence = {
  queueItemId: "70000000-0000-4000-8000-000000000001",
  leaseToken: "90000000-0000-4000-8000-000000000001",
};
const STEP_ID = "80000000-0000-4000-8000-000000000001";
const MESSAGE = {
  messageKey: "step:research:result:0",
  stepId: STEP_ID,
  senderKind: "agent" as const,
  senderAgentId: "20000000-0000-4000-8000-000000000001",
  recipientAgentIds: ["20000000-0000-4000-8000-000000000002"],
  messageType: "result" as const,
  content: "Evidence with a quote: \"safe\" and apostrophe: 'safe'.",
  summary: "Concise evidence handoff.",
  metadata: { source: "worker", attempt: 0 },
};

class ScriptedExecutor implements SqlExecutor {
  readonly statements: Array<{ text: string; parameters: readonly unknown[] }> =
    [];

  constructor(
    private readonly responses: Array<
      readonly Record<string, unknown>[] | Error
    >,
  ) {}

  async query<T extends Record<string, unknown>>(
    text: string,
    parameters: readonly unknown[] = [],
  ): Promise<readonly T[]> {
    this.statements.push({ text, parameters });
    const response = this.responses.shift() ?? [];
    if (response instanceof Error) throw response;
    return response as readonly T[];
  }
}

describe("SupabaseExecutionStore", () => {
  it("forwards an execution message through the fenced append RPC as serialized JSON", async () => {
    const executor = new ScriptedExecutor([[]]);
    const store = new SupabaseExecutionStore(executor);

    await store.appendMessage(FENCE, RUN_ID, MESSAGE);

    expect(executor.statements).toEqual([
      {
        text: "select private.append_execution_message($1, $2, $3, $4::text::jsonb)",
        parameters: [
          FENCE.queueItemId,
          FENCE.leaseToken,
          RUN_ID,
          JSON.stringify(MESSAGE),
        ],
      },
    ]);
  });

  it("loads the persisted plan with the run so planning recovery can skip the model", async () => {
    const durablePlan = { steps: [{ id: "research" }] };
    const executor = new ScriptedExecutor([
      [
        {
          id: RUN_ID,
          owner_id: "10000000-0000-4000-8000-000000000001",
          goal: "Recover planning",
          status: "planning",
          version: 1,
          plan: durablePlan,
          config_snapshot: { schemaVersion: 1 },
          input_token_budget: 2_000,
          memory_budget_percent: 15,
        },
      ],
    ]);
    const store = new SupabaseExecutionStore(executor);

    await expect(store.findRun(RUN_ID)).resolves.toMatchObject({
      id: RUN_ID,
      state: { status: "planning", version: 1 },
      durablePlan,
    });
    expect(executor.statements[0]?.text).toContain("run.plan");
  });

  it("translates a final-completion control race into a typed run-version conflict", async () => {
    const databaseError = Object.assign(new Error("run version mismatch"), {
      code: "40001",
    });
    const store = new SupabaseExecutionStore(
      new ScriptedExecutor([databaseError]),
    );

    await expect(
      store.completeRunWithMessage(FENCE, RUN_ID, "Final answer", {
        ...MESSAGE,
        messageKey: "final",
        stepId: null,
        senderKind: "coordinator",
        messageType: "final",
        content: "Final answer",
      }),
    ).rejects.toBeInstanceOf(RunVersionConflictError);
  });

  it("completes a step and its execution message atomically through the fenced RPC", async () => {
    const executor = new ScriptedExecutor([[]]);
    const store = new SupabaseExecutionStore(executor);

    await store.completeStepWithMessage(
      FENCE,
      RUN_ID,
      STEP_ID,
      "Evidence",
      MESSAGE,
    );

    expect(executor.statements).toEqual([
      {
        text: "select private.complete_execution_step_with_message($1, $2, $3, $4, $5, $6::text::jsonb)",
        parameters: [
          FENCE.queueItemId,
          FENCE.leaseToken,
          RUN_ID,
          STEP_ID,
          "Evidence",
          JSON.stringify(MESSAGE),
        ],
      },
    ]);
  });

  it("completes a run and its final execution message atomically through the fenced RPC", async () => {
    const executor = new ScriptedExecutor([[]]);
    const store = new SupabaseExecutionStore(executor);
    const finalMessage = {
      ...MESSAGE,
      messageKey: "run:final",
      stepId: null,
      senderKind: "coordinator" as const,
      senderAgentId: "20000000-0000-4000-8000-000000000002",
      recipientAgentIds: [],
      messageType: "final" as const,
      content: "Final answer",
      summary: "Final answer ready.",
    };

    await store.completeRunWithMessage(
      FENCE,
      RUN_ID,
      "Final answer",
      finalMessage,
    );

    expect(executor.statements).toEqual([
      {
        text: "select private.complete_execution_run_with_message($1, $2, $3, $4, $5::text::jsonb)",
        parameters: [
          FENCE.queueItemId,
          FENCE.leaseToken,
          RUN_ID,
          "Final answer",
          JSON.stringify(finalMessage),
        ],
      },
    ]);
  });

  it.each([
    {
      rows: [
        {
          run_status: "paused",
          run_version: 3,
          control_action: "pause",
        },
      ],
      expected: {
        action: "pause",
        state: { status: "paused", version: 3 },
      },
    },
    { rows: [], expected: null },
  ])(
    "settles requested control through one fenced RPC ($expected)",
    async ({ rows, expected }) => {
      const executor = new ScriptedExecutor([rows]);
      const store = new SupabaseExecutionStore(executor);

      await expect(store.settleRequestedControl(FENCE)).resolves.toEqual(
        expected,
      );
      expect(executor.statements).toEqual([
        {
          text: "select * from private.settle_execution_control($1, $2)",
          parameters: [FENCE.queueItemId, FENCE.leaseToken],
        },
      ]);
    },
  );

  it("loads the durable plan and completed step output through the fenced recovery RPC", async () => {
    const executor = new ScriptedExecutor([
      [
        {
          recovery: {
            plan: { steps: [{ id: "research", dependsOn: [] }] },
            steps: [
              {
                id: "research",
                durableId: STEP_ID,
                status: "completed",
                output: "Evidence",
                summary: "Concise evidence handoff.",
              },
            ],
            messages: [MESSAGE],
          },
        },
      ],
    ]);
    const store = new SupabaseExecutionStore(executor);

    await expect(store.loadRecoveryState(FENCE)).resolves.toEqual({
      plan: { steps: [{ id: "research", dependsOn: [] }] },
      steps: [
        {
          id: "research",
          durableId: STEP_ID,
          status: "completed",
          output: "Evidence",
          summary: "Concise evidence handoff.",
        },
      ],
      messages: [MESSAGE],
    });
    expect(executor.statements[0]).toMatchObject({
      text: expect.stringContaining("private.load_execution_recovery"),
      parameters: [FENCE.queueItemId, FENCE.leaseToken],
    });
  });

  it("requires the queue item and lease token for every durable execution mutation", async () => {
    const transitioned = {
      id: RUN_ID,
      owner_id: "10000000-0000-4000-8000-000000000001",
      task_id: "50000000-0000-4000-8000-000000000001",
      status: "planning",
      version: 1,
      config_snapshot: { schemaVersion: 1 },
      input_token_budget: 2_000,
      memory_budget_percent: 15,
    };
    const executor = new ScriptedExecutor([
      [transitioned],
      [],
      [],
      [],
      [],
      [],
      [],
    ]);
    const store = new SupabaseExecutionStore(executor);

    await store.transition(
      FENCE,
      RUN_ID,
      { status: "queued", version: 0 },
      { type: "START_PLANNING" },
      "planning_started",
    );
    await store.savePlan(FENCE, RUN_ID, { steps: [] });
    await store.startStep(
      FENCE,
      RUN_ID,
      "research",
      "20000000-0000-4000-8000-000000000001",
    );
    await store.completeStep(FENCE, RUN_ID, "research", "Evidence");
    await store.saveFinalOutput(FENCE, RUN_ID, "Final answer");
    await store.completeQueueItem(FENCE, "run:key");

    expect(
      executor.statements.map(({ parameters }) => parameters.slice(0, 2)),
    ).toEqual(
      Array.from({ length: 6 }, () => [FENCE.queueItemId, FENCE.leaseToken]),
    );
    expect(executor.statements.map(({ text }) => text)).toEqual([
      expect.stringContaining("private.transition_execution_run"),
      expect.stringContaining("private.save_execution_plan"),
      expect.stringContaining("private.start_execution_step"),
      expect.stringContaining("private.complete_execution_step"),
      expect.stringContaining("private.save_execution_final_output"),
      expect.stringContaining("private.complete_queue_item"),
    ]);
  });

  it("translates a transition lease guard failure into QueueLeaseLostError", async () => {
    const databaseError = Object.assign(new Error("queue lease lost"), {
      code: "55000",
    });
    const store = new SupabaseExecutionStore(
      new ScriptedExecutor([databaseError]),
    );

    await expect(
      store.transition(
        FENCE,
        RUN_ID,
        { status: "queued", version: 0 },
        { type: "START_PLANNING" },
        "planning_started",
      ),
    ).rejects.toBeInstanceOf(QueueLeaseLostError);
  });

  it("persists safe terminal failure diagnostics in the fenced transition event", async () => {
    const executor = new ScriptedExecutor([
      [{ id: RUN_ID, status: "failed", version: 5 }],
    ]);
    const store = new SupabaseExecutionStore(executor);

    await store.transition(
      FENCE,
      RUN_ID,
      { status: "running", version: 4 },
      { type: "FAIL" },
      "run_failed",
      {
        code: "authentication",
        userSummary: "The model credentials were rejected.",
        diagnostic: "OpenAI runtime error: authentication ([REDACTED])",
      },
    );

    expect(executor.statements[0]?.parameters[4]).toEqual({
      type: "run_failed",
      action: "FAIL",
      error: {
        code: "authentication",
        userSummary: "The model credentials were rejected.",
        diagnostic: "OpenAI runtime error: authentication ([REDACTED])",
      },
    });
  });

  it("translates a control race into a typed run-version conflict", async () => {
    const databaseError = Object.assign(new Error("run version mismatch"), {
      code: "40001",
    });
    const store = new SupabaseExecutionStore(
      new ScriptedExecutor([databaseError]),
    );

    await expect(
      store.transition(
        FENCE,
        RUN_ID,
        { status: "planning", version: 1 },
        { type: "PLAN_READY" },
        "plan_ready",
      ),
    ).rejects.toBeInstanceOf(RunVersionConflictError);
  });

  it.each(["append", "step"] as const)(
    "translates a %s control race into a typed run-version conflict",
    async (operation) => {
      const databaseError = Object.assign(new Error("run version mismatch"), {
        code: "40001",
      });
      const store = new SupabaseExecutionStore(
        new ScriptedExecutor([databaseError]),
      );
      const pending =
        operation === "append"
          ? store.appendMessage(FENCE, RUN_ID, MESSAGE)
          : store.completeStepWithMessage(
              FENCE,
              RUN_ID,
              STEP_ID,
              MESSAGE.content,
              MESSAGE,
            );

      await expect(pending).rejects.toBeInstanceOf(RunVersionConflictError);
    },
  );

  it.each([
    [
      "append",
      Object.assign(new Error("connection closed"), { code: "ECONNRESET" }),
    ],
    [
      "step",
      Object.assign(new Error("serialization failure"), { code: "40001" }),
    ],
  ] as const)(
    "classifies transient database failure during %s as retryable",
    async (operation, databaseError) => {
      const store = new SupabaseExecutionStore(
        new ScriptedExecutor([databaseError]),
      );
      const pending =
        operation === "append"
          ? store.appendMessage(FENCE, RUN_ID, MESSAGE)
          : store.completeStepWithMessage(
              FENCE,
              RUN_ID,
              STEP_ID,
              MESSAGE.content,
              MESSAGE,
            );

      await expect(pending).rejects.toBeInstanceOf(TransientPersistenceError);
    },
  );

  it("does not classify deterministic message validation as retryable", async () => {
    const validationError = Object.assign(
      new Error("check constraint failed"),
      {
        code: "23514",
      },
    );
    const store = new SupabaseExecutionStore(
      new ScriptedExecutor([validationError]),
    );

    await expect(store.appendMessage(FENCE, RUN_ID, MESSAGE)).rejects.toBe(
      validationError,
    );
  });
});
