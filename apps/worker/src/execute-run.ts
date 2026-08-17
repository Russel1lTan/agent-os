import {
  AgentStepResultSchema,
  CoordinatorPlanSchema,
  SynthesisResultSchema,
  estimateMemoryTokens,
  selectMemories,
  validateCoordinatorPlan,
  type MemoryScopeRef,
  type RunAction,
  type RunSnapshot,
  type RunState,
} from "@agent-os/domain";
import type { ModelAttempt, ModelRuntime } from "@agent-os/model-runtime";
import type {
  MemoryRepository,
  QueueItem,
  RetrievalLog,
  RunAuditRepository,
  UsageRecord,
} from "@agent-os/persistence";

import { recoverExecutionState } from "./recovery.js";

export type RunExecutionRecord = {
  id: string;
  ownerId: string;
  goal: string;
  state: RunState;
  inputTokenBudget: number;
  memoryBudgetPercent: number;
  snapshot: Readonly<RunSnapshot>;
};

export type RetrievalAudit = RetrievalLog;
export type UsageAudit = UsageRecord;

export interface ExecuteRunStore {
  findRun(runId: string): Promise<RunExecutionRecord | null>;
  isIdempotencyComplete(key: string): Promise<boolean>;
  loadRecoveryState?(): Promise<{
    plan: unknown;
    steps: Array<{ id: string; status: string; output: string | null }>;
  } | null>;
  transition(action: RunAction, eventType: string): Promise<RunState>;
  savePlan(plan: unknown): Promise<void>;
  startStep(stepId: string, agentId: string): Promise<void>;
  completeStep(stepId: string, output: string): Promise<void>;
  saveFinalOutput(output: string): Promise<void>;
  getRequestedControl(): Promise<"pause" | "cancel" | null>;
  pauseQueueItem(queueItemId: string): Promise<void>;
  completeQueueItem(queueItemId: string, idempotencyKey: string): Promise<void>;
}

export type ExecuteRunDependencies = {
  runtime: ModelRuntime;
  store: ExecuteRunStore;
  memory: MemoryRepository;
  audits: RunAuditRepository;
};

function agentFor(snapshot: Readonly<RunSnapshot>, agentId: string) {
  const agent = snapshot.agents.find((candidate) => candidate.id === agentId);
  if (!agent) {
    throw new Error(`Snapshot does not contain agent ${agentId}`);
  }
  return agent;
}

function queryTerms(content: string): string[] {
  return [
    ...new Set(
      content.toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) ?? [],
    ),
  ]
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

function memoryBudgetPercent(run: RunExecutionRecord, agentId: string): number {
  return Math.min(
    agentFor(run.snapshot, agentId).memoryPolicy.budgetPercent,
    run.memoryBudgetPercent,
    run.snapshot.team.memoryBudgetPercent,
  );
}

function memoryBlock(summary: string[]): string {
  return `Selected memory:\n${summary.map((item) => `- ${item}`).join("\n")}`;
}

type MemoryContext = {
  content: string;
  queryTerms: string[];
  candidateCount: number;
  selectedMemoryIds: string[];
  rejectionReasons: Array<{ id: string; reason: string }>;
  memoryTokens: number;
  taskTokens: number;
  durationMs: number;
};

function packMemory(
  selected: Awaited<ReturnType<MemoryRepository["listCandidates"]>>,
  budgetTokens: number,
): {
  block: string;
  ids: string[];
  tokens: number;
  rejected: MemoryContext["rejectionReasons"];
} {
  const summaries: string[] = [];
  const ids: string[] = [];
  const rejected: MemoryContext["rejectionReasons"] = [];
  for (const item of selected) {
    const block = memoryBlock([...summaries, item.summary]);
    if (estimateMemoryTokens(block) > budgetTokens) {
      rejected.push({ id: item.id, reason: "budget_exceeded" });
      continue;
    }
    summaries.push(item.summary);
    ids.push(item.id);
  }
  const block = summaries.length === 0 ? "" : memoryBlock(summaries);
  return {
    block,
    ids,
    tokens: block ? estimateMemoryTokens(block) : 0,
    rejected,
  };
}

async function buildContext(
  run: RunExecutionRecord,
  memory: MemoryRepository,
  input: {
    agentId: string;
    stepId: string | null;
    beforeGoal: string[];
  },
): Promise<MemoryContext> {
  const taskContent = input.beforeGoal.filter(Boolean).join("\n");
  const startedAt = Date.now();
  const candidates = await memory.listCandidates(run.ownerId);
  const terms = queryTerms(`${taskContent}\n${run.goal}`);
  const selection = selectMemories(candidates, {
    ownerId: run.ownerId,
    allowedScopes: allowedScopes(run.snapshot, input.agentId),
    queryTerms: terms,
    plannedInputTokens: run.inputTokenBudget,
    budgetPercent: memoryBudgetPercent(run, input.agentId),
    now: new Date().toISOString(),
  });
  const packed = packMemory(selection.selected, selection.budgetTokens);
  const content = [taskContent, packed.block, `Goal: ${run.goal}`]
    .filter(Boolean)
    .join("\n");
  return {
    content,
    queryTerms: terms,
    candidateCount: candidates.length,
    selectedMemoryIds: packed.ids,
    rejectionReasons: [...selection.rejected, ...packed.rejected],
    memoryTokens: packed.tokens,
    taskTokens: estimateMemoryTokens(`${taskContent}\nGoal: ${run.goal}`),
    durationMs: Date.now() - startedAt,
  };
}

async function persistAttempt(
  audits: RunAuditRepository,
  run: RunExecutionRecord,
  stepId: string | null,
  requestKey: string,
  model: string,
  context: MemoryContext,
  attempt: ModelAttempt,
): Promise<void> {
  await audits.saveAttemptAudit({
    retrieval: {
      ownerId: run.ownerId,
      runId: run.id,
      stepId,
      requestKey,
      attemptIndex: attempt.attemptIndex,
      outcome: attempt.outcome,
      queryTerms: context.queryTerms,
      candidateCount: context.candidateCount,
      selectedMemoryIds: context.selectedMemoryIds,
      rejectionReasons: context.rejectionReasons,
      memoryTokens: context.memoryTokens,
      taskTokens: context.taskTokens,
      durationMs: context.durationMs,
    },
    usage: {
      ownerId: run.ownerId,
      runId: run.id,
      stepId,
      requestKey,
      attemptIndex: attempt.attemptIndex,
      outcome: attempt.outcome,
      model,
      requestClass: attempt.requestClass,
      ...attempt.usage,
    },
  });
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
  const { runtime, store, memory, audits } = dependencies;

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

  let plan: ReturnType<typeof validateCoordinatorPlan>;
  let recovered: ReturnType<typeof recoverExecutionState> | null = null;
  if (run.state.status === "running") {
    const state = await store.loadRecoveryState?.();
    if (!state) {
      throw new Error(
        `Running run ${run.id} is missing its durable recovery state`,
      );
    }
    plan = validateCoordinatorPlan(state.plan, run.snapshot);
    recovered = recoverExecutionState(plan.steps, state.steps);
  } else {
    await store.transition({ type: "START_PLANNING" }, "planning_started");
    const planningContext = await buildContext(run, memory, {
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
        { role: "user", content: planningContext.content },
      ],
      onAttempt: (attempt) =>
        persistAttempt(
          audits,
          run,
          null,
          "planning",
          coordinator.model.model,
          planningContext,
          attempt,
        ),
    });
    plan = validateCoordinatorPlan(planResult.value, run.snapshot);
    await store.savePlan(plan);
    await store.transition({ type: "PLAN_READY" }, "plan_ready");
    if (await stopIfRequested(store, queueItem)) {
      return;
    }
    await store.transition({ type: "START_RUNNING" }, "run_started");
  }

  const completedOutputs = new Map<string, string>(recovered?.completedOutputs);
  for (const step of plan.steps) {
    if (completedOutputs.has(step.id)) continue;
    if (recovered && !recovered.canRun(step.id)) {
      throw new Error(
        `Step ${step.id} cannot resume until all completed dependencies have durable output`,
      );
    }
    const agent = agentFor(run.snapshot, step.agentId);
    const dependenciesText = step.dependsOn
      .map((dependency) => `${dependency}: ${completedOutputs.get(dependency)}`)
      .join("\n");

    await store.startStep(step.id, step.agentId);
    const executionContext = await buildContext(run, memory, {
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
        { role: "user", content: executionContext.content },
      ],
      onAttempt: (attempt) =>
        persistAttempt(
          audits,
          run,
          step.id,
          `step:${step.id}:execution`,
          agent.model.model,
          executionContext,
          attempt,
        ),
    });
    completedOutputs.set(step.id, result.value.output);
    await store.completeStep(step.id, result.value.output);
    if (await stopIfRequested(store, queueItem)) {
      return;
    }
  }

  await store.transition({ type: "START_SYNTHESIS" }, "synthesis_started");
  const synthesisContext = await buildContext(run, memory, {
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
      { role: "user", content: synthesisContext.content },
    ],
    onAttempt: (attempt) =>
      persistAttempt(
        audits,
        run,
        null,
        "synthesis",
        coordinator.model.model,
        synthesisContext,
        attempt,
      ),
  });
  await store.saveFinalOutput(synthesis.value.output);
  await store.transition({ type: "COMPLETE" }, "run_completed");
  await store.completeQueueItem(queueItem.id, queueItem.idempotencyKey);
}
