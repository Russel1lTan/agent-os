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
import type {
  ModelAttempt,
  ModelMessage,
  ModelRuntime,
} from "@agent-os/model-runtime";
import {
  RunVersionConflictError,
  type ExecutionFence,
  type MemoryRepository,
  type QueueItem,
  type RetrievalLog,
  type RunAuditRepository,
  type UsageRecord,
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

export type RunFailureDetails = Readonly<{
  code: string;
  userSummary: string;
  diagnostic: string;
}>;

export type ExecutionMessage = Readonly<{
  messageKey: string;
  stepId: string | null;
  senderKind: "coordinator" | "agent" | "system";
  senderAgentId: string | null;
  recipientAgentIds: string[];
  messageType:
    | "planning"
    | "delegation"
    | "result"
    | "review"
    | "revision"
    | "handoff"
    | "synthesis"
    | "final";
  content: string;
  summary: string;
  metadata: Record<string, unknown>;
}>;

export interface ExecuteRunStore {
  findRun(runId: string): Promise<RunExecutionRecord | null>;
  isIdempotencyComplete(key: string): Promise<boolean>;
  loadRecoveryState(fence: ExecutionFence): Promise<{
    plan: unknown;
    steps: Array<{ id: string; status: string; output: string | null }>;
  }>;
  transition(
    fence: ExecutionFence,
    runId: string,
    state: RunState,
    action: RunAction,
    eventType: string,
    failure?: RunFailureDetails,
  ): Promise<RunState>;
  savePlan(fence: ExecutionFence, runId: string, plan: unknown): Promise<void>;
  appendMessage(
    fence: ExecutionFence,
    runId: string,
    message: ExecutionMessage,
  ): Promise<void>;
  completeStepWithMessage(
    fence: ExecutionFence,
    runId: string,
    stepId: string,
    output: string,
    message: ExecutionMessage,
  ): Promise<void>;
  completeRunWithMessage(
    fence: ExecutionFence,
    runId: string,
    output: string,
    message: ExecutionMessage,
  ): Promise<void>;
  startStep(
    fence: ExecutionFence,
    runId: string,
    stepId: string,
    agentId: string,
  ): Promise<void>;
  completeStep(
    fence: ExecutionFence,
    runId: string,
    stepId: string,
    output: string,
  ): Promise<void>;
  saveFinalOutput(
    fence: ExecutionFence,
    runId: string,
    output: string,
  ): Promise<void>;
  settleRequestedControl(fence: ExecutionFence): Promise<{
    action: "pause" | "cancel";
    state: RunState;
  } | null>;
  completeQueueItem(
    fence: ExecutionFence,
    idempotencyKey: string,
  ): Promise<void>;
  acknowledgeTerminalQueueItem(
    fence: ExecutionFence,
    status: "completed" | "failed" | "cancelled",
  ): Promise<void>;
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

function instructionStack(
  snapshot: Readonly<RunSnapshot>,
  agentId: string,
): ModelMessage[] {
  const agent = agentFor(snapshot, agentId);
  const skills = new Map(snapshot.skills.map((skill) => [skill.id, skill]));
  return [
    { role: "system", content: agent.systemPrompt },
    ...agent.skillLinks
      .toSorted((left, right) => left.position - right.position)
      .map((link) => {
        const skill = skills.get(link.skillId);
        if (!skill) {
          throw new Error(
            `Snapshot does not contain linked skill ${link.skillId}`,
          );
        }
        return {
          role: "system" as const,
          content: `Skill: ${skill.name}\n${skill.instructions}`,
        };
      }),
  ];
}

function runtimeParameters(snapshot: Readonly<RunSnapshot>, agentId: string) {
  const model = agentFor(snapshot, agentId).model;
  return {
    model: model.model,
    temperature: model.temperature,
    maxOutputTokens: model.maxOutputTokens,
  };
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
  fence: ExecutionFence,
  run: RunExecutionRecord,
  stepId: string | null,
  requestKey: string,
  model: string,
  context: MemoryContext,
  attempt: ModelAttempt,
): Promise<void> {
  await audits.saveAttemptAudit(fence, {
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
  run: RunExecutionRecord,
  fence: ExecutionFence,
): Promise<boolean> {
  const control = await store.settleRequestedControl(fence);
  if (control === null) {
    return false;
  }
  run.state = control.state;
  return true;
}

function assertExecutionActive(signal: AbortSignal | undefined): void {
  signal?.throwIfAborted();
}

async function transitionAtSafeBoundary(
  store: ExecuteRunStore,
  run: RunExecutionRecord,
  fence: ExecutionFence,
  action: RunAction,
  eventType: string,
): Promise<boolean> {
  try {
    run.state = await store.transition(
      fence,
      run.id,
      run.state,
      action,
      eventType,
    );
    return false;
  } catch (error) {
    if (
      error instanceof RunVersionConflictError &&
      (await stopIfRequested(store, run, fence))
    ) {
      return true;
    }
    throw error;
  }
}

export async function executeClaimedRun(
  dependencies: ExecuteRunDependencies,
  queueItem: QueueItem,
  signal?: AbortSignal,
): Promise<void> {
  const { runtime, store, memory, audits } = dependencies;
  const fence: ExecutionFence = {
    queueItemId: queueItem.id,
    leaseToken: queueItem.leaseToken,
  };

  assertExecutionActive(signal);
  if (await store.isIdempotencyComplete(queueItem.idempotencyKey)) {
    await store.completeQueueItem(fence, queueItem.idempotencyKey);
    return;
  }

  const run = await store.findRun(queueItem.runId);
  if (!run) {
    throw new Error(`Run ${queueItem.runId} was not found`);
  }

  if (
    run.state.status === "completed" ||
    run.state.status === "failed" ||
    run.state.status === "cancelled"
  ) {
    await store.acknowledgeTerminalQueueItem(fence, run.state.status);
    return;
  }

  if (await stopIfRequested(store, run, fence)) {
    return;
  }

  const coordinator = agentFor(
    run.snapshot,
    run.snapshot.team.coordinatorAgentId,
  );

  let plan: ReturnType<typeof validateCoordinatorPlan>;
  let recovered: ReturnType<typeof recoverExecutionState> | null = null;
  if (
    run.state.status === "ready" ||
    run.state.status === "running" ||
    run.state.status === "synthesizing"
  ) {
    const state = await store.loadRecoveryState(fence);
    plan = validateCoordinatorPlan(state.plan, run.snapshot);
    recovered = recoverExecutionState(plan.steps, state.steps);
    if (
      run.state.status === "synthesizing" &&
      recovered.remainingStepIds.length > 0
    ) {
      throw new Error(
        `Synthesizing run ${run.id} is missing completed durable output`,
      );
    }
    if (run.state.status === "ready") {
      assertExecutionActive(signal);
      if (
        await transitionAtSafeBoundary(
          store,
          run,
          fence,
          { type: "START_RUNNING" },
          "run_started",
        )
      )
        return;
    }
  } else {
    if (run.state.status !== "queued" && run.state.status !== "planning") {
      throw new Error(`Run ${run.id} cannot recover from ${run.state.status}`);
    }
    if (run.state.status === "queued") {
      assertExecutionActive(signal);
      if (
        await transitionAtSafeBoundary(
          store,
          run,
          fence,
          { type: "START_PLANNING" },
          "planning_started",
        )
      )
        return;
    }
    const planningContext = await buildContext(run, memory, {
      agentId: coordinator.id,
      stepId: null,
      beforeGoal: [
        `Team: ${JSON.stringify(run.snapshot.team.members)}`,
        `Team instructions: ${run.snapshot.team.instructions}`,
      ],
    });
    assertExecutionActive(signal);
    if (await stopIfRequested(store, run, fence)) return;
    const planResult = await runtime.generate({
      purpose: "planning",
      ...runtimeParameters(run.snapshot, coordinator.id),
      schema: CoordinatorPlanSchema,
      ...(signal === undefined ? {} : { signal }),
      messages: [
        ...instructionStack(run.snapshot, coordinator.id),
        { role: "user", content: planningContext.content },
      ],
      onAttempt: (attempt) =>
        persistAttempt(
          audits,
          fence,
          run,
          null,
          "planning",
          coordinator.model.model,
          planningContext,
          attempt,
        ),
    });
    assertExecutionActive(signal);
    if (await stopIfRequested(store, run, fence)) return;
    plan = validateCoordinatorPlan(planResult.value, run.snapshot);
    await store.savePlan(fence, run.id, plan);
    assertExecutionActive(signal);
    if (
      await transitionAtSafeBoundary(
        store,
        run,
        fence,
        { type: "PLAN_READY" },
        "plan_ready",
      )
    )
      return;
    if (await stopIfRequested(store, run, fence)) {
      return;
    }
    assertExecutionActive(signal);
    if (
      await transitionAtSafeBoundary(
        store,
        run,
        fence,
        { type: "START_RUNNING" },
        "run_started",
      )
    )
      return;
  }

  const completedOutputs =
    recovered?.completedOutputs ?? new Map<string, string>();
  if (run.state.status === "running") {
    for (const step of plan.steps) {
      if (completedOutputs.has(step.id)) continue;
      if (recovered && !recovered.canRun(step.id)) {
        throw new Error(
          `Step ${step.id} cannot resume until all completed dependencies have durable output`,
        );
      }
      const agent = agentFor(run.snapshot, step.agentId);
      const dependenciesText = step.dependsOn
        .map(
          (dependency) => `${dependency}: ${completedOutputs.get(dependency)}`,
        )
        .join("\n");

      assertExecutionActive(signal);
      if (await stopIfRequested(store, run, fence)) return;
      await store.startStep(fence, run.id, step.id, step.agentId);
      const executionContext = await buildContext(run, memory, {
        agentId: agent.id,
        stepId: step.id,
        beforeGoal: [
          `Objective: ${step.objective}`,
          `Completion criteria: ${step.completionCriteria}`,
          dependenciesText ? `Prior outputs:\n${dependenciesText}` : "",
        ],
      });
      assertExecutionActive(signal);
      if (await stopIfRequested(store, run, fence)) return;
      const result = await runtime.generate({
        purpose: "execution",
        ...runtimeParameters(run.snapshot, agent.id),
        schema: AgentStepResultSchema,
        ...(signal === undefined ? {} : { signal }),
        messages: [
          ...instructionStack(run.snapshot, agent.id),
          { role: "user", content: executionContext.content },
        ],
        onAttempt: (attempt) =>
          persistAttempt(
            audits,
            fence,
            run,
            step.id,
            `step:${step.id}:execution`,
            agent.model.model,
            executionContext,
            attempt,
          ),
      });
      assertExecutionActive(signal);
      if (await stopIfRequested(store, run, fence)) return;
      completedOutputs.set(step.id, result.value.output);
      await store.completeStep(fence, run.id, step.id, result.value.output);
      if (await stopIfRequested(store, run, fence)) {
        return;
      }
    }
    assertExecutionActive(signal);
    if (
      await transitionAtSafeBoundary(
        store,
        run,
        fence,
        { type: "START_SYNTHESIS" },
        "synthesis_started",
      )
    )
      return;
  }

  const synthesisContext = await buildContext(run, memory, {
    agentId: coordinator.id,
    stepId: null,
    beforeGoal: [
      `Team instructions: ${run.snapshot.team.instructions}`,
      `Prior outputs:\n${JSON.stringify(Object.fromEntries(completedOutputs))}`,
    ],
  });
  assertExecutionActive(signal);
  const synthesis = await runtime.generate({
    purpose: "synthesis",
    ...runtimeParameters(run.snapshot, coordinator.id),
    schema: SynthesisResultSchema,
    ...(signal === undefined ? {} : { signal }),
    messages: [
      ...instructionStack(run.snapshot, coordinator.id),
      { role: "user", content: synthesisContext.content },
    ],
    onAttempt: (attempt) =>
      persistAttempt(
        audits,
        fence,
        run,
        null,
        "synthesis",
        coordinator.model.model,
        synthesisContext,
        attempt,
      ),
  });
  assertExecutionActive(signal);
  await store.saveFinalOutput(fence, run.id, synthesis.value.output);
  if (
    await transitionAtSafeBoundary(
      store,
      run,
      fence,
      { type: "COMPLETE" },
      "run_completed",
    )
  )
    return;
  await store.completeQueueItem(fence, queueItem.idempotencyKey);
}
