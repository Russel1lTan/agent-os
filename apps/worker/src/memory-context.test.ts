import { describe, expect, it } from "vitest";

import {
  createRunSnapshot,
  type Agent,
  type MemoryItem,
  type RunAction,
  type RunState,
  type Skill,
  type Team,
} from "@agent-os/domain";
import type {
  GenerateRequest,
  GenerateResult,
  ModelRuntime,
} from "@agent-os/model-runtime";
import type { QueueItem } from "@agent-os/persistence";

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
const FIRST_SKILL_ID = "40000000-0000-4000-8000-000000000001";
const SECOND_SKILL_ID = "40000000-0000-4000-8000-000000000002";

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
    skillLinks:
      id === COORDINATOR_ID
        ? [
            { skillId: SECOND_SKILL_ID, position: 1 },
            { skillId: FIRST_SKILL_ID, position: 0 },
          ]
        : [{ skillId: SECOND_SKILL_ID, position: 0 }],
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
  const skills: Skill[] = [
    {
      id: FIRST_SKILL_ID,
      ownerId: OWNER_ID,
      name: "Evidence first",
      description: "Use primary evidence",
      instructions: "Prefer primary sources.",
      tags: ["research"],
      version: 1,
      archivedAt: null,
    },
    {
      id: SECOND_SKILL_ID,
      ownerId: OWNER_ID,
      name: "Concise writing",
      description: "Write concisely",
      instructions: "State the conclusion first.",
      tags: ["writing"],
      version: 1,
      archivedAt: null,
    },
  ];
  const team: Team = {
    id: TEAM_ID,
    ownerId: OWNER_ID,
    name: "Research Team",
    description: "Researches evidence",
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
    goal: "Explain the evidence",
    state: { status: "queued", version: 0 },
    durablePlan: null,
    inputTokenBudget: 1_000,
    memoryBudgetPercent: 20,
    snapshot: createRunSnapshot({ team, agents, skills }),
  };
}

function memory(
  id: string,
  scope: MemoryItem["scope"],
  summary: string,
  tokenEstimate: number,
): MemoryItem {
  return {
    id,
    ownerId: OWNER_ID,
    scope,
    summary,
    tags: summary.toLocaleLowerCase().includes("evidence")
      ? ["evidence"]
      : ["unrelated"],
    sourceRunId: RUN_ID,
    importance: 0.8,
    tokenEstimate,
    createdAt: "2026-08-17T00:00:00.000Z",
    lastAccessedAt: "2026-08-17T00:00:00.000Z",
    archivedAt: null,
    version: 1,
  };
}

class RecordingRuntime implements ModelRuntime {
  readonly requests: GenerateRequest<unknown>[] = [];
  readonly responses: unknown[] = [
    {
      steps: [
        {
          id: "research",
          agentId: RESEARCHER_ID,
          objective: "Research the evidence",
          completionCriteria: "Return evidence",
          dependsOn: [],
        },
      ],
    },
    { output: "Evidence result", summary: "Evidence result summary" },
    { decision: "accept", feedback: "Ready", summary: "Accepted" },
    { output: "Final answer", summary: "Final answer summary" },
  ];

  async generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>> {
    this.requests.push(request as GenerateRequest<unknown>);
    const usage = { inputTokens: 30, cachedInputTokens: 3, outputTokens: 12 };
    await request.onAttempt?.({
      attemptIndex: 0,
      requestClass: request.purpose,
      outcome: "succeeded",
      usage,
    });
    return { value: request.schema.parse(this.responses.shift()) as T, usage };
  }
}

class InMemoryStore implements ExecuteRunStore {
  readonly retrievalLogs: Array<Record<string, unknown>> = [];
  readonly usageRecords: Array<Record<string, unknown>> = [];
  readonly outputs = new Map<string, string>();
  readonly messages: ExecutionMessage[] = [];
  readonly durableStepIds = new Map<string, string>();
  plan: unknown = null;
  finalOutput: string | null = null;

  constructor(readonly run: RunExecutionRecord) {}
  async findRun(runId: string) {
    return runId === this.run.id ? this.run : null;
  }
  async isIdempotencyComplete() {
    return false;
  }
  async loadRecoveryState() {
    if (this.plan === null) throw new Error("No recovery state");
    return {
      plan: this.plan,
      steps: [...this.durableStepIds].map(([id, durableId]) => ({
        id,
        durableId,
        status: this.outputs.has(id) ? "completed" : "pending",
        output: this.outputs.get(id) ?? null,
        summary:
          this.messages
            .toReversed()
            .find(
              (message) =>
                message.stepId === durableId &&
                (message.messageType === "result" ||
                  message.messageType === "revision"),
            )?.summary ?? null,
      })),
      messages: [...this.messages],
    };
  }
  async transition(
    _fence: unknown,
    _runId: string,
    _state: RunState,
    action: RunAction,
    _eventType: string,
  ): Promise<RunState> {
    this.run.state = {
      status:
        action.type === "START_PLANNING"
          ? "planning"
          : action.type === "PLAN_READY"
            ? "ready"
            : action.type === "START_RUNNING"
              ? "running"
              : action.type === "START_SYNTHESIS"
                ? "synthesizing"
                : action.type === "COMPLETE"
                  ? "completed"
                  : this.run.state.status,
      version: this.run.state.version + 1,
    };
    return this.run.state;
  }
  async savePlan(_fence: unknown, _runId: string, plan: unknown) {
    this.plan = plan;
    for (const [index, step] of (
      plan as { steps: Array<{ id: string }> }
    ).steps.entries()) {
      this.durableStepIds.set(
        step.id,
        `80000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      );
    }
  }
  private recordMessage(message: ExecutionMessage): void {
    if (!this.messages.some((item) => item.messageKey === message.messageKey)) {
      this.messages.push(message);
    }
  }
  async appendMessage(
    _fence: unknown,
    _runId: string,
    message: ExecutionMessage,
  ) {
    this.recordMessage(message);
  }
  async completeStepWithMessage(
    fence: unknown,
    runId: string,
    stepId: string,
    output: string,
    message: ExecutionMessage,
  ) {
    const planStepKey = [...this.durableStepIds].find(
      ([, durableId]) => durableId === stepId,
    )?.[0];
    if (planStepKey === undefined) {
      throw new Error(`Unknown durable step ${stepId}`);
    }
    await this.completeStep(fence, runId, planStepKey, output);
    this.recordMessage(message);
  }
  async completeRunWithMessage(
    fence: unknown,
    runId: string,
    output: string,
    message: ExecutionMessage,
  ) {
    await this.saveFinalOutput(fence, runId, output);
    this.recordMessage(message);
    this.run.state = {
      status: "completed",
      version: this.run.state.version + 1,
    };
  }
  async startStep() {}
  async completeStep(
    _fence: unknown,
    _runId: string,
    stepId: string,
    output: string,
  ) {
    this.outputs.set(stepId, output);
  }
  async saveFinalOutput(_fence: unknown, _runId: string, output: string) {
    this.finalOutput = output;
  }
  async settleRequestedControl() {
    return null;
  }
  async completeQueueItem() {}
  async acknowledgeTerminalQueueItem() {}
  async saveRetrievalLog(log: Record<string, unknown>) {
    this.retrievalLogs.push(log);
  }
  async saveUsageRecord(record: Record<string, unknown>) {
    this.usageRecords.push(record);
  }
}

class InMemoryAudits {
  readonly retrievalLogs: Array<Record<string, unknown>> = [];
  readonly usageRecords: Array<Record<string, unknown>> = [];
  async saveAttemptAudit(
    _fence: unknown,
    audit: {
      retrieval: Record<string, unknown>;
      usage: Record<string, unknown>;
    },
  ) {
    this.retrievalLogs.push(audit.retrieval);
    this.usageRecords.push(audit.usage);
  }
}

class RepairingRuntime extends RecordingRuntime {
  override async generate<T>(
    request: GenerateRequest<T>,
  ): Promise<GenerateResult<T>> {
    const requestIndex = this.requests.length;
    this.requests.push(request as GenerateRequest<unknown>);
    if (requestIndex === 0) {
      await request.onAttempt?.({
        attemptIndex: 0,
        requestClass: "planning",
        outcome: "schema_invalid",
        usage: { inputTokens: 11, cachedInputTokens: 1, outputTokens: 2 },
      });
      await request.onAttempt?.({
        attemptIndex: 1,
        requestClass: "repair",
        outcome: "succeeded",
        usage: { inputTokens: 7, cachedInputTokens: 0, outputTokens: 3 },
      });
    } else {
      await request.onAttempt?.({
        attemptIndex: 0,
        requestClass: request.purpose,
        outcome: "succeeded",
        usage: { inputTokens: 5, cachedInputTokens: 0, outputTokens: 2 },
      });
    }
    return {
      value: request.schema.parse(this.responses.shift()) as T,
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    };
  }
}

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

describe("memory execution context", () => {
  it("uses each role's immutable ordered skill stack and model settings", async () => {
    const runtime = new RecordingRuntime();
    const record = executionRecord();

    await executeClaimedRun(
      {
        runtime,
        store: new InMemoryStore(record),
        memory: { listCandidates: async () => [], save: async (item) => item },
        audits: new InMemoryAudits(),
      },
      queueItem,
    );

    expect(runtime.requests[0]).toMatchObject({
      model: "gpt-5",
      temperature: 0.2,
      maxOutputTokens: 2_000,
      messages: [
        { role: "system", content: "Act as Coordinator." },
        {
          role: "system",
          content: "Skill: Evidence first\nPrefer primary sources.",
        },
        {
          role: "system",
          content: "Skill: Concise writing\nState the conclusion first.",
        },
        { role: "user" },
      ],
    });
    expect(runtime.requests[1]?.messages.slice(0, 2)).toEqual([
      { role: "system", content: "Act as Researcher." },
      {
        role: "system",
        content: "Skill: Concise writing\nState the conclusion first.",
      },
    ]);
  });

  it("uses accepted dependency summaries only for downstream collaboration", async () => {
    const runtime = new RecordingRuntime();
    runtime.responses.splice(
      0,
      runtime.responses.length,
      {
        steps: [
          {
            id: "research",
            agentId: RESEARCHER_ID,
            objective: "Research the evidence",
            completionCriteria: "Return evidence",
            dependsOn: [],
          },
          {
            id: "editorial",
            agentId: EDITOR_ID,
            objective: "Edit the answer",
            completionCriteria: "Use accepted evidence",
            dependsOn: ["research"],
          },
        ],
      },
      { output: "Private full evidence", summary: "Safe evidence summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Edited answer", summary: "Edited answer summary" },
      { decision: "accept", feedback: "Ready", summary: "Accepted" },
      { output: "Final answer" },
    );

    await executeClaimedRun(
      {
        runtime,
        store: new InMemoryStore(executionRecord()),
        memory: { listCandidates: async () => [], save: async (item) => item },
        audits: new InMemoryAudits(),
      },
      queueItem,
    );

    const editorRequest = runtime.requests.find(
      (request) =>
        request.purpose === "execution" &&
        request.messages.some(
          (message) =>
            message.role === "system" && message.content === "Act as Editor.",
        ),
    );
    expect(editorRequest?.messages.at(-1)?.content).toContain(
      "Accepted dependency summaries:\nresearch: Safe evidence summary",
    );
    expect(editorRequest?.messages.at(-1)?.content).not.toContain(
      "Private full evidence",
    );
    expect(editorRequest?.messages).not.toContainEqual({
      role: "system",
      content: "Act as Researcher.",
    });
  });

  it("retrieves only allowed memory within the strict 15 percent budget and audits every model request", async () => {
    const runtime = new RecordingRuntime();
    const store = new InMemoryStore(executionRecord());
    const audits = new InMemoryAudits();
    const memories = [
      memory(
        "80000000-0000-4000-8000-000000000001",
        { type: "global" },
        "Evidence source checklist",
        75,
      ),
      memory(
        "80000000-0000-4000-8000-000000000002",
        { type: "team", id: TEAM_ID },
        "Evidence review rubric",
        75,
      ),
      memory(
        "80000000-0000-4000-8000-000000000003",
        { type: "agent", id: RESEARCHER_ID },
        "Evidence research method",
        75,
      ),
      memory(
        "80000000-0000-4000-8000-000000000004",
        { type: "agent", id: "20000000-0000-4000-8000-000000000099" },
        "Evidence from another agent",
        10,
      ),
      memory(
        "80000000-0000-4000-8000-000000000005",
        { type: "global" },
        "Unrelated deployment notes",
        10,
      ),
    ];

    await executeClaimedRun(
      {
        runtime,
        store,
        memory: {
          listCandidates: async () => memories,
          save: async (item) => item,
        },
        audits,
      },
      queueItem,
    );

    expect(audits.retrievalLogs).toHaveLength(4);
    expect(audits.usageRecords).toHaveLength(4);
    expect(
      audits.retrievalLogs.every((log) => Number(log.memoryTokens) <= 150),
    ).toBe(true);
    expect(
      audits.retrievalLogs.every(
        (log) =>
          Number(log.taskTokens) > 0 &&
          Array.isArray(log.queryTerms) &&
          Array.isArray(log.selectedMemoryIds),
      ),
    ).toBe(true);
    expect(audits.retrievalLogs[0]).toMatchObject({
      candidateCount: 5,
      selectedMemoryIds: [
        "80000000-0000-4000-8000-000000000001",
        "80000000-0000-4000-8000-000000000002",
      ],
      rejectionReasons: expect.arrayContaining([
        {
          id: "80000000-0000-4000-8000-000000000004",
          reason: "scope_mismatch",
        },
        { id: "80000000-0000-4000-8000-000000000005", reason: "irrelevant" },
      ]),
    });
    expect(runtime.requests[3]!.messages.at(-1)!.content).toMatch(
      /Team instructions:[\s\S]*Accepted summaries:[\s\S]*Accepted outputs:[\s\S]*Selected memory:[\s\S]*Goal:/,
    );
  });

  it("does not inject irrelevant memory but still persists a zero-selection audit", async () => {
    const runtime = new RecordingRuntime();
    const run = executionRecord();
    run.goal = "Draft a payroll policy";
    const store = new InMemoryStore(run);
    const audits = new InMemoryAudits();
    const irrelevant = memory(
      "80000000-0000-4000-8000-000000000006",
      { type: "global" },
      "Reviewed evidence brief guidance",
      10,
    );

    await executeClaimedRun(
      {
        runtime,
        store,
        memory: {
          listCandidates: async () => [irrelevant],
          save: async (item) => item,
        },
        audits,
      },
      queueItem,
    );

    expect(
      audits.retrievalLogs.every(
        (log) =>
          Array.isArray(log.selectedMemoryIds) &&
          log.selectedMemoryIds.length === 0,
      ),
    ).toBe(true);
    expect(audits.retrievalLogs[0]).toMatchObject({
      candidateCount: 1,
      selectedMemoryIds: [],
      memoryTokens: 0,
      rejectionReasons: [{ id: irrelevant.id, reason: "irrelevant" }],
    });
    expect(runtime.requests[0]!.messages.at(-1)!.content).not.toContain(
      "Selected memory:",
    );
  });

  it("writes one retrieval and usage audit per provider attempt while reusing the selected context for repair", async () => {
    const runtime = new RepairingRuntime();
    const store = new InMemoryStore(executionRecord());
    const audits = new InMemoryAudits();
    const selected = memory(
      "80000000-0000-4000-8000-000000000007",
      { type: "global" },
      "Evidence review checklist",
      10,
    );
    let candidateLoads = 0;

    await executeClaimedRun(
      {
        runtime,
        store,
        memory: {
          listCandidates: async () => {
            candidateLoads += 1;
            return [selected];
          },
          save: async (item) => item,
        },
        audits,
      },
      queueItem,
    );

    expect(audits.retrievalLogs).toHaveLength(5);
    expect(audits.usageRecords).toHaveLength(5);
    expect(audits.usageRecords.map((record) => record.requestClass)).toEqual([
      "planning",
      "repair",
      "execution",
      "review",
      "synthesis",
    ]);
    expect(
      audits.retrievalLogs.map((record) => [
        record.requestKey,
        record.attemptIndex,
        record.outcome,
      ]),
    ).toEqual([
      ["planning", 0, "schema_invalid"],
      ["planning", 1, "succeeded"],
      ["step:research:execution:0", 0, "succeeded"],
      ["step:research:review", 0, "succeeded"],
      ["synthesis", 0, "succeeded"],
    ]);
    expect(candidateLoads).toBe(3);
    expect(audits.retrievalLogs[0]).toMatchObject({
      candidateCount: 1,
      selectedMemoryIds: [selected.id],
    });
    expect(audits.retrievalLogs[1]).toMatchObject({
      candidateCount: 1,
      selectedMemoryIds: [selected.id],
    });
  });

  it("drops legacy under-estimated CJK memory when the serialized block exceeds the hard budget", async () => {
    const runtime = new RecordingRuntime();
    const store = new InMemoryStore(executionRecord());
    const audits = new InMemoryAudits();
    const enormous = memory(
      "80000000-0000-4000-8000-000000000008",
      { type: "global" },
      `Evidence ${"証拠".repeat(100)}`,
      1,
    );

    await executeClaimedRun(
      {
        runtime,
        store,
        memory: {
          listCandidates: async () => [enormous],
          save: async (item) => item,
        },
        audits,
      },
      queueItem,
    );

    expect(audits.retrievalLogs[0]).toMatchObject({
      candidateCount: 1,
      selectedMemoryIds: [],
      rejectionReasons: [{ id: enormous.id, reason: "budget_exceeded" }],
    });
    expect(runtime.requests[0]!.messages.at(-1)!.content).not.toContain(
      "Selected memory:",
    );
  });

  it("persists the retrieval and zero-usage row when the provider attempt fails", async () => {
    const store = new InMemoryStore(executionRecord());
    const audits = new InMemoryAudits();
    const runtime: ModelRuntime = {
      async generate(request) {
        await request.onAttempt?.({
          attemptIndex: 0,
          requestClass: "planning",
          outcome: "provider_error",
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        });
        throw new Error("provider unavailable");
      },
    };

    await expect(
      executeClaimedRun(
        {
          runtime,
          store,
          memory: {
            listCandidates: async () => [],
            save: async (item) => item,
          },
          audits,
        },
        queueItem,
      ),
    ).rejects.toThrow("provider unavailable");

    expect(audits.retrievalLogs).toHaveLength(1);
    expect(audits.usageRecords).toEqual([
      expect.objectContaining({
        requestClass: "planning",
        inputTokens: 0,
        outputTokens: 0,
      }),
    ]);
  });

  it("uses the same attempt identity when a failed planning delivery is retried", async () => {
    const audits = new InMemoryAudits();
    const runtime: ModelRuntime = {
      async generate(request) {
        await request.onAttempt?.({
          attemptIndex: 0,
          requestClass: "planning",
          outcome: "provider_error",
          usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
        });
        throw new Error("temporary provider failure");
      },
    };

    for (let delivery = 0; delivery < 2; delivery += 1) {
      await expect(
        executeClaimedRun(
          {
            runtime,
            store: new InMemoryStore(executionRecord()),
            memory: {
              listCandidates: async () => [],
              save: async (item) => item,
            },
            audits,
          },
          {
            ...queueItem,
            id: `delivery-${delivery}`,
            idempotencyKey: `delivery-${delivery}`,
          },
        ),
      ).rejects.toThrow("temporary provider failure");
    }

    expect(
      audits.retrievalLogs.map((log) => [
        log.runId,
        log.requestKey,
        log.attemptIndex,
        log.outcome,
      ]),
    ).toEqual([
      [RUN_ID, "planning", 0, "provider_error"],
      [RUN_ID, "planning", 0, "provider_error"],
    ]);
  });
});
