import { createRunSnapshot, estimateMemoryTokens, transitionRun, type Agent, type MemoryItem, type RunAction, type RunStatus, type RunState, type Team } from "@agent-os/domain";
import { FakeRuntime } from "@agent-os/model-runtime";
import type { RetrievalLog, UsageRecord as PersistedUsageRecord } from "@agent-os/persistence";
import { executeClaimedRun, type ExecuteRunStore, type RunExecutionRecord } from "../../../worker/src/execute-run";

import { isDemoMode } from "./auth";
import { createClient } from "./supabase/server";
import type { TimelineEvent, TimelineStep } from "@/features/runs/run-timeline";
import { listDemoMemories, saveDemoRetrieval } from "./demo-memory-store";

export type UsageRecord = { inputTokens: number; cachedInputTokens: number; outputTokens: number };
export type RunDetail = {
  id: string; goal: string; status: RunStatus; version: number; inputTokenBudget: number; memoryBudgetPercent: number; finalOutput: string | null;
  events: TimelineEvent[]; steps: TimelineStep[]; usage: UsageRecord[]; memoryScopes: Array<{ type: "global" } | { type: "agent" | "team"; id: string }>;
};


export type DashboardHealth = {
  runtime: "Fake runtime" | "Server runtime";
  observedRuns: number;
  activeRuns: number;
  completedRuns: number;
  failedRuns: number;
  queuedItems: number;
  usageRequests: number;
};

type DemoRunDetail = RunDetail & { ownerId: string; teamId: string };

const DEMO_RUNS_KEY = "__agentOsDemoRuns";
const demoRuns = ((globalThis as typeof globalThis & { [DEMO_RUNS_KEY]?: Map<string, DemoRunDetail> })[DEMO_RUNS_KEY] ??= new Map<string, DemoRunDetail>());

export function mapDetail(run: Record<string, unknown>, events: Record<string, unknown>[], steps: Record<string, unknown>[], usage: Record<string, unknown>[]): RunDetail {
  const task = run.tasks as { goal?: string } | { goal?: string }[] | null;
  const snapshot = run.config_snapshot as { agents?: { id: string; name: string }[]; team?: { id?: string } } | null;
  const agents = new Map((snapshot?.agents ?? []).map((agent) => [agent.id, agent.name]));
  return {
    id: String(run.id), goal: Array.isArray(task) ? String(task[0]?.goal ?? "") : String(task?.goal ?? ""), status: run.status as RunStatus, version: Number(run.version), inputTokenBudget: Number(run.input_token_budget), memoryBudgetPercent: Number(run.memory_budget_percent), finalOutput: typeof run.final_output === "string" ? run.final_output : null,
    events: events.map((event) => ({ sequence: Number(event.sequence), eventType: String(event.event_type), createdAt: String(event.created_at), payload: (event.payload ?? {}) as Record<string, unknown> })),
    steps: steps.map((step) => ({ id: String(step.id), position: Number(step.position), objective: String(step.objective), status: step.status as TimelineStep["status"], output: typeof step.output === "string" ? step.output : null, assigneeName: agents.get(String(step.assignee_agent_id)) ?? null, attemptCount: Number(step.attempt_count ?? 0) })),
    usage: usage.map((record) => ({ inputTokens: Number(record.input_tokens), cachedInputTokens: Number(record.cached_input_tokens), outputTokens: Number(record.output_tokens) })),
    memoryScopes: [{ type: "global" }, ...(snapshot?.agents ?? []).map((agent) => ({ type: "agent" as const, id: agent.id })), ...(snapshot?.team?.id ? [{ type: "team" as const, id: snapshot.team.id }] : [])],
  };
}
export async function loadRunDetail(ownerId: string, runId: string): Promise<RunDetail | null> {
  if (isDemoMode()) { const run = demoRuns.get(runId); return run?.ownerId === ownerId ? structuredClone(run) : null; }
  const client = await createClient();
  const [{ data: run, error }, { data: events, error: eventError }, { data: steps, error: stepError }, { data: usage, error: usageError }] = await Promise.all([
    client.from("runs").select("id, status, version, input_token_budget, memory_budget_percent, final_output, config_snapshot, tasks!inner(goal)").eq("owner_id", ownerId).eq("id", runId).maybeSingle(),
    client.from("run_events").select("sequence, event_type, created_at, payload").eq("owner_id", ownerId).eq("run_id", runId).order("sequence"),
    client.from("run_steps").select("id, position, objective, status, output, assignee_agent_id, attempt_count").eq("owner_id", ownerId).eq("run_id", runId).order("position"),
    client.from("usage_records").select("input_tokens, cached_input_tokens, output_tokens").eq("owner_id", ownerId).eq("run_id", runId),
  ]);
  if (error ?? eventError ?? stepError ?? usageError) throw new Error((error ?? eventError ?? stepError ?? usageError)?.message);
  return run ? mapDetail(run as Record<string, unknown>, (events ?? []) as Record<string, unknown>[], (steps ?? []) as Record<string, unknown>[], (usage ?? []) as Record<string, unknown>[]) : null;
}


function healthFromRuns(runs: Array<{ status: RunStatus }>, runtime: DashboardHealth["runtime"], queuedItems: number, usageRequests: number): DashboardHealth {
  const terminal = new Set<RunStatus>(["completed", "failed", "cancelled"]);
  return { runtime, observedRuns: runs.length, activeRuns: runs.filter((run) => !terminal.has(run.status)).length, completedRuns: runs.filter((run) => run.status === "completed").length, failedRuns: runs.filter((run) => run.status === "failed").length, queuedItems, usageRequests };
}

export async function loadDashboardHealth(ownerId: string): Promise<DashboardHealth> {
  if (isDemoMode()) {
    const runs = [...demoRuns.values()].filter((run) => run.ownerId === ownerId);
    return healthFromRuns(runs, "Fake runtime", runs.filter((run) => run.status === "queued").length, runs.reduce((total, run) => total + run.usage.length, 0));
  }
  const client = await createClient();
  const [{ data: runs, error: runError }, { count: queuedItems, error: queueError }, { count: usageRequests, error: usageError }] = await Promise.all([
    client.from("runs").select("status").eq("owner_id", ownerId),
    client.from("queue_items").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("status", "queued"),
    client.from("usage_records").select("id", { count: "exact", head: true }).eq("owner_id", ownerId),
  ]);
  if (runError ?? queueError ?? usageError) throw new Error((runError ?? queueError ?? usageError)?.message);
  return healthFromRuns((runs ?? []) as Array<{ status: RunStatus }>, "Server runtime", queuedItems ?? 0, usageRequests ?? 0);
}

export async function submitTaskRun(ownerId: string, input: { teamId: string; goal: string; inputTokenBudget: number; memoryBudgetPercent: number }) {
  if (isDemoMode()) {
    const id = crypto.randomUUID();
    demoRuns.set(id, { id, ownerId, teamId: input.teamId, goal: input.goal, status: "queued", version: 0, inputTokenBudget: input.inputTokenBudget, memoryBudgetPercent: input.memoryBudgetPercent, finalOutput: null, events: [{ sequence: 1, eventType: "task_queued", createdAt: new Date().toISOString(), payload: {} }], steps: [], usage: [], memoryScopes: [{ type: "global" }, { type: "agent", id: "11111111-1111-4111-8111-111111111111" }, { type: "agent", id: "22222222-2222-4222-8222-222222222222" }, { type: "team", id: "44444444-4444-4444-8444-444444444444" }] });
    return id;
  }
  const client = await createClient();
  const { data, error } = await client.rpc("create_task_run", { p_team_id: input.teamId, p_goal: input.goal, p_input_token_budget: input.inputTokenBudget, p_memory_budget_percent: input.memoryBudgetPercent });
  if (error || typeof data !== "string") throw new Error(error?.message ?? "Run could not be created");
  return data;
}

export async function controlRun(ownerId: string, runId: string, action: "pause" | "resume" | "cancel", version: number) {
  if (isDemoMode()) {
    const run = demoRuns.get(runId); if (!run || run.id !== runId) throw new Error("Run not found");
    if (run.version !== version) return { ok: false, stale: true };
    run.status = action === "pause" ? "pause_requested" : action === "cancel" ? "cancel_requested" : "queued"; run.version += 1;
    return { ok: true, stale: false };
  }
  const client = await createClient();
  const { error } = await client.rpc("control_run", { p_run_id: runId, p_expected_version: version, p_action: action });
  if (error?.code === "40001") return { ok: false, stale: true };
  return error ? { ok: false, stale: false, message: error.message } : { ok: true, stale: false };
}

export async function completeDemoRun(runId: string) {
  if (!isDemoMode() || process.env.NODE_ENV === "production") throw new Error("Not found");
  const run = demoRuns.get(runId); if (!run) throw new Error("Run not found");
  const coordinator: Agent = { id: "11111111-1111-4111-8111-111111111111", ownerId: run.ownerId, name: "Research lead", avatar: "RL", description: "", systemPrompt: "Return concise evidence.", model: { provider: "openai", model: "demo", temperature: 0, maxOutputTokens: 100 }, memoryPolicy: { allowedScopes: ["global", "agent", "team"], budgetPercent: 15 }, skillLinks: [], version: 1, archivedAt: null };
  const team: Team = { id: run.teamId, ownerId: run.ownerId, name: "Briefing desk", description: "", instructions: "Plan then answer.", coordinatorAgentId: coordinator.id, memoryBudgetPercent: 15, members: [{ agentId: coordinator.id, responsibility: "Coordinate", position: 0, canReceiveDelegation: true }], version: 1, archivedAt: null };
  const record: RunExecutionRecord = { id: run.id, ownerId: run.ownerId, goal: run.goal, state: { status: run.status, version: run.version }, inputTokenBudget: run.inputTokenBudget, memoryBudgetPercent: run.memoryBudgetPercent, snapshot: createRunSnapshot({ team, agents: [coordinator], skills: [] }) };
  const store: ExecuteRunStore = {
    async findRun(id) { return id === run.id ? record : null; }, async isIdempotencyComplete() { return false; }, async transition(action: RunAction, eventType: string): Promise<RunState> { record.state = transitionRun(record.state, action); run.status = record.state.status; run.version = record.state.version; run.events.push({ sequence: run.events.length + 1, eventType, createdAt: new Date().toISOString(), payload: {} }); return record.state; }, async savePlan(plan) { const step = (plan as { steps: Array<{ id: string; objective: string }> }).steps[0]!; run.steps = [{ id: step.id, position: 0, objective: step.objective, status: "pending", output: null, assigneeName: coordinator.name, attemptCount: 0 }]; }, async startStep(id) { run.steps = run.steps.map((step) => step.id === id ? { ...step, status: "running" } : step); }, async completeStep(id, output) { run.steps = run.steps.map((step) => step.id === id ? { ...step, status: "completed", output, attemptCount: 1 } : step); }, async saveFinalOutput(output) { run.finalOutput = output; }, async getRequestedControl() { return null; }, async pauseQueueItem() {}, async completeQueueItem() {},
  };
  const memory = { async listCandidates(): Promise<MemoryItem[]> { return listDemoMemories(run.ownerId).map((item) => ({ ...item, tokenEstimate: estimateMemoryTokens(item.summary), lastAccessedAt: item.createdAt, archivedAt: null, version: 1 })); }, async save<T>(item: T) { return item; } };
  const audits = { async saveAttemptAudit(audit: { retrieval: RetrievalLog; usage: PersistedUsageRecord }) { saveDemoRetrieval({ ...audit.retrieval, createdAt: new Date().toISOString() }); run.usage.push(audit.usage); } };
  const queueItem = { id: `${run.id}:demo`, ownerId: run.ownerId, runId: run.id, stepId: null, idempotencyKey: `demo:${run.id}`, attemptCount: 1, leaseOwner: "demo", leaseExpiresAt: new Date().toISOString(), payload: {} };
  await executeClaimedRun({ runtime: new FakeRuntime([{ steps: [{ id: `${run.id}-step`, agentId: coordinator.id, objective: run.goal, completionCriteria: "Return a deterministic brief", dependsOn: [] }] }, { output: "Deterministic brief" }, { output: "Deterministic brief" }]), store, memory, audits }, queueItem);
}
