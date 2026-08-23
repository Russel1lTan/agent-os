import { describe, expect, it } from "vitest";

import {
  createRunSnapshot,
  transitionRun,
  type Agent,
  type RunAction,
  type RunState,
  type Team,
} from "@agent-os/domain";
import {
  FakeRuntime,
  type GenerateRequest,
  type GenerateResult,
  type ModelRuntime,
} from "@agent-os/model-runtime";
import { RunVersionConflictError, type QueueItem } from "@agent-os/persistence";

import {
  executeClaimedRun,
  type ExecuteRunStore,
  type ExecutionMessage,
  type RunExecutionRecord,
} from "./execute-run.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const COORDINATOR_ID = "20000000-0000-4000-8000-000000000001";
const RESEARCHER_ID = "20000000-0000-4000-8000-000000000002";
const EDITOR_ID = "20000000-0000-4000-8000-000000000003";
const TEAM_ID = "30000000-0000-4000-8000-000000000001";
const RUN_ID = "60000000-0000-4000-8000-000000000001";
const DURABLE_STEP_IDS: Record<string, string> = {
  research: "80000000-0000-4000-8000-000000000001",
  editorial: "80000000-0000-4000-8000-000000000002",
  outline: "80000000-0000-4000-8000-000000000003",
  review: "80000000-0000-4000-8000-000000000004",
};

function durableIdFor(planStepKey: string): string {
  const durableId = DURABLE_STEP_IDS[planStepKey];
  if (durableId === undefined) {
    throw new Error(`No test durable ID for ${planStepKey}`);
  }
  return durableId;
}

function agent(id: string, name: string): Agent {
  return {
    id,
    ownerId: OWNER_ID,
    name,
    avatar: null,
    description: `${name} role`,
    systemPrompt: `Act as ${name}.`,
    model: {
      provider: "openai",
      model: "gpt-5",
      temperature: 0.2,
      maxOutputTokens: 2_000,
    },
    memoryPolicy: {
      allowedScopes: ["global", "agent", "team"],
      budgetPercent: 15,
    },
    skillLinks: [],
    version: 1,
    archivedAt: null,
  };
}

function executionRecord(): RunExecutionRecord {
  const agents = [
    agent(COORDINATOR_ID, "Coordinator"),
    agent(RESEARCHER_ID, "Researcher"),
    agent(EDITOR_ID, "Editor"),
  ];
  const team: Team = {
    id: TEAM_ID,
    ownerId: OWNER_ID,
    name: "Research Team",
    description: "Researches and reviews",
    instructions: "Work sequentially.",
    coordinatorAgentId: COORDINATOR_ID,
    memoryBudgetPercent: 15,
    members: [
      {
        agentId: COORDINATOR_ID,
        responsibility: "Plan and synthesize",
        position: 0,
        canReceiveDelegation: true,
      },
      {
        agentId: RESEARCHER_ID,
        responsibility: "Research evidence",
        position: 1,
        canReceiveDelegation: true,
      },
      {
        agentId: EDITOR_ID,
        responsibility: "Edit the answer",
        position: 2,
        canReceiveDelegation: true,
      },
    ],
    version: 1,
    archivedAt: null,
  };

  return {
    id: RUN_ID,
    ownerId: OWNER_ID,
    goal: "Explain the evidence and review it.",
    state: { status: "queued", version: 0 },
    durablePlan: null,
    inputTokenBudget: 10_000,
    memoryBudgetPercent: 15,
    snapshot: createRunSnapshot({ team, agents, skills: [] }),
  };
}

class InMemoryRunStore implements ExecuteRunStore {
  readonly events: string[] = [];
  readonly outputs = new Map<string, string>();
  readonly messages: ExecutionMessage[] = [];
  readonly atomicStepMessageKeys: string[] = [];
  readonly atomicRunMessageKeys: string[] = [];
  readonly completedKeys = new Set<string>();
  readonly settledQueueItems = new Set<string>();
  readonly controlRequests: Array<"pause" | "cancel"> = [];
  readonly terminalAcknowledgements: string[] = [];
  controlPollsBeforeRequest = 0;
  planSaveCount = 0;
  plan: unknown = null;
  finalOutput: string | null = null;
  recoveryState: {
    plan: unknown;
    steps: Array<{
      id: string;
      durableId?: string;
      status: string;
      output: string | null;
      summary?: string | null;
    }>;
    messages?: ExecutionMessage[];
  } | null = null;

  constructor(readonly run: RunExecutionRecord) {}

  async findRun(runId: string): Promise<RunExecutionRecord | null> {
    return runId === this.run.id ? this.run : null;
  }

  async isIdempotencyComplete(key: string): Promise<boolean> {
    return this.completedKeys.has(key);
  }

  async loadRecoveryState() {
    if (this.recoveryState === null && this.plan !== null) {
      const steps = (this.plan as { steps: Array<{ id: string }> }).steps.map(
        (step) => ({
          id: step.id,
          durableId: durableIdFor(step.id),
          status: "pending",
          output: null,
          summary: null,
        }),
      );
      this.recoveryState = { plan: this.plan, steps };
    }
    if (this.recoveryState === null) {
      throw new Error("No durable recovery state");
    }
    return {
      ...this.recoveryState,
      steps: this.recoveryState.steps.map((step) => ({
        ...step,
        summary: step.summary ?? null,
        durableId: step.durableId ?? durableIdFor(step.id),
      })),
      messages: this.recoveryState.messages ?? [...this.messages],
    };
  }

  async transition(
    _fence: { queueItemId: string; leaseToken: string },
    _runId: string,
    state: RunState,
    action: RunAction,
    eventType: string,
  ): Promise<RunState> {
    this.run.state = transitionRun(state, action);
    this.events.push(eventType);
    return this.run.state;
  }

  async savePlan(
    _fence: { queueItemId: string; leaseToken: string },
    _runId: string,
    plan: unknown,
  ): Promise<void> {
    this.planSaveCount += 1;
    this.plan = plan;
    this.events.push("plan_created");
  }

  private recordMessage(message: ExecutionMessage): void {
    if (
      message.stepId !== null &&
      !Object.values(DURABLE_STEP_IDS).includes(message.stepId)
    ) {
      throw new Error(`Message used plan step key as UUID: ${message.stepId}`);
    }
    if (!this.messages.some((item) => item.messageKey === message.messageKey)) {
      this.messages.push(message);
    }
  }

  async appendMessage(
    _fence: { queueItemId: string; leaseToken: string },
    _runId: string,
    message: ExecutionMessage,
  ): Promise<void> {
    this.recordMessage(message);
  }

  async completeStepWithMessage(
    fence: { queueItemId: string; leaseToken: string },
    runId: string,
    stepId: string,
    output: string,
    message: ExecutionMessage,
  ): Promise<void> {
    const planStepKey = Object.entries(DURABLE_STEP_IDS).find(
      ([, durableId]) => durableId === stepId,
    )?.[0];
    if (planStepKey === undefined) {
      throw new Error(`Step completion used plan step key as UUID: ${stepId}`);
    }
    await this.completeStep(fence, runId, planStepKey, output);
    this.recordMessage(message);
    this.atomicStepMessageKeys.push(message.messageKey);
  }

  async completeRunWithMessage(
    fence: { queueItemId: string; leaseToken: string },
    runId: string,
    output: string,
    message: ExecutionMessage,
  ): Promise<void> {
    await this.saveFinalOutput(fence, runId, output);
    this.recordMessage(message);
    this.atomicRunMessageKeys.push(message.messageKey);
    this.run.state = transitionRun(this.run.state, { type: "COMPLETE" });
    this.events.push("run_completed");
  }

  async startStep(): Promise<void> {
    this.events.push("step_started");
  }

  async completeStep(
    _fence: { queueItemId: string; leaseToken: string },
    _runId: string,
    stepId: string,
    output: string,
  ): Promise<void> {
    this.outputs.set(stepId, output);
    this.events.push("step_completed");
  }

  async saveFinalOutput(
    _fence: { queueItemId: string; leaseToken: string },
    _runId: string,
    output: string,
  ): Promise<void> {
    this.finalOutput = output;
  }

  async settleRequestedControl(fence: {
    queueItemId: string;
    leaseToken: string;
  }): Promise<{
    action: "pause" | "cancel";
    state: RunState;
  } | null> {
    let action: "pause" | "cancel";
    if (this.run.state.status === "pause_requested") {
      action = "pause";
    } else if (this.run.state.status === "cancel_requested") {
      action = "cancel";
    } else {
      if (this.controlPollsBeforeRequest > 0) {
        this.controlPollsBeforeRequest -= 1;
        return null;
      }
      const requestedAction = this.controlRequests.shift();
      if (requestedAction === undefined) return null;
      action = requestedAction;
      this.run.state = transitionRun(
        this.run.state,
        action === "pause"
          ? { type: "REQUEST_PAUSE" }
          : { type: "REQUEST_CANCEL" },
      );
      this.events.push(
        action === "pause" ? "pause_requested" : "cancel_requested",
      );
    }
    this.run.state = transitionRun(
      this.run.state,
      action === "pause" ? { type: "PAUSE" } : { type: "CANCEL" },
    );
    this.events.push(action === "pause" ? "run_paused" : "run_cancelled");
    this.settledQueueItems.add(fence.queueItemId);
    return {
      action,
      state: this.run.state,
    };
  }

  async completeQueueItem(
    _fence: { queueItemId: string; leaseToken: string },
    idempotencyKey: string,
  ): Promise<void> {
    this.completedKeys.add(idempotencyKey);
  }

  async acknowledgeTerminalQueueItem(
    _fence: { queueItemId: string; leaseToken: string },
    status: "completed" | "failed" | "cancelled",
  ): Promise<void> {
    this.terminalAcknowledgements.push(status);
  }

  async saveRetrievalLog(): Promise<void> {}

  async saveUsageRecord(): Promise<void> {}
}

const emptyMemory = {
  async listCandidates() {
    return [];
  },
  async save<T>(item: T) {
    return item;
  },
};

const emptyAudits = {
  async saveAttemptAudit() {},
};

class RecordingFakeRuntime implements ModelRuntime {
  readonly requests: GenerateRequest<unknown>[] = [];
  readonly fake: FakeRuntime;

  constructor(responses: unknown[]) {
    this.fake = new FakeRuntime(responses);
  }

  async generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>> {
    this.requests.push(request as GenerateRequest<unknown>);
    return await this.fake.generate(request);
  }
}

class RecordingAudits {
  readonly usageRecords: Array<Record<string, unknown>> = [];

  async saveAttemptAudit(
    _fence: unknown,
    audit: { usage: Record<string, unknown> },
  ): Promise<void> {
    this.usageRecords.push(audit.usage);
  }
}

class AfterSynthesisControlRuntime extends RecordingFakeRuntime {
  constructor(
    responses: unknown[],
    private readonly requestControl: () => void,
  ) {
    super(responses);
  }

  override async generate<T>(
    request: GenerateRequest<T>,
  ): Promise<GenerateResult<T>> {
    const result = await super.generate(request);
    if (request.purpose === "synthesis") this.requestControl();
    return result;
  }
}

describe("executeClaimedRun", () => {
  it("replays a durable planning transaction without replanning or changing stable chat", async () => {
    const durablePlan = {
      steps: [
        {
          id: "research",
          agentId: RESEARCHER_ID,
          objective: "Research persisted evidence",
          completionCriteria: "Return durable evidence",
          dependsOn: [],
        },
      ],
    };
    const planningMessage: ExecutionMessage = {
      messageKey: "planning",
      stepId: null,
      senderKind: "coordinator",
      senderAgentId: COORDINATOR_ID,
      recipientAgentIds: [RESEARCHER_ID, EDITOR_ID],
      messageType: "planning",
      content: [
        "Plan ready with 1 steps.",
        "- research: Research persisted evidence (criteria: Return durable evidence)",
      ].join("\n"),
      summary: "1-step plan ready",
      metadata: { stepCount: 1 },
    };
    const runtime = new RecordingFakeRuntime([
      { output: "Durable evidence", summary: "Durable evidence summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Final answer", summary: "Final summary" },
    ]);
    const record = Object.assign(executionRecord(), {
      durablePlan,
      state: { status: "planning" as const, version: 1 },
    });
    const store = new InMemoryRunStore(record);
    store.plan = durablePlan;
    store.messages.push(planningMessage);
    store.recoveryState = {
      plan: durablePlan,
      steps: [
        {
          id: "research",
          durableId: DURABLE_STEP_IDS.research!,
          status: "pending",
          output: null,
          summary: null,
        },
      ],
      messages: [planningMessage],
    };

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      {
        id: "70000000-0000-4000-8000-000000000093",
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        idempotencyKey: `run:${RUN_ID}:planning-recovery`,
        attemptCount: 2,
        leaseOwner: "worker-recovery",
        leaseToken: "90000000-0000-4000-8000-000000000093",
        executionId: "a0000000-0000-4000-8000-000000000093",
        leaseExpiresAt: "2026-08-17T01:01:00.000Z",
        leaseRemainingMs: 60_000,
        payload: {},
      },
    );

    expect(runtime.requests.map(({ purpose }) => purpose)).toEqual([
      "execution",
      "review",
      "synthesis",
    ]);
    expect(store.planSaveCount).toBe(0);
    expect(store.plan).toBe(durablePlan);
    expect(store.recoveryState.steps[0]?.durableId).toBe(
      DURABLE_STEP_IDS.research,
    );
    expect(
      store.messages.filter(({ messageKey }) => messageKey === "planning"),
    ).toEqual([planningMessage]);
    expect(store.run.state.status).toBe("completed");
  });

  it.each(["pause", "cancel"] as const)(
    "settles a %s requested after synthesis generation before final completion",
    async (action) => {
      const durablePlan = {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research",
            completionCriteria: "Return evidence",
            dependsOn: [],
          },
        ],
      };
      const record: RunExecutionRecord = {
        ...executionRecord(),
        durablePlan,
        state: { status: "synthesizing" as const, version: 5 },
      };
      const store = new InMemoryRunStore(record);
      store.recoveryState = {
        plan: durablePlan,
        steps: [
          {
            id: "research",
            durableId: DURABLE_STEP_IDS.research!,
            status: "completed",
            output: "Durable evidence",
            summary: "Durable evidence summary",
          },
        ],
      };
      const runtime = new AfterSynthesisControlRuntime(
        [{ output: "Final answer", summary: "Final summary" }],
        () => {
          record.state = {
            status: action === "pause" ? "pause_requested" : "cancel_requested",
            version: record.state.version + 1,
          };
          store.events.push(
            action === "pause" ? "pause_requested" : "cancel_requested",
          );
        },
      );
      const suffix = action === "pause" ? "4" : "5";
      const queueItem: QueueItem = {
        id: `70000000-0000-4000-8000-00000000009${suffix}`,
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        idempotencyKey: `run:${RUN_ID}:post-synthesis-${action}`,
        attemptCount: 1,
        leaseOwner: "worker-race",
        leaseToken: `90000000-0000-4000-8000-00000000009${suffix}`,
        executionId: `a0000000-0000-4000-8000-00000000009${suffix}`,
        leaseExpiresAt: "2026-08-17T01:01:00.000Z",
        leaseRemainingMs: 60_000,
        payload: {},
      };

      await expect(
        executeClaimedRun(
          { runtime, store, memory: emptyMemory, audits: emptyAudits },
          queueItem,
        ),
      ).resolves.toBeUndefined();

      expect(record.state.status).toBe(
        action === "pause" ? "paused" : "cancelled",
      );
      expect(store.settledQueueItems).toEqual(new Set([queueItem.id]));
      expect(store.atomicRunMessageKeys).toEqual([]);
      expect(store.finalOutput).toBeNull();
      expect(store.completedKeys.size).toBe(0);
    },
  );

  it.each(["pause", "cancel"] as const)(
    "settles a concurrent %s that wins the final completion RPC",
    async (action) => {
      class CompletionRacingStore extends InMemoryRunStore {
        private raced = false;

        override async completeRunWithMessage(
          fence: { queueItemId: string; leaseToken: string },
          runId: string,
          output: string,
          message: ExecutionMessage,
        ): Promise<void> {
          if (!this.raced) {
            this.raced = true;
            this.run.state = {
              status:
                action === "pause" ? "pause_requested" : "cancel_requested",
              version: this.run.state.version + 1,
            };
            this.events.push(
              action === "pause" ? "pause_requested" : "cancel_requested",
            );
            throw new RunVersionConflictError();
          }
          await super.completeRunWithMessage(fence, runId, output, message);
        }
      }

      const durablePlan = {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research",
            completionCriteria: "Return evidence",
            dependsOn: [],
          },
        ],
      };
      const record = Object.assign(executionRecord(), {
        durablePlan,
        state: { status: "synthesizing" as const, version: 5 },
      });
      const store = new CompletionRacingStore(record);
      store.recoveryState = {
        plan: durablePlan,
        steps: [
          {
            id: "research",
            durableId: DURABLE_STEP_IDS.research!,
            status: "completed",
            output: "Durable evidence",
            summary: "Durable evidence summary",
          },
        ],
      };
      const runtime = new RecordingFakeRuntime([
        { output: "Final answer", summary: "Final summary" },
      ]);
      const suffix = action === "pause" ? "6" : "7";
      const queueItem: QueueItem = {
        id: `70000000-0000-4000-8000-00000000009${suffix}`,
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        idempotencyKey: `run:${RUN_ID}:completion-race-${action}`,
        attemptCount: 1,
        leaseOwner: "worker-race",
        leaseToken: `90000000-0000-4000-8000-00000000009${suffix}`,
        executionId: `a0000000-0000-4000-8000-00000000009${suffix}`,
        leaseExpiresAt: "2026-08-17T01:01:00.000Z",
        leaseRemainingMs: 60_000,
        payload: {},
      };

      await expect(
        executeClaimedRun(
          { runtime, store, memory: emptyMemory, audits: emptyAudits },
          queueItem,
        ),
      ).resolves.toBeUndefined();

      expect(record.state.status).toBe(
        action === "pause" ? "paused" : "cancelled",
      );
      expect(store.settledQueueItems).toEqual(new Set([queueItem.id]));
      expect(store.atomicRunMessageKeys).toEqual([]);
      expect(store.finalOutput).toBeNull();
      expect(store.completedKeys.size).toBe(0);
    },
  );

  it("persists collaboration review and one revision with stable summary-only handoffs", async () => {
    const runtime = new RecordingFakeRuntime([
      {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research the evidence",
            completionCriteria: "Return dated evidence",
            dependsOn: [],
          },
          {
            id: "editorial",
            agentId: EDITOR_ID,
            objective: "Edit the answer",
            completionCriteria: "Use the accepted evidence",
            dependsOn: ["research"],
          },
        ],
      },
      { output: "Draft evidence", summary: "Evidence summary" },
      {
        decision: "revise",
        feedback: "Cite the date",
        summary: "Date missing",
      },
      { output: "Dated evidence", summary: "Dated evidence summary" },
      { output: "Edited answer", summary: "Edited answer summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Final answer" },
    ]);
    const store = new InMemoryRunStore(executionRecord());
    const audits = new RecordingAudits();
    const queueItem: QueueItem = {
      id: "70000000-0000-4000-8000-000000000090",
      ownerId: OWNER_ID,
      runId: RUN_ID,
      stepId: null,
      idempotencyKey: `run:${RUN_ID}:collaboration`,
      attemptCount: 1,
      leaseOwner: "worker-a",
      leaseToken: "90000000-0000-4000-8000-000000000090",
      executionId: "a0000000-0000-4000-8000-000000000090",
      leaseExpiresAt: "2026-08-17T01:00:00.000Z",
      leaseRemainingMs: 60_000,
      payload: {},
    };

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits },
      queueItem,
    );

    expect(store.messages.map((message) => message.messageKey)).toEqual([
      "planning",
      "step:research:delegation",
      "step:research:result:0",
      "step:research:review",
      "step:research:result:1",
      "step:editorial:delegation",
      "step:editorial:result:0",
      "step:editorial:review",
      "synthesis",
      "final",
    ]);
    expect(
      store.messages.map((message) => [
        message.messageType,
        message.senderAgentId,
        message.recipientAgentIds,
      ]),
    ).toEqual([
      ["planning", COORDINATOR_ID, [RESEARCHER_ID, EDITOR_ID]],
      ["delegation", COORDINATOR_ID, [RESEARCHER_ID]],
      ["result", RESEARCHER_ID, [COORDINATOR_ID]],
      ["review", COORDINATOR_ID, [RESEARCHER_ID]],
      ["revision", RESEARCHER_ID, [COORDINATOR_ID]],
      ["delegation", COORDINATOR_ID, [EDITOR_ID]],
      ["result", EDITOR_ID, [COORDINATOR_ID]],
      ["review", COORDINATOR_ID, [EDITOR_ID]],
      ["synthesis", COORDINATOR_ID, [RESEARCHER_ID, EDITOR_ID]],
      ["final", COORDINATOR_ID, [RESEARCHER_ID, EDITOR_ID]],
    ]);
    expect(store.outputs).toEqual(
      new Map([
        ["research", "Dated evidence"],
        ["editorial", "Edited answer"],
      ]),
    );
    expect(runtime.requests.map((request) => request.purpose)).toEqual([
      "planning",
      "execution",
      "review",
      "execution",
      "execution",
      "review",
      "synthesis",
    ]);
    expect(
      audits.usageRecords.map((record) => [
        record.requestKey,
        record.requestClass,
      ]),
    ).toEqual([
      ["planning", "planning"],
      ["step:research:execution:0", "execution"],
      ["step:research:review", "review"],
      ["step:research:execution:1", "execution"],
      ["step:editorial:execution:0", "execution"],
      ["step:editorial:review", "review"],
      ["synthesis", "synthesis"],
    ]);
    const revisionPrompt = runtime.requests[3]!.messages.at(-1)!.content;
    expect(revisionPrompt).toBe(
      [
        "Objective: Research the evidence",
        "Completion criteria: Return dated evidence",
        "Previous output: Draft evidence",
        "Review feedback: Cite the date",
      ].join("\n"),
    );
    expect(revisionPrompt).not.toContain("Act as Editor.");
    const editorPrompt = runtime.requests[4]!.messages.at(-1)!.content;
    expect(editorPrompt).toContain(
      "Accepted dependency summaries:\nresearch: Dated evidence summary",
    );
    expect(editorPrompt).not.toContain("Dated evidence\n");
    expect(editorPrompt).not.toContain("Draft evidence");
    expect(editorPrompt).not.toContain("Act as Researcher.");
    expect(
      runtime.requests.filter((request) => request.purpose === "review"),
    ).toHaveLength(2);
    expect(store.atomicStepMessageKeys).toEqual([
      "step:research:result:1",
      "step:editorial:result:0",
    ]);
    expect(store.atomicRunMessageKeys).toEqual(["final"]);
    expect(store.finalOutput).toBe("Final answer");
  });

  it("replays durable result and review messages without repeating model work", async () => {
    const runtime = new FakeRuntime([
      { output: "Final from recovered work", summary: "Final summary" },
    ]);
    const record = executionRecord();
    record.state = { status: "running", version: 4 };
    const store = new InMemoryRunStore(record);
    const durableMessages: ExecutionMessage[] = [
      {
        messageKey: "step:research:result:0",
        stepId: DURABLE_STEP_IDS.research!,
        senderKind: "agent",
        senderAgentId: RESEARCHER_ID,
        recipientAgentIds: [COORDINATOR_ID],
        messageType: "result",
        content: "Durable evidence",
        summary: "Durable evidence summary",
        metadata: { attempt: 0 },
      },
      {
        messageKey: "step:research:review",
        stepId: DURABLE_STEP_IDS.research!,
        senderKind: "coordinator",
        senderAgentId: COORDINATOR_ID,
        recipientAgentIds: [RESEARCHER_ID],
        messageType: "review",
        content: "Decision: accept\nFeedback: Ready",
        summary: "Accepted",
        metadata: { decision: "accept", feedback: "Ready" },
      },
    ];
    store.messages.push(...durableMessages);
    store.recoveryState = {
      plan: {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research",
            completionCriteria: "Return evidence",
            dependsOn: [],
          },
        ],
      },
      steps: [
        {
          id: "research",
          durableId: DURABLE_STEP_IDS.research!,
          status: "running",
          output: null,
          summary: null,
        },
      ],
      messages: durableMessages,
    };

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      {
        id: "70000000-0000-4000-8000-000000000091",
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        idempotencyKey: `run:${RUN_ID}:message-recovery`,
        attemptCount: 2,
        leaseOwner: "worker-recovery",
        leaseToken: "90000000-0000-4000-8000-000000000091",
        executionId: "a0000000-0000-4000-8000-000000000091",
        leaseExpiresAt: "2026-08-17T01:01:00.000Z",
        leaseRemainingMs: 60_000,
        payload: {},
      },
    );

    expect(runtime.requestCount).toBe(1);
    expect(store.outputs.get("research")).toBe("Durable evidence");
    expect(
      store.messages.filter((message) =>
        message.messageKey.includes("research"),
      ),
    ).toHaveLength(3);
    expect(
      store.events.filter((event) => event === "run_completed"),
    ).toHaveLength(1);
  });

  it("uses the durable accepted structured summary for recovered dependencies", async () => {
    const fullOutput = `FULL-OUTPUT-SECRET-${"x".repeat(400)}`;
    const runtime = new RecordingFakeRuntime([
      { output: "Edited answer", summary: "Edited answer summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Final answer", summary: "Final summary" },
    ]);
    const record = executionRecord();
    record.state = { status: "running", version: 4 };
    const store = new InMemoryRunStore(record);
    const acceptedResult: ExecutionMessage = {
      messageKey: "step:research:result:0",
      stepId: DURABLE_STEP_IDS.research!,
      senderKind: "agent",
      senderAgentId: RESEARCHER_ID,
      recipientAgentIds: [COORDINATOR_ID],
      messageType: "result",
      content: fullOutput,
      summary: "Durable accepted evidence summary",
      metadata: { attempt: 0 },
    };
    store.messages.push(acceptedResult);
    store.recoveryState = {
      plan: {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research",
            completionCriteria: "Return evidence",
            dependsOn: [],
          },
          {
            id: "editorial",
            agentId: EDITOR_ID,
            objective: "Edit",
            completionCriteria: "Use evidence",
            dependsOn: ["research"],
          },
        ],
      },
      steps: [
        {
          id: "research",
          durableId: DURABLE_STEP_IDS.research!,
          status: "completed",
          output: fullOutput,
          summary: "Durable accepted evidence summary",
        },
        {
          id: "editorial",
          durableId: DURABLE_STEP_IDS.editorial!,
          status: "pending",
          output: null,
          summary: null,
        },
      ],
      messages: [acceptedResult],
    };

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      {
        id: "70000000-0000-4000-8000-000000000092",
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        idempotencyKey: `run:${RUN_ID}:summary-recovery`,
        attemptCount: 2,
        leaseOwner: "worker-recovery",
        leaseToken: "90000000-0000-4000-8000-000000000092",
        executionId: "a0000000-0000-4000-8000-000000000092",
        leaseExpiresAt: "2026-08-17T01:01:00.000Z",
        leaseRemainingMs: 60_000,
        payload: {},
      },
    );

    const editorPrompt = runtime.requests[0]!.messages.at(-1)!.content;
    expect(editorPrompt).toContain(
      "Accepted dependency summaries:\nresearch: Durable accepted evidence summary",
    );
    expect(editorPrompt).not.toContain("FULL-OUTPUT-SECRET");
  });

  it.each(["completed", "cancelled", "failed"] as const)(
    "idempotently acknowledges a reclaimed %s run without model work",
    async (status) => {
      const runtime = new FakeRuntime([]);
      const record = executionRecord();
      record.state = { status, version: 7 };
      const store = new InMemoryRunStore(record);

      await executeClaimedRun(
        { runtime, store, memory: emptyMemory, audits: emptyAudits },
        {
          id: "70000000-0000-4000-8000-000000000099",
          ownerId: OWNER_ID,
          runId: RUN_ID,
          stepId: null,
          idempotencyKey: `run:${RUN_ID}:terminal`,
          attemptCount: 2,
          leaseOwner: "worker-recovery",
          leaseToken: "90000000-0000-4000-8000-000000000099",
          executionId: "a0000000-0000-4000-8000-000000000099",
          leaseExpiresAt: "2026-08-17T01:01:00.000Z",
          leaseRemainingMs: 60_000,
          payload: {},
        },
      );

      expect(runtime.requestCount).toBe(0);
      expect(store.terminalAcknowledgements).toEqual([status]);
    },
  );

  it("consumes an already-requested pause before starting model work", async () => {
    const runtime = new FakeRuntime([]);
    const record = executionRecord();
    record.state = { status: "pause_requested", version: 2 };
    const store = new InMemoryRunStore(record);

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      {
        id: "70000000-0000-4000-8000-000000000098",
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        idempotencyKey: `run:${RUN_ID}:requested`,
        attemptCount: 1,
        leaseOwner: "worker-a",
        leaseToken: "90000000-0000-4000-8000-000000000098",
        executionId: "a0000000-0000-4000-8000-000000000098",
        leaseExpiresAt: "2026-08-17T01:01:00.000Z",
        leaseRemainingMs: 60_000,
        payload: {},
      },
    );

    expect(record.state.status).toBe("paused");
    expect(runtime.requestCount).toBe(0);
  });

  it("turns a plan transition version race into the requested safe boundary", async () => {
    class RacingStore extends InMemoryRunStore {
      private raced = false;

      override async transition(
        fence: { queueItemId: string; leaseToken: string },
        runId: string,
        state: RunState,
        action: RunAction,
        eventType: string,
      ): Promise<RunState> {
        if (eventType === "plan_ready" && !this.raced) {
          this.raced = true;
          this.run.state = transitionRun(this.run.state, {
            type: "REQUEST_PAUSE",
          });
          throw new RunVersionConflictError();
        }
        return await super.transition(fence, runId, state, action, eventType);
      }
    }

    const runtime = new FakeRuntime([
      {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research",
            completionCriteria: "Return evidence",
            dependsOn: [],
          },
        ],
      },
    ]);
    const record = executionRecord();
    const store = new RacingStore(record);

    await expect(
      executeClaimedRun(
        { runtime, store, memory: emptyMemory, audits: emptyAudits },
        {
          id: "70000000-0000-4000-8000-000000000097",
          ownerId: OWNER_ID,
          runId: RUN_ID,
          stepId: null,
          idempotencyKey: `run:${RUN_ID}:race`,
          attemptCount: 1,
          leaseOwner: "worker-a",
          leaseToken: "90000000-0000-4000-8000-000000000097",
          executionId: "a0000000-0000-4000-8000-000000000097",
          leaseExpiresAt: "2026-08-17T01:01:00.000Z",
          leaseRemainingMs: 60_000,
          payload: {},
        },
      ),
    ).resolves.toBeUndefined();
    expect(record.state.status).toBe("paused");
    expect(store.settledQueueItems).toEqual(
      new Set(["70000000-0000-4000-8000-000000000097"]),
    );
  });

  it("updates the durable completed-output map when a partial dependency is rerun", async () => {
    const runtime = new FakeRuntime([
      { output: "Fresh research", summary: "Fresh research summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Reviewed research", summary: "Reviewed research summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Final answer", summary: "Final answer summary" },
    ]);
    const record = executionRecord();
    record.state = { status: "running", version: 4 };
    const store = new InMemoryRunStore(record);
    store.recoveryState = {
      plan: {
        steps: [
          {
            id: "outline",
            agentId: COORDINATOR_ID,
            objective: "Outline",
            completionCriteria: "Return an outline",
            dependsOn: [],
          },
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research",
            completionCriteria: "Return evidence",
            dependsOn: ["outline"],
          },
          {
            id: "review",
            agentId: COORDINATOR_ID,
            objective: "Review",
            completionCriteria: "Review the evidence",
            dependsOn: ["research"],
          },
        ],
      },
      steps: [
        {
          id: "outline",
          status: "completed",
          output: "Durable outline",
          summary: "Durable outline summary",
        },
        { id: "research", status: "running", output: "Partial research" },
        { id: "review", status: "pending", output: null },
      ],
    };

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      {
        id: "70000000-0000-4000-8000-000000000005",
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        idempotencyKey: `run:${RUN_ID}:dependency-recovery`,
        attemptCount: 2,
        leaseOwner: "worker-b",
        leaseToken: "90000000-0000-4000-8000-000000000005",
        executionId: "a0000000-0000-4000-8000-000000000005",
        leaseExpiresAt: "2026-08-17T01:01:00.000Z",
        leaseRemainingMs: 60_000,
        payload: {},
      },
    );

    expect(store.outputs).toEqual(
      new Map([
        ["research", "Fresh research"],
        ["review", "Reviewed research"],
      ]),
    );
    expect(store.finalOutput).toBe("Final answer");
  });

  it.each([
    {
      phase: "planning" as const,
      version: 1,
      responses: [
        {
          steps: [
            {
              id: "research",
              agentId: RESEARCHER_ID,
              objective: "Research",
              completionCriteria: "Return evidence",
              dependsOn: [],
            },
          ],
        },
        { output: "Evidence", summary: "Evidence summary" },
        { decision: "accept", feedback: "Ready", summary: "Accepted" },
        { output: "Final", summary: "Final summary" },
      ],
      expectedRequests: 4,
    },
    {
      phase: "ready" as const,
      version: 2,
      responses: [
        { output: "Evidence", summary: "Evidence summary" },
        { decision: "accept", feedback: "Ready", summary: "Accepted" },
        { output: "Final", summary: "Final summary" },
      ],
      expectedRequests: 3,
    },
    {
      phase: "synthesizing" as const,
      version: 5,
      responses: [{ output: "Final", summary: "Final summary" }],
      expectedRequests: 1,
    },
  ])(
    "recovers a persisted $phase run",
    async ({ phase, version, responses, expectedRequests }) => {
      const runtime = new FakeRuntime(responses);
      const record = executionRecord();
      record.state = { status: phase, version };
      const store = new InMemoryRunStore(record);
      store.recoveryState = {
        plan: {
          steps: [
            {
              id: "research",
              agentId: RESEARCHER_ID,
              objective: "Research",
              completionCriteria: "Return evidence",
              dependsOn: [],
            },
          ],
        },
        steps:
          phase === "synthesizing"
            ? [
                {
                  id: "research",
                  status: "completed",
                  output: "Durable evidence",
                  summary: "Durable evidence summary",
                },
              ]
            : [{ id: "research", status: "pending", output: null }],
      };

      await executeClaimedRun(
        { runtime, store, memory: emptyMemory, audits: emptyAudits },
        {
          id: `70000000-0000-4000-8000-00000000000${version}`,
          ownerId: OWNER_ID,
          runId: RUN_ID,
          stepId: null,
          idempotencyKey: `run:${RUN_ID}:${phase}`,
          attemptCount: 2,
          leaseOwner: "worker-recovery",
          leaseToken: `90000000-0000-4000-8000-00000000000${version}`,
          executionId: `a0000000-0000-4000-8000-00000000000${version}`,
          leaseExpiresAt: "2026-08-17T01:01:00.000Z",
          leaseRemainingMs: 60_000,
          payload: {},
        },
      );

      expect(runtime.requestCount).toBe(expectedRequests);
      expect(store.run.state.status).toBe("completed");
      expect(store.finalOutput).toBe("Final");
    },
  );

  it("reuses durable completed steps after an expired lease restarts a running run", async () => {
    const runtime = new FakeRuntime([
      { output: "Review result", summary: "Review result summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Final answer", summary: "Final answer summary" },
    ]);
    const record = executionRecord();
    record.state = { status: "running", version: 4 };
    const store = new InMemoryRunStore(record);
    store.outputs.set("research", "Research result");
    store.recoveryState = {
      plan: {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research the evidence",
            completionCriteria: "Return relevant evidence",
            dependsOn: [],
          },
          {
            id: "review",
            agentId: COORDINATOR_ID,
            objective: "Review the research",
            completionCriteria: "Identify weaknesses",
            dependsOn: ["research"],
          },
        ],
      },
      steps: [
        {
          id: "research",
          status: "completed",
          output: "Research result",
          summary: "Research result summary",
        },
        { id: "review", status: "running", output: "Partial review" },
      ],
    };
    const queueItem: QueueItem = {
      id: "70000000-0000-4000-8000-000000000004",
      ownerId: OWNER_ID,
      runId: RUN_ID,
      stepId: null,
      idempotencyKey: `run:${RUN_ID}:recovery`,
      attemptCount: 2,
      leaseOwner: "worker-b",
      leaseToken: "90000000-0000-4000-8000-000000000004",
      executionId: "a0000000-0000-4000-8000-000000000004",
      leaseExpiresAt: "2026-08-17T01:01:00.000Z",
      leaseRemainingMs: 60_000,
      payload: {},
    };

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      queueItem,
    );

    expect(runtime.requestCount).toBe(3);
    expect(store.outputs).toEqual(
      new Map([
        ["research", "Research result"],
        ["review", "Review result"],
      ]),
    );
    expect(store.events).toEqual([
      "step_started",
      "step_completed",
      "synthesis_started",
      "run_completed",
    ]);
    expect(store.run.state).toEqual({ status: "completed", version: 6 });
  });

  it("plans, delegates sequentially, synthesizes, and ignores redelivery", async () => {
    const runtime = new FakeRuntime([
      {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research the evidence",
            completionCriteria: "Return relevant evidence",
            dependsOn: [],
          },
          {
            id: "review",
            agentId: COORDINATOR_ID,
            objective: "Review the research",
            completionCriteria: "Identify weaknesses",
            dependsOn: ["research"],
          },
        ],
      },
      { output: "Research result", summary: "Research result summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Review result", summary: "Review result summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Final answer", summary: "Final answer summary" },
    ]);
    const store = new InMemoryRunStore(executionRecord());
    const queueItem: QueueItem = {
      id: "70000000-0000-4000-8000-000000000001",
      ownerId: OWNER_ID,
      runId: RUN_ID,
      stepId: null,
      idempotencyKey: `run:${RUN_ID}:execute`,
      attemptCount: 1,
      leaseOwner: "worker-a",
      leaseToken: "90000000-0000-4000-8000-000000000001",
      executionId: "a0000000-0000-4000-8000-000000000001",
      leaseExpiresAt: "2026-08-17T01:00:00.000Z",
      leaseRemainingMs: 60_000,
      payload: {},
    };

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      queueItem,
    );
    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      queueItem,
    );

    expect(store.run.state).toEqual({ status: "completed", version: 5 });
    expect(store.events).toEqual([
      "planning_started",
      "plan_created",
      "plan_ready",
      "run_started",
      "step_started",
      "step_completed",
      "step_started",
      "step_completed",
      "synthesis_started",
      "run_completed",
    ]);
    expect(store.outputs).toEqual(
      new Map([
        ["research", "Research result"],
        ["review", "Review result"],
      ]),
    );
    expect(runtime.requestCount).toBe(6);
    expect(store.finalOutput).toBe("Final answer");
  });

  it("pauses at a safe boundary before member execution", async () => {
    const runtime = new FakeRuntime([
      {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research the evidence",
            completionCriteria: "Return relevant evidence",
            dependsOn: [],
          },
        ],
      },
    ]);
    const store = new InMemoryRunStore(executionRecord());
    store.controlRequests.push("pause");
    store.controlPollsBeforeRequest = 2;
    const queueItem: QueueItem = {
      id: "70000000-0000-4000-8000-000000000002",
      ownerId: OWNER_ID,
      runId: RUN_ID,
      stepId: null,
      idempotencyKey: `run:${RUN_ID}:pause`,
      attemptCount: 1,
      leaseOwner: "worker-a",
      leaseToken: "90000000-0000-4000-8000-000000000002",
      executionId: "a0000000-0000-4000-8000-000000000002",
      leaseExpiresAt: "2026-08-17T01:00:00.000Z",
      leaseRemainingMs: 60_000,
      payload: {},
    };

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      queueItem,
    );

    expect(store.run.state).toEqual({ status: "paused", version: 3 });
    expect(store.settledQueueItems).toEqual(new Set([queueItem.id]));
    expect(store.outputs.size).toBe(0);
    expect(runtime.requestCount).toBe(1);
  });

  it("cancels at a safe boundary and completes the queue item", async () => {
    const runtime = new FakeRuntime([
      {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research the evidence",
            completionCriteria: "Return relevant evidence",
            dependsOn: [],
          },
        ],
      },
    ]);
    const store = new InMemoryRunStore(executionRecord());
    store.controlRequests.push("cancel");
    store.controlPollsBeforeRequest = 2;
    const queueItem: QueueItem = {
      id: "70000000-0000-4000-8000-000000000003",
      ownerId: OWNER_ID,
      runId: RUN_ID,
      stepId: null,
      idempotencyKey: `run:${RUN_ID}:cancel`,
      attemptCount: 1,
      leaseOwner: "worker-a",
      leaseToken: "90000000-0000-4000-8000-000000000003",
      executionId: "a0000000-0000-4000-8000-000000000003",
      leaseExpiresAt: "2026-08-17T01:00:00.000Z",
      leaseRemainingMs: 60_000,
      payload: {},
    };

    await executeClaimedRun(
      { runtime, store, memory: emptyMemory, audits: emptyAudits },
      queueItem,
    );

    expect(store.run.state).toEqual({ status: "cancelled", version: 3 });
    expect(store.settledQueueItems).toEqual(new Set([queueItem.id]));
    expect(store.outputs.size).toBe(0);
    expect(runtime.requestCount).toBe(1);
  });
  it("settles a pause that races the planning collaboration append", async () => {
    class AppendRaceStore extends InMemoryRunStore {
      override async appendMessage(
        fence: { queueItemId: string; leaseToken: string },
        runId: string,
        message: ExecutionMessage,
      ): Promise<void> {
        if (message.messageKey === "planning") {
          this.run.state = transitionRun(this.run.state, {
            type: "REQUEST_PAUSE",
          });
          throw new RunVersionConflictError();
        }
        await super.appendMessage(fence, runId, message);
      }
    }
    const runtime = new FakeRuntime([
      {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research",
            completionCriteria: "Return evidence",
            dependsOn: [],
          },
        ],
      },
    ]);
    const record = executionRecord();
    const store = new AppendRaceStore(record);
    const queueItem = {
      id: "70000000-0000-4000-8000-000000000096",
      ownerId: OWNER_ID,
      runId: RUN_ID,
      stepId: null,
      idempotencyKey: `run:${RUN_ID}:append-race`,
      attemptCount: 1,
      leaseOwner: "worker-a",
      leaseToken: "90000000-0000-4000-8000-000000000096",
      executionId: "a0000000-0000-4000-8000-000000000096",
      leaseExpiresAt: "2026-08-17T01:01:00.000Z",
      leaseRemainingMs: 60_000,
      payload: {},
    } satisfies QueueItem;

    await expect(
      executeClaimedRun(
        { runtime, store, memory: emptyMemory, audits: emptyAudits },
        queueItem,
      ),
    ).resolves.toBeUndefined();
    expect(record.state.status).toBe("paused");
    expect(store.settledQueueItems).toEqual(new Set([queueItem.id]));
  });

  it("settles a cancel that races atomic step completion", async () => {
    class StepRaceStore extends InMemoryRunStore {
      override async completeStepWithMessage(): Promise<void> {
        this.run.state = transitionRun(this.run.state, {
          type: "REQUEST_CANCEL",
        });
        throw new RunVersionConflictError();
      }
    }
    const runtime = new FakeRuntime([
      { output: "Evidence", summary: "Evidence summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
    ]);
    const record = executionRecord();
    record.state = { status: "running", version: 4 };
    const store = new StepRaceStore(record);
    store.recoveryState = {
      plan: {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research",
            completionCriteria: "Return evidence",
            dependsOn: [],
          },
        ],
      },
      steps: [{ id: "research", status: "pending", output: null }],
    };
    const queueItem = {
      id: "70000000-0000-4000-8000-000000000095",
      ownerId: OWNER_ID,
      runId: RUN_ID,
      stepId: null,
      idempotencyKey: `run:${RUN_ID}:step-race`,
      attemptCount: 1,
      leaseOwner: "worker-a",
      leaseToken: "90000000-0000-4000-8000-000000000095",
      executionId: "a0000000-0000-4000-8000-000000000095",
      leaseExpiresAt: "2026-08-17T01:01:00.000Z",
      leaseRemainingMs: 60_000,
      payload: {},
    } satisfies QueueItem;

    await expect(
      executeClaimedRun(
        { runtime, store, memory: emptyMemory, audits: emptyAudits },
        queueItem,
      ),
    ).resolves.toBeUndefined();
    expect(record.state.status).toBe("cancelled");
    expect(store.settledQueueItems).toEqual(new Set([queueItem.id]));
  });

  it.each(["running", "synthesizing"] as const)(
    "recovers legacy completed output without a message while $phase",
    async (phase) => {
      const legacyOutput = `LEGACY-FULL-${"x".repeat(5_000)}`;
      const runtime = new RecordingFakeRuntime([
        { output: "Final answer", summary: "Final summary" },
      ]);
      const record = executionRecord();
      record.state = {
        status: phase,
        version: phase === "running" ? 4 : 5,
      };
      const store = new InMemoryRunStore(record);
      store.recoveryState = {
        plan: {
          steps: [
            {
              id: "research",
              agentId: RESEARCHER_ID,
              objective: "Research",
              completionCriteria: "Return evidence",
              dependsOn: [],
            },
          ],
        },
        steps: [
          {
            id: "research",
            status: "completed",
            output: legacyOutput,
            summary:
              phase === "synthesizing"
                ? `${legacyOutput.slice(0, 1_999)}…`
                : null,
          },
        ],
        messages: [],
      };

      await executeClaimedRun(
        { runtime, store, memory: emptyMemory, audits: emptyAudits },
        {
          id: `70000000-0000-4000-8000-00000000009${phase === "running" ? "3" : "4"}`,
          ownerId: OWNER_ID,
          runId: RUN_ID,
          stepId: null,
          idempotencyKey: `run:${RUN_ID}:legacy-${phase}`,
          attemptCount: 2,
          leaseOwner: "worker-recovery",
          leaseToken: `90000000-0000-4000-8000-00000000009${phase === "running" ? "3" : "4"}`,
          executionId: `a0000000-0000-4000-8000-00000000009${phase === "running" ? "3" : "4"}`,
          leaseExpiresAt: "2026-08-17T01:01:00.000Z",
          leaseRemainingMs: 60_000,
          payload: {},
        },
      );

      const compatibilityMessage = store.messages.find(
        ({ messageKey }) => messageKey === "step:research:legacy-result",
      );
      expect(compatibilityMessage?.metadata).toMatchObject({
        legacyCompatibility: true,
      });
      expect(compatibilityMessage!.content.length).toBeLessThanOrEqual(2_000);
      expect(runtime.requests[0]!.messages.at(-1)!.content).not.toContain(
        legacyOutput,
      );
      expect(record.state.status).toBe("completed");
    },
  );
});
