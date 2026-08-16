import {
  AgentStepResultSchema,
  CoordinatorPlanSchema,
  SynthesisResultSchema,
  validateCoordinatorPlan,
  type RunAction,
  type RunSnapshot,
  type RunState,
} from "@agent-os/domain";
import type { ModelRuntime } from "@agent-os/model-runtime";
import type { QueueItem } from "@agent-os/persistence";

export type RunExecutionRecord = {
  id: string;
  ownerId: string;
  goal: string;
  state: RunState;
  snapshot: Readonly<RunSnapshot>;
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
}

export type ExecuteRunDependencies = {
  runtime: ModelRuntime;
  store: ExecuteRunStore;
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
  const { runtime, store } = dependencies;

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
  const planResult = await runtime.generate({
    purpose: "planning",
    model: coordinator.model.model,
    schema: CoordinatorPlanSchema,
    messages: [
      { role: "system", content: coordinator.systemPrompt },
      {
        role: "user",
        content: `Goal: ${run.goal}\nTeam: ${JSON.stringify(run.snapshot.team.members)}`,
      },
    ],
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
    const result = await runtime.generate({
      purpose: "execution",
      model: agent.model.model,
      schema: AgentStepResultSchema,
      messages: [
        { role: "system", content: agent.systemPrompt },
        {
          role: "user",
          content: [
            `Goal: ${run.goal}`,
            `Objective: ${step.objective}`,
            `Completion criteria: ${step.completionCriteria}`,
            dependenciesText ? `Prior outputs:\n${dependenciesText}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        },
      ],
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
  const synthesis = await runtime.generate({
    purpose: "synthesis",
    model: coordinator.model.model,
    schema: SynthesisResultSchema,
    messages: [
      { role: "system", content: coordinator.systemPrompt },
      {
        role: "user",
        content: `Goal: ${run.goal}\nOutputs: ${JSON.stringify(Object.fromEntries(completedOutputs))}`,
      },
    ],
  });
  await store.saveFinalOutput(synthesis.value.output);
  await store.transition({ type: "COMPLETE" }, "run_completed");
  await store.completeQueueItem(queueItem.id, queueItem.idempotencyKey);
}
