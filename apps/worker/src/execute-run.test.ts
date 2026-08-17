import { describe, expect, it } from "vitest";

import {
  createRunSnapshot,
  transitionRun,
  type Agent,
  type RunAction,
  type RunState,
  type Team,
} from "@agent-os/domain";
import { FakeRuntime } from "@agent-os/model-runtime";
import type { QueueItem } from "@agent-os/persistence";

import {
  executeClaimedRun,
  type ExecuteRunStore,
  type RunExecutionRecord,
} from "./execute-run.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const COORDINATOR_ID = "20000000-0000-4000-8000-000000000001";
const RESEARCHER_ID = "20000000-0000-4000-8000-000000000002";
const TEAM_ID = "30000000-0000-4000-8000-000000000001";
const RUN_ID = "60000000-0000-4000-8000-000000000001";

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
    ],
    version: 1,
    archivedAt: null,
  };

  return {
    id: RUN_ID,
    ownerId: OWNER_ID,
    goal: "Explain the evidence and review it.",
    state: { status: "queued", version: 0 },
    inputTokenBudget: 10_000,
    memoryBudgetPercent: 15,
    snapshot: createRunSnapshot({ team, agents, skills: [] }),
  };
}

class InMemoryRunStore implements ExecuteRunStore {
  readonly events: string[] = [];
  readonly outputs = new Map<string, string>();
  readonly completedKeys = new Set<string>();
  readonly pausedQueueItems = new Set<string>();
  readonly controlRequests: Array<"pause" | "cancel"> = [];
  plan: unknown = null;
  finalOutput: string | null = null;
  recoveryState: { plan: unknown; steps: Array<{ id: string; status: string; output: string | null }> } | null = null;

  constructor(readonly run: RunExecutionRecord) {}

  async findRun(runId: string): Promise<RunExecutionRecord | null> {
    return runId === this.run.id ? this.run : null;
  }

  async isIdempotencyComplete(key: string): Promise<boolean> {
    return this.completedKeys.has(key);
  }

  async loadRecoveryState() {
    return this.recoveryState;
  }

  async transition(
    action: RunAction,
    eventType: string,
  ): Promise<RunState> {
    this.run.state = transitionRun(this.run.state, action);
    this.events.push(eventType);
    return this.run.state;
  }

  async savePlan(plan: unknown): Promise<void> {
    this.plan = plan;
    this.events.push("plan_created");
  }

  async startStep(): Promise<void> {
    this.events.push("step_started");
  }

  async completeStep(stepId: string, output: string): Promise<void> {
    this.outputs.set(stepId, output);
    this.events.push("step_completed");
  }

  async saveFinalOutput(output: string): Promise<void> {
    this.finalOutput = output;
  }

  async getRequestedControl(): Promise<"pause" | "cancel" | null> {
    return this.controlRequests.shift() ?? null;
  }

  async pauseQueueItem(queueItemId: string): Promise<void> {
    this.pausedQueueItems.add(queueItemId);
  }

  async completeQueueItem(
    _queueItemId: string,
    idempotencyKey: string,
  ): Promise<void> {
    this.completedKeys.add(idempotencyKey);
  }

  async saveRetrievalLog(): Promise<void> {}

  async saveUsageRecord(): Promise<void> {}
}

const emptyMemory = {
  async listCandidates() { return []; },
  async save<T>(item: T) { return item; },
};

const emptyAudits = {
  async saveAttemptAudit() {},
};

describe("executeClaimedRun", () => {
  it("reuses durable completed steps after an expired lease restarts a running run", async () => {
    const runtime = new FakeRuntime([
      { output: "Review result" },
      { output: "Final answer" },
    ]);
    const record = executionRecord();
    record.state = { status: "running", version: 4 };
    const store = new InMemoryRunStore(record);
    store.outputs.set("research", "Research result");
    store.recoveryState = {
      plan: {
        steps: [
          { id: "research", agentId: RESEARCHER_ID, objective: "Research the evidence", completionCriteria: "Return relevant evidence", dependsOn: [] },
          { id: "review", agentId: COORDINATOR_ID, objective: "Review the research", completionCriteria: "Identify weaknesses", dependsOn: ["research"] },
        ],
      },
      steps: [
        { id: "research", status: "completed", output: "Research result" },
        { id: "review", status: "running", output: "Partial review" },
      ],
    };
    const queueItem: QueueItem = {
      id: "70000000-0000-4000-8000-000000000004", ownerId: OWNER_ID, runId: RUN_ID,
      stepId: null, idempotencyKey: `run:${RUN_ID}:recovery`, attemptCount: 2, leaseOwner: "worker-b",
      leaseExpiresAt: "2026-08-17T01:01:00.000Z", payload: {},
    };

    await executeClaimedRun({ runtime, store, memory: emptyMemory, audits: emptyAudits }, queueItem);

    expect(runtime.requestCount).toBe(2);
    expect(store.outputs).toEqual(new Map([["research", "Research result"], ["review", "Review result"]]));
    expect(store.events).toEqual(["step_started", "step_completed", "synthesis_started", "run_completed"]);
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
      { output: "Research result" },
      { output: "Review result" },
      { output: "Final answer" },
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
      leaseExpiresAt: "2026-08-17T01:00:00.000Z",
      payload: {},
    };

    await executeClaimedRun({ runtime, store, memory: emptyMemory, audits: emptyAudits }, queueItem);
    await executeClaimedRun({ runtime, store, memory: emptyMemory, audits: emptyAudits }, queueItem);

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
    expect(runtime.requestCount).toBe(4);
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
    const queueItem: QueueItem = {
      id: "70000000-0000-4000-8000-000000000002",
      ownerId: OWNER_ID,
      runId: RUN_ID,
      stepId: null,
      idempotencyKey: `run:${RUN_ID}:pause`,
      attemptCount: 1,
      leaseOwner: "worker-a",
      leaseExpiresAt: "2026-08-17T01:00:00.000Z",
      payload: {},
    };

    await executeClaimedRun({ runtime, store, memory: emptyMemory, audits: emptyAudits }, queueItem);

    expect(store.run.state).toEqual({ status: "paused", version: 4 });
    expect(store.pausedQueueItems).toEqual(new Set([queueItem.id]));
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
    const queueItem: QueueItem = {
      id: "70000000-0000-4000-8000-000000000003",
      ownerId: OWNER_ID,
      runId: RUN_ID,
      stepId: null,
      idempotencyKey: `run:${RUN_ID}:cancel`,
      attemptCount: 1,
      leaseOwner: "worker-a",
      leaseExpiresAt: "2026-08-17T01:00:00.000Z",
      payload: {},
    };

    await executeClaimedRun({ runtime, store, memory: emptyMemory, audits: emptyAudits }, queueItem);

    expect(store.run.state).toEqual({ status: "cancelled", version: 4 });
    expect(store.completedKeys).toEqual(new Set([queueItem.idempotencyKey]));
    expect(store.outputs.size).toBe(0);
    expect(runtime.requestCount).toBe(1);
  });
});
