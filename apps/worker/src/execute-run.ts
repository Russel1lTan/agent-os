import {
  AgentStepResultSchema,
  CoordinatorPlanSchema,
  CoordinatorReviewSchema,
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
  durablePlan: unknown | null;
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
    steps: Array<{
      id: string;
      durableId: string;
      status: string;
      output: string | null;
      summary: string | null;
    }>;
    messages: ExecutionMessage[];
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
  const terms = queryTerms(run.goal);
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

function directContext(content: string): MemoryContext {
  return {
    content,
    queryTerms: queryTerms(content),
    candidateCount: 0,
    selectedMemoryIds: [],
    rejectionReasons: [],
    memoryTokens: 0,
    taskTokens: estimateMemoryTokens(content),
    durationMs: 0,
  };
}

function messageSummary(content: string): string {
  const normalized = content.trim();
  return normalized.length <= 2_000
    ? normalized
    : `${normalized.slice(0, 1_999)}…`;
}

function collaborationRecipients(
  snapshot: Readonly<RunSnapshot>,
  coordinatorId: string,
): string[] {
  return snapshot.team.members
    .filter((member) => member.agentId !== coordinatorId)
    .toSorted((left, right) => left.position - right.position)
    .map((member) => member.agentId);
}

function planningMessage(
  run: RunExecutionRecord,
  coordinatorId: string,
  plan: ReturnType<typeof validateCoordinatorPlan>,
): ExecutionMessage {
  return {
    messageKey: "planning",
    stepId: null,
    senderKind: "coordinator",
    senderAgentId: coordinatorId,
    recipientAgentIds: collaborationRecipients(run.snapshot, coordinatorId),
    messageType: "planning",
    content: [
      `Plan ready with ${plan.steps.length} steps.`,
      ...plan.steps.map(
        (step) =>
          `- ${step.id}: ${step.objective} (criteria: ${step.completionCriteria})`,
      ),
    ].join("\n"),
    summary: `${plan.steps.length}-step plan ready`,
    metadata: { stepCount: plan.steps.length },
  };
}

function messagesMatch(
  left: ExecutionMessage,
  right: ExecutionMessage,
): boolean {
  return (
    left.messageKey === right.messageKey &&
    left.stepId === right.stepId &&
    left.senderKind === right.senderKind &&
    left.senderAgentId === right.senderAgentId &&
    JSON.stringify(left.recipientAgentIds) ===
      JSON.stringify(right.recipientAgentIds) &&
    left.messageType === right.messageType &&
    left.content === right.content &&
    left.summary === right.summary &&
    JSON.stringify(left.metadata) === JSON.stringify(right.metadata)
  );
}

function durableStepId(
  durableIds: ReadonlyMap<string, string>,
  planStepKey: string,
): string {
  const id = durableIds.get(planStepKey);
  if (id === undefined) {
    throw new Error(`Durable step ${planStepKey} was not found`);
  }
  return id;
}

function durableMessage(
  messages: ReadonlyMap<string, ExecutionMessage>,
  messageKey: string,
  expected: {
    stepId: string;
    senderAgentId: string;
    messageType: ExecutionMessage["messageType"];
  },
): ExecutionMessage | null {
  const message = messages.get(messageKey);
  if (message === undefined) return null;
  if (
    message.stepId !== expected.stepId ||
    message.senderAgentId !== expected.senderAgentId ||
    message.messageType !== expected.messageType
  ) {
    throw new Error(
      `Durable message ${messageKey} does not match its execution phase`,
    );
  }
  return message;
}

function agentResultFromMessage(
  messages: ReadonlyMap<string, ExecutionMessage>,
  messageKey: string,
  stepId: string,
  agentId: string,
  messageType: "result" | "revision",
) {
  const message = durableMessage(messages, messageKey, {
    stepId,
    senderAgentId: agentId,
    messageType,
  });
  return message === null
    ? null
    : {
        value: AgentStepResultSchema.parse({
          output: message.content,
          summary: message.summary,
        }),
        message,
      };
}

function reviewFromMessage(
  messages: ReadonlyMap<string, ExecutionMessage>,
  messageKey: string,
  stepId: string,
  coordinatorId: string,
) {
  const message = durableMessage(messages, messageKey, {
    stepId,
    senderAgentId: coordinatorId,
    messageType: "review",
  });
  return message === null
    ? null
    : CoordinatorReviewSchema.parse({
        decision: message.metadata.decision,
        feedback: message.metadata.feedback,
        summary: message.summary,
      });
}

async function executeClaimedRunUnchecked(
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
  let recoveryState: Awaited<
    ReturnType<ExecuteRunStore["loadRecoveryState"]>
  > | null = null;
  if (
    run.state.status === "ready" ||
    run.state.status === "running" ||
    run.state.status === "synthesizing"
  ) {
    const state = await store.loadRecoveryState(fence);
    recoveryState = state;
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
    if (run.durablePlan === null) {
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
      run.durablePlan = plan;
      await store.appendMessage(
        fence,
        run.id,
        planningMessage(run, coordinator.id, plan),
      );
    } else {
      recoveryState = await store.loadRecoveryState(fence);
      plan = validateCoordinatorPlan(recoveryState.plan, run.snapshot);
      const durablePlan = validateCoordinatorPlan(
        run.durablePlan,
        run.snapshot,
      );
      if (JSON.stringify(plan) !== JSON.stringify(durablePlan)) {
        throw new Error(`Run ${run.id} durable planning state diverged`);
      }
      recovered = recoverExecutionState(plan.steps, recoveryState.steps);
      const expectedPlanningMessage = planningMessage(
        run,
        coordinator.id,
        plan,
      );
      const persistedPlanningMessage = recoveryState.messages.find(
        ({ messageKey }) => messageKey === "planning",
      );
      if (persistedPlanningMessage === undefined) {
        await store.appendMessage(fence, run.id, expectedPlanningMessage);
        recoveryState.messages.push(expectedPlanningMessage);
      } else if (
        !messagesMatch(persistedPlanningMessage, expectedPlanningMessage)
      ) {
        throw new Error(`Run ${run.id} durable planning message diverged`);
      }
    }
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

  recoveryState ??= await store.loadRecoveryState(fence);
  const durableStepIds = new Map(
    recoveryState.steps.map((step) => [step.id, step.durableId]),
  );
  const durableMessages = new Map(
    recoveryState.messages.map((message) => [message.messageKey, message]),
  );
  const completedOutputs =
    recovered?.completedOutputs ?? new Map<string, string>();
  const acceptedSummaries = new Map<string, string>();
  for (const step of recoveryState.steps) {
    if (!completedOutputs.has(step.id)) continue;
    const output = completedOutputs.get(step.id);
    if (output === undefined || output.trim().length === 0) {
      throw new Error(`Completed step ${step.id} is missing durable output`);
    }
    const acceptedMessage = recoveryState.messages.find(
      (message) =>
        message.stepId === step.durableId &&
        (message.messageType === "result" ||
          message.messageType === "revision") &&
        message.content === output,
    );
    const legacyKey = `step:${step.id}:legacy-result`;
    let legacyMessage = durableMessages.get(legacyKey);
    const acceptedSummary =
      step.summary?.trim() ||
      acceptedMessage?.summary.trim() ||
      messageSummary(output);
    let legacyCompatibility =
      legacyMessage?.metadata.legacyCompatibility === true ||
      acceptedMessage === undefined;
    if (acceptedMessage === undefined && legacyMessage === undefined) {
      const planStep = plan.steps.find(({ id }) => id === step.id);
      if (planStep === undefined) {
        throw new Error(`Completed step ${step.id} is not in the durable plan`);
      }
      legacyMessage = {
        messageKey: legacyKey,
        stepId: step.durableId,
        senderKind: "agent",
        senderAgentId: planStep.agentId,
        recipientAgentIds: [coordinator.id],
        messageType: "result",
        content: acceptedSummary,
        summary: acceptedSummary,
        metadata: {
          legacyCompatibility: true,
          outputTruncated: output.trim() !== acceptedSummary,
        },
      };
      await store.appendMessage(fence, run.id, legacyMessage);
      durableMessages.set(legacyKey, legacyMessage);
      legacyCompatibility = true;
    }
    acceptedSummaries.set(step.id, acceptedSummary);
    if (legacyCompatibility) {
      completedOutputs.set(step.id, acceptedSummary);
    }
  }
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
          (dependency) => `${dependency}: ${acceptedSummaries.get(dependency)}`,
        )
        .join("\n");
      const persistedStepId = durableStepId(durableStepIds, step.id);

      assertExecutionActive(signal);
      if (await stopIfRequested(store, run, fence)) return;
      await store.startStep(fence, run.id, step.id, step.agentId);
      await store.appendMessage(fence, run.id, {
        messageKey: `step:${step.id}:delegation`,
        stepId: persistedStepId,
        senderKind: "coordinator",
        senderAgentId: coordinator.id,
        recipientAgentIds: [agent.id],
        messageType: "delegation",
        content: [
          `Objective: ${step.objective}`,
          `Completion criteria: ${step.completionCriteria}`,
          dependenciesText
            ? `Accepted dependency summaries:\n${dependenciesText}`
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
        summary: messageSummary(step.objective),
        metadata: { dependsOn: step.dependsOn },
      });
      const initialKey = `step:${step.id}:result:0`;
      let initialResult = agentResultFromMessage(
        durableMessages,
        initialKey,
        persistedStepId,
        agent.id,
        "result",
      );
      if (initialResult === null) {
        const executionContext = await buildContext(run, memory, {
          agentId: agent.id,
          stepId: step.id,
          beforeGoal: [
            `Objective: ${step.objective}`,
            `Completion criteria: ${step.completionCriteria}`,
            dependenciesText
              ? `Accepted dependency summaries:\n${dependenciesText}`
              : "",
          ],
        });
        assertExecutionActive(signal);
        if (await stopIfRequested(store, run, fence)) return;
        const generated = await runtime.generate({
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
              `step:${step.id}:execution:0`,
              agent.model.model,
              executionContext,
              attempt,
            ),
        });
        assertExecutionActive(signal);
        if (await stopIfRequested(store, run, fence)) return;
        const message: ExecutionMessage = {
          messageKey: initialKey,
          stepId: persistedStepId,
          senderKind: "agent",
          senderAgentId: agent.id,
          recipientAgentIds: [coordinator.id],
          messageType: "result",
          content: generated.value.output,
          summary: generated.value.summary,
          metadata: { attempt: 0 },
        };
        await store.appendMessage(fence, run.id, message);
        durableMessages.set(initialKey, message);
        initialResult = { value: generated.value, message };
      }
      const initialMessage = initialResult.message;
      if (await stopIfRequested(store, run, fence)) return;

      const reviewKey = `step:${step.id}:review`;
      let reviewValue = reviewFromMessage(
        durableMessages,
        reviewKey,
        persistedStepId,
        coordinator.id,
      );
      if (reviewValue === null) {
        const reviewContent = [
          `Objective: ${step.objective}`,
          `Completion criteria: ${step.completionCriteria}`,
          `Candidate output: ${initialResult.value.output}`,
        ].join("\n");
        const reviewContext = directContext(reviewContent);
        const generated = await runtime.generate({
          purpose: "review",
          ...runtimeParameters(run.snapshot, coordinator.id),
          schema: CoordinatorReviewSchema,
          ...(signal === undefined ? {} : { signal }),
          messages: [
            ...instructionStack(run.snapshot, coordinator.id),
            { role: "user", content: reviewContext.content },
          ],
          onAttempt: (attempt) =>
            persistAttempt(
              audits,
              fence,
              run,
              step.id,
              reviewKey,
              coordinator.model.model,
              reviewContext,
              attempt,
            ),
        });
        assertExecutionActive(signal);
        if (await stopIfRequested(store, run, fence)) return;
        const message: ExecutionMessage = {
          messageKey: reviewKey,
          stepId: persistedStepId,
          senderKind: "coordinator",
          senderAgentId: coordinator.id,
          recipientAgentIds: [agent.id],
          messageType: "review",
          content: [
            `Decision: ${generated.value.decision}`,
            `Feedback: ${generated.value.feedback}`,
          ].join("\n"),
          summary: generated.value.summary,
          metadata: {
            decision: generated.value.decision,
            feedback: generated.value.feedback,
          },
        };
        await store.appendMessage(fence, run.id, message);
        durableMessages.set(reviewKey, message);
        reviewValue = generated.value;
      }
      const review = { value: reviewValue };
      if (await stopIfRequested(store, run, fence)) return;

      let acceptedResult = initialResult.value;
      let acceptedMessage = initialMessage;
      if (review.value.decision === "revise") {
        const revisionContent = [
          `Objective: ${step.objective}`,
          `Completion criteria: ${step.completionCriteria}`,
          `Previous output: ${initialResult.value.output}`,
          `Review feedback: ${review.value.feedback}`,
        ].join("\n");
        const revisionContext = directContext(revisionContent);
        const revision = await runtime.generate({
          purpose: "execution",
          ...runtimeParameters(run.snapshot, agent.id),
          schema: AgentStepResultSchema,
          ...(signal === undefined ? {} : { signal }),
          messages: [
            ...instructionStack(run.snapshot, agent.id),
            { role: "user", content: revisionContext.content },
          ],
          onAttempt: (attempt) =>
            persistAttempt(
              audits,
              fence,
              run,
              step.id,
              `step:${step.id}:execution:1`,
              agent.model.model,
              revisionContext,
              attempt,
            ),
        });
        assertExecutionActive(signal);
        acceptedResult = revision.value;
        acceptedMessage = {
          messageKey: `step:${step.id}:result:1`,
          stepId: persistedStepId,
          senderKind: "agent",
          senderAgentId: agent.id,
          recipientAgentIds: [coordinator.id],
          messageType: "revision",
          content: revision.value.output,
          summary: revision.value.summary,
          metadata: { attempt: 1 },
        };
        if (await stopIfRequested(store, run, fence)) return;
      }

      await store.completeStepWithMessage(
        fence,
        run.id,
        persistedStepId,
        acceptedResult.output,
        acceptedMessage,
      );
      completedOutputs.set(step.id, acceptedResult.output);
      acceptedSummaries.set(step.id, acceptedResult.summary);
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

  assertExecutionActive(signal);
  if (await stopIfRequested(store, run, fence)) return;
  await store.appendMessage(fence, run.id, {
    messageKey: "synthesis",
    stepId: null,
    senderKind: "coordinator",
    senderAgentId: coordinator.id,
    recipientAgentIds: collaborationRecipients(run.snapshot, coordinator.id),
    messageType: "synthesis",
    content: "Synthesizing the accepted Agent work.",
    summary: "Synthesis started",
    metadata: { stepCount: plan.steps.length },
  });
  const synthesisContext = await buildContext(run, memory, {
    agentId: coordinator.id,
    stepId: null,
    beforeGoal: [
      `Team instructions: ${run.snapshot.team.instructions}`,
      `Accepted summaries:\n${JSON.stringify(Object.fromEntries(acceptedSummaries))}`,
      `Accepted outputs:\n${JSON.stringify(Object.fromEntries(completedOutputs))}`,
    ],
  });
  assertExecutionActive(signal);
  if (await stopIfRequested(store, run, fence)) return;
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
  if (await stopIfRequested(store, run, fence)) return;
  const finalMessage: ExecutionMessage = {
    messageKey: "final",
    stepId: null,
    senderKind: "coordinator",
    senderAgentId: coordinator.id,
    recipientAgentIds: collaborationRecipients(run.snapshot, coordinator.id),
    messageType: "final",
    content: synthesis.value.output,
    summary: messageSummary(synthesis.value.output),
    metadata: {},
  };
  try {
    await store.completeRunWithMessage(
      fence,
      run.id,
      synthesis.value.output,
      finalMessage,
    );
  } catch (error) {
    if (
      error instanceof RunVersionConflictError &&
      (await stopIfRequested(store, run, fence))
    ) {
      return;
    }
    throw error;
  }
  await store.completeQueueItem(fence, queueItem.idempotencyKey);
}

export async function executeClaimedRun(
  dependencies: ExecuteRunDependencies,
  queueItem: QueueItem,
  signal?: AbortSignal,
): Promise<void> {
  try {
    await executeClaimedRunUnchecked(dependencies, queueItem, signal);
  } catch (error) {
    if (error instanceof RunVersionConflictError) {
      const control = await dependencies.store.settleRequestedControl({
        queueItemId: queueItem.id,
        leaseToken: queueItem.leaseToken,
      });
      if (control !== null) return;
    }
    throw error;
  }
}
