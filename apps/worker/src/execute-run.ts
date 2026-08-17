import {
  AgentStepResultSchema,
  CoordinatorPlanSchema,
  SynthesisResultSchema,
  selectMemories,
  validateCoordinatorPlan,
  type MemoryScopeRef,
  type RunAction,
  type RunSnapshot,
  type RunState,
} from "@agent-os/domain";
import type { ModelRuntime } from "@agent-os/model-runtime";
import type { MemoryRepository, QueueItem } from "@agent-os/persistence";

export type RunExecutionRecord = {
  id: string;
  ownerId: string;
  goal: string;
  state: RunState;
  inputTokenBudget: number;
  memoryBudgetPercent: number;
  snapshot: Readonly<RunSnapshot>;
};

export type RetrievalAudit = {
  ownerId: string;
  runId: string;
  stepId: string | null;
  queryTerms: string[];
  candidateCount: number;
  selectedMemoryIds: string[];
  rejectionReasons: Array<{ id: string; reason: string }>;
  memoryTokens: number;
  taskTokens: number;
  durationMs: number;
};

export type UsageAudit = {
  ownerId: string;
  runId: string;
  stepId: string | null;
  model: string;
  requestClass: "planning" | "execution" | "synthesis";
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
};

export interface ExecuteRunStore {
  findRun(runId: string): Promise<RunExecutionRecord | null>;
  isIdempotencyComplete(key: string): Promise<boolean>;
  transition(action: RunAction, eventType: string): Promise<RunState>;
  savePlan(plan: unknown): Promise<void>;
  startStep(stepId: string, agentId: string): Promise<void>;
  completeStep(stepId: string, output: string): Promise<void>;
  saveFinalOutput(output: string): Promise<void>;
  getRequestedControl(): Promise<"pause" | "cancel" | null>;
  pauseQueueItem(queueItemId: string): Promise<void>;
  completeQueueItem(queueItemId: string, idempotencyKey: string): Promise<void>;
  saveRetrievalLog(log: RetrievalAudit): Promise<void>;
  saveUsageRecord(record: UsageAudit): Promise<void>;
}

export type ExecuteRunDependencies = {
  runtime: ModelRuntime;
  store: ExecuteRunStore;
  memory: MemoryRepository;
};

function agentFor(
  snapshot: Readonly<RunSnapshot>,
  agentId: string,
) {
  const agent = snapshot.agents.find((candidate) => candidate.id === agentId);
  if (!agent) {
    throw new Error(`Snapshot does not contain agent ${agentId}`);
  }
  return agent;
}

function estimateTokens(content: string): number {
  return Math.max(1, content.trim().split(/\s+/).filter(Boolean).length);
}

function queryTerms(content: string): string[] {
  return [...new Set(content
    .toLocaleLowerCase()
    .match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) ?? [])]
    .filter((term) => term.length > 2)
    .slice(0, 24);
}

function allowedScopes(
  snapshot: Readonly<RunSnapshot>,
  agentId: string,
): MemoryScopeRef[] {
  const agent = agentFor(snapshot, agentId);
  return agent.memoryPolicy.allowedScopes.map((scope) => {
    if (scope === "global") return { type: "global" };
    if (scope === "agent") return { type: "agent", id: agent.id };
    return { type: "team", id: snapshot.team.id };
  });
}

function memoryBudgetPercent(
  run: RunExecutionRecord,
  agentId: string,
): number {
  return Math.min(
    agentFor(run.snapshot, agentId).memoryPolicy.budgetPercent,
    run.memoryBudgetPercent,
    run.snapshot.team.memoryBudgetPercent,
  );
}

function memoryBlock(summary: string[]): string {
  return `Selected memory:\n${summary.map((item) => `- ${item}`).join("\n")}`;
}

async function buildContext(
  run: RunExecutionRecord,
  store: ExecuteRunStore,
  memory: MemoryRepository,
  input: {
    agentId: string;
    stepId: string | null;
    beforeGoal: string[];
  },
): Promise<string> {
  const taskContent = input.beforeGoal.filter(Boolean).join("\n");
  const startedAt = Date.now();
  const selection = selectMemories(await memory.listCandidates(run.ownerId), {
    ownerId: run.ownerId,
    allowedScopes: allowedScopes(run.snapshot, input.agentId),
    queryTerms: queryTerms(`${taskContent}\n${run.goal}`),
    plannedInputTokens: run.inputTokenBudget,
    budgetPercent: memoryBudgetPercent(run, input.agentId),
    now: new Date().toISOString(),
  });
  const selectedContext = selection.selected.length === 0
    ? ""
    : memoryBlock(selection.selected.map((item) => item.summary));
  const content = [taskContent, selectedContext, `Goal: ${run.goal}`]
    .filter(Boolean)
    .join("\n");

  await store.saveRetrievalLog({
    ownerId: run.ownerId,
    runId: run.id,
    stepId: input.stepId,
    queryTerms: queryTerms(`${taskContent}\n${run.goal}`),
    candidateCount: selection.candidateCount,
    selectedMemoryIds: selection.selected.map((item) => item.id),
    rejectionReasons: selection.rejected,
    memoryTokens: selection.usedTokens,
    taskTokens: estimateTokens(`${taskContent}\nGoal: ${run.goal}`),
    durationMs: Date.now() - startedAt,
  });
  return content;
}

async function saveUsage(
  store: ExecuteRunStore,
  run: RunExecutionRecord,
  input: Omit<UsageAudit, "ownerId" | "runId">,
): Promise<void> {
  await store.saveUsageRecord({ ownerId: run.ownerId, runId: run.id, ...input });
}

async function stopIfRequested(
  store: ExecuteRunStore,
  queueItem: QueueItem,
): Promise<boolean> {
  const control = await store.getRequestedControl();
  if (control === null) {
    return false;
  }

  if (control === "pause") {
    await store.transition({ type: "REQUEST_PAUSE" }, "pause_requested");
    await store.transition({ type: "PAUSE" }, "run_paused");
    await store.pauseQueueItem(queueItem.id);
    return true;
  }

  await store.transition({ type: "REQUEST_CANCEL" }, "cancel_requested");
  await store.transition({ type: "CANCEL" }, "run_cancelled");
  await store.completeQueueItem(queueItem.id, queueItem.idempotencyKey);
  return true;
}

export async function executeClaimedRun(
  dependencies: ExecuteRunDependencies,
  queueItem: QueueItem,
): Promise<void> {
  const { runtime, store, memory } = dependencies;

  if (await store.isIdempotencyComplete(queueItem.idempotencyKey)) {
    return;
  }

  const run = await store.findRun(queueItem.runId);
  if (!run) {
    throw new Error(`Run ${queueItem.runId} was not found`);
  }

  const coordinator = agentFor(
    run.snapshot,
    run.snapshot.team.coordinatorAgentId,
  );

  await store.transition({ type: "START_PLANNING" }, "planning_started");
  const planningContext = await buildContext(run, store, memory, {
    agentId: coordinator.id,
    stepId: null,
    beforeGoal: [
      `Team: ${JSON.stringify(run.snapshot.team.members)}`,
      `Team instructions: ${run.snapshot.team.instructions}`,
    ],
  });
  const planResult = await runtime.generate({
    purpose: "planning",
    model: coordinator.model.model,
    schema: CoordinatorPlanSchema,
    messages: [
      { role: "system", content: coordinator.systemPrompt },
      { role: "user", content: planningContext },
    ],
  });
  await saveUsage(store, run, {
    stepId: null,
    model: coordinator.model.model,
    requestClass: "planning",
    ...planResult.usage,
  });
  const plan = validateCoordinatorPlan(planResult.value, run.snapshot);
  await store.savePlan(plan);
  await store.transition({ type: "PLAN_READY" }, "plan_ready");
  if (await stopIfRequested(store, queueItem)) {
    return;
  }
  await store.transition({ type: "START_RUNNING" }, "run_started");

  const completedOutputs = new Map<string, string>();
  for (const step of plan.steps) {
    const agent = agentFor(run.snapshot, step.agentId);
    const dependenciesText = step.dependsOn
      .map((dependency) => `${dependency}: ${completedOutputs.get(dependency)}`)
      .join("\n");

    await store.startStep(step.id, step.agentId);
    const executionContext = await buildContext(run, store, memory, {
      agentId: agent.id,
      stepId: step.id,
      beforeGoal: [
        `Objective: ${step.objective}`,
        `Completion criteria: ${step.completionCriteria}`,
        dependenciesText ? `Prior outputs:\n${dependenciesText}` : "",
      ],
    });
    const result = await runtime.generate({
      purpose: "execution",
      model: agent.model.model,
      schema: AgentStepResultSchema,
      messages: [
        { role: "system", content: agent.systemPrompt },
        { role: "user", content: executionContext },
      ],
    });
    await saveUsage(store, run, {
      stepId: step.id,
      model: agent.model.model,
      requestClass: "execution",
      ...result.usage,
    });
    completedOutputs.set(step.id, result.value.output);
    await store.completeStep(step.id, result.value.output);
    if (await stopIfRequested(store, queueItem)) {
      return;
    }
  }

  await store.transition(
    { type: "START_SYNTHESIS" },
    "synthesis_started",
  );
  const synthesisContext = await buildContext(run, store, memory, {
    agentId: coordinator.id,
    stepId: null,
    beforeGoal: [
      `Team instructions: ${run.snapshot.team.instructions}`,
      `Prior outputs:\n${JSON.stringify(Object.fromEntries(completedOutputs))}`,
    ],
  });
  const synthesis = await runtime.generate({
    purpose: "synthesis",
    model: coordinator.model.model,
    schema: SynthesisResultSchema,
    messages: [
      { role: "system", content: coordinator.systemPrompt },
      { role: "user", content: synthesisContext },
    ],
  });
  await saveUsage(store, run, {
    stepId: null,
    model: coordinator.model.model,
    requestClass: "synthesis",
    ...synthesis.usage,
  });
  await store.saveFinalOutput(synthesis.value.output);
  await store.transition({ type: "COMPLETE" }, "run_completed");
  await store.completeQueueItem(queueItem.id, queueItem.idempotencyKey);
}
