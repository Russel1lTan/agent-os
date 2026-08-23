import {
  createRunSnapshot,
  estimateMemoryTokens,
  IdSchema,
  transitionRun,
  type MemoryItem,
  type RunAction,
  type RunStatus,
  type RunState,
} from "@agent-os/domain";
import { FakeRuntime } from "@agent-os/model-runtime";
import type {
  RetrievalLog,
  UsageRecord as PersistedUsageRecord,
} from "@agent-os/persistence";
import {
  executeClaimedRun,
  type ExecuteRunStore,
  type ExecutionMessage,
  type RunExecutionRecord,
} from "../../../worker/src/execute-run";

import { isDemoMode } from "./demo-mode";
import {
  createAgentDefinitionRepository,
  createSkillDefinitionRepository,
  createTeamDefinitionRepository,
} from "./definition-repositories";
import { createClient } from "./supabase/server";
import type { TimelineEvent, TimelineStep } from "@/features/runs/run-timeline";
import type { CollaborationMessage } from "@/features/runs/collaboration-chat";
import { listDemoMemories, saveDemoRetrieval } from "./demo-memory-store";

export type UsageRecord = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  outcome?: PersistedUsageRecord["outcome"];
};
export type RunDetail = {
  id: string;
  goal: string;
  status: RunStatus;
  version: number;
  inputTokenBudget: number;
  memoryBudgetPercent: number;
  finalOutput: string | null;
  events: TimelineEvent[];
  messages: CollaborationMessage[];
  steps: TimelineStep[];
  usage: UsageRecord[];
  memoryScopes: Array<
    { type: "global" } | { type: "agent" | "team"; id: string }
  >;
};

export type RunHistoryFilters = {
  status?: RunStatus;
  teamId?: string;
};

export type RunHistoryItem = Readonly<{
  id: string;
  goal: string;
  team: Readonly<{ id: string; name: string }>;
  status: RunStatus;
  createdAt: string;
  updatedAt: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
}>;

export type RunHistoryFacets = Readonly<{
  statuses: readonly RunStatus[];
  teams: readonly Readonly<{ id: string; name: string }>[];
}>;

const RUN_STATUSES = new Set<RunStatus>([
  "queued",
  "planning",
  "ready",
  "running",
  "synthesizing",
  "pause_requested",
  "paused",
  "cancel_requested",
  "waiting_for_approval",
  "completed",
  "failed",
  "cancelled",
]);

export function parseRunHistoryFilters(input: {
  status?: unknown;
  team?: unknown;
}): RunHistoryFilters {
  const status =
    typeof input.status === "string" &&
    RUN_STATUSES.has(input.status as RunStatus)
      ? (input.status as RunStatus)
      : undefined;
  const parsedTeamId =
    typeof input.team === "string" ? IdSchema.safeParse(input.team) : null;

  return {
    ...(status ? { status } : {}),
    ...(parsedTeamId?.success ? { teamId: parsedTeamId.data } : {}),
  };
}

export function mapRunHistory(
  rows: Record<string, unknown>[],
): readonly RunHistoryItem[] {
  const history = rows.map((row) => {
    const task = row.tasks as { goal?: string } | { goal?: string }[] | null;
    const snapshot = row.config_snapshot as {
      team?: { id?: string; name?: string };
    } | null;
    const usage = Array.isArray(row.usage_records) ? row.usage_records : [];
    const totals = usage.reduce(
      (total, record) => {
        const item = record as Record<string, unknown>;
        return {
          inputTokens: total.inputTokens + Number(item.input_tokens ?? 0),
          cachedInputTokens:
            total.cachedInputTokens + Number(item.cached_input_tokens ?? 0),
          outputTokens: total.outputTokens + Number(item.output_tokens ?? 0),
        };
      },
      { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    );
    const inputTokens = Number.isFinite(totals.inputTokens)
      ? totals.inputTokens
      : 0;
    const cachedInputTokens = Number.isFinite(totals.cachedInputTokens)
      ? totals.cachedInputTokens
      : 0;
    const outputTokens = Number.isFinite(totals.outputTokens)
      ? totals.outputTokens
      : 0;
    const goal = Array.isArray(task)
      ? String(task[0]?.goal ?? "")
      : String(task?.goal ?? "");
    const team = Object.freeze({
      id: String(snapshot?.team?.id ?? ""),
      name: String(snapshot?.team?.name ?? "Unknown team"),
    });

    return Object.freeze({
      id: String(row.id),
      goal,
      team,
      status: row.status as RunStatus,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      inputTokens,
      cachedInputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    });
  });

  return Object.freeze(
    history
      .toSorted(
        (left, right) =>
          new Date(right.createdAt).getTime() -
          new Date(left.createdAt).getTime(),
      )
      .slice(0, 50),
  );
}
export function mapRunHistoryFacets(
  rows: readonly Record<string, unknown>[],
): RunHistoryFacets {
  const statuses = [
    ...new Set(
      rows
        .map((row) => row.status)
        .filter(
          (status): status is RunStatus =>
            typeof status === "string" && RUN_STATUSES.has(status as RunStatus),
        ),
    ),
  ].toSorted();
  const teams = [
    ...new Map(
      rows.flatMap((row) => {
        const snapshot = row.config_snapshot as {
          team?: { id?: string; name?: string };
        } | null;
        const id = snapshot?.team?.id;
        return typeof id === "string" && id.length > 0
          ? [
              [
                id,
                Object.freeze({
                  id,
                  name: snapshot?.team?.name ?? "Unknown team",
                }),
              ] as const,
            ]
          : [];
      }),
    ).values(),
  ].toSorted((left, right) => left.name.localeCompare(right.name));
  return Object.freeze({
    statuses: Object.freeze(statuses),
    teams: Object.freeze(teams),
  });
}
export type DashboardHealth = {
  runtime: "Fake runtime" | "Server runtime";
  runtimeStatus: HealthStatus;
  runtimeEvidence: string;
  queueStatus: HealthStatus;
  runStatus: HealthStatus;
  staleLeaseCount: number;
  recentFailureCount: number;
  observedRuns: number;
  activeRuns: number;
  completedRuns: number;
  failedRuns: number;
  queuedItems: number;
  usageRequests: number;
};

export type HealthStatus = "healthy" | "degraded" | "unknown";

type DemoRunDetail = RunDetail & {
  ownerId: string;
  teamId: string;
  teamName: string;
  updatedAt: string;
  queueStatus: "queued" | "leased" | "completed" | "dead";
  snapshot: Readonly<ReturnType<typeof createRunSnapshot>>;
};

const DEMO_RUNS_KEY = "__agentOsDemoRuns";
const demoRuns = ((
  globalThis as typeof globalThis & {
    [DEMO_RUNS_KEY]?: Map<string, DemoRunDetail>;
  }
)[DEMO_RUNS_KEY] ??= new Map<string, DemoRunDetail>());

async function snapshotDemoTeam(ownerId: string, teamId: string) {
  const teams = await createTeamDefinitionRepository();
  const agents = await createAgentDefinitionRepository();
  const skills = await createSkillDefinitionRepository();
  const team = await teams.findById(ownerId, teamId);
  if (!team) throw new Error("Selected team was not found");
  const members = await Promise.all(
    team.members.map(async ({ agentId }) => {
      const agent = await agents.findById(ownerId, agentId);
      if (!agent)
        throw new Error(`Selected team member ${agentId} was not found`);
      return agent;
    }),
  );
  const selectedSkills = await Promise.all(
    [
      ...new Set(
        members.flatMap((agent) =>
          agent.skillLinks.map((link) => link.skillId),
        ),
      ),
    ].map(async (skillId) => {
      const skill = await skills.findById(ownerId, skillId);
      if (!skill)
        throw new Error(`Selected agent skill ${skillId} was not found`);
      return skill;
    }),
  );
  return createRunSnapshot({ team, agents: members, skills: selectedSkills });
}
export async function loadRunHistory(
  ownerId: string,
  filters: RunHistoryFilters = {},
): Promise<readonly RunHistoryItem[]> {
  if (isDemoMode()) {
    return mapRunHistory(
      [...demoRuns.values()]
        .filter(
          (run) =>
            run.ownerId === ownerId &&
            (!filters.status || run.status === filters.status) &&
            (!filters.teamId || run.teamId === filters.teamId),
        )
        .map((run) => ({
          id: run.id,
          status: run.status,
          created_at: run.events[0]?.createdAt ?? run.updatedAt,
          updated_at: run.updatedAt,
          config_snapshot: {
            team: { id: run.teamId, name: run.teamName },
          },
          tasks: { goal: run.goal },
          usage_records: run.usage.map((record) => ({
            input_tokens: record.inputTokens,
            cached_input_tokens: record.cachedInputTokens,
            output_tokens: record.outputTokens,
          })),
        })),
    );
  }

  const client = await createClient();
  let query = client
    .from("runs")
    .select(
      "id, status, created_at, updated_at, config_snapshot, tasks!inner(goal), usage_records(input_tokens, cached_input_tokens, output_tokens)",
    )
    .eq("owner_id", ownerId);
  if (filters.status) query = query.eq("status", filters.status);
  if (filters.teamId) {
    query = query.contains("config_snapshot", {
      team: { id: filters.teamId },
    });
  }
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return mapRunHistory((data ?? []) as Record<string, unknown>[]);
}
export async function loadRunHistoryFacets(
  ownerId: string,
): Promise<RunHistoryFacets> {
  if (isDemoMode()) {
    return mapRunHistoryFacets(
      [...demoRuns.values()]
        .filter((run) => run.ownerId === ownerId)
        .map((run) => ({
          status: run.status,
          config_snapshot: {
            team: { id: run.teamId, name: run.teamName },
          },
        })),
    );
  }

  const client = await createClient();
  const { data, error } = await client
    .from("runs")
    .select("status, config_snapshot")
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return mapRunHistoryFacets((data ?? []) as Record<string, unknown>[]);
}
type FrozenAgentSnapshot = Readonly<{
  id: string;
  name: string;
  avatar?: string | null;
}>;

type RunSnapshotView = Readonly<{
  agents?: readonly FrozenAgentSnapshot[];
  team?: Readonly<{ id?: string }>;
}>;

function avatarFor(agent: FrozenAgentSnapshot) {
  if (agent.avatar?.trim()) return agent.avatar;
  return (
    agent.name
      .split(/\s+/)
      .map((part) => part[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "?"
  );
}

export function mapCollaborationMessages(
  rows: readonly Record<string, unknown>[],
  snapshot: RunSnapshotView | null,
): CollaborationMessage[] {
  const agents = new Map(
    (snapshot?.agents ?? []).map((agent) => [agent.id, agent]),
  );
  const identityFor = (id: string) => {
    const agent = agents.get(id);
    return agent
      ? { id: agent.id, name: agent.name, avatar: avatarFor(agent) }
      : { id, name: "Unknown agent", avatar: "?" };
  };

  return rows
    .map((row) => {
      const senderKind =
        row.sender_kind as CollaborationMessage["sender"]["kind"];
      const senderId =
        typeof row.sender_agent_id === "string" ? row.sender_agent_id : null;
      const sender =
        senderKind === "system" || senderId === null
          ? { kind: "system" as const, id: null, name: "System", avatar: "OS" }
          : { kind: senderKind, ...identityFor(senderId) };
      const recipientIds = Array.isArray(row.recipient_agent_ids)
        ? row.recipient_agent_ids.filter(
            (recipient): recipient is string => typeof recipient === "string",
          )
        : [];

      return {
        sequence: Number(row.sequence),
        messageKey: String(row.message_key),
        stepId: typeof row.step_id === "string" ? row.step_id : null,
        sender,
        recipients: recipientIds.map(identityFor),
        messageType: row.message_type as CollaborationMessage["messageType"],
        content: String(row.content),
        summary: String(row.summary),
        metadata:
          row.metadata && typeof row.metadata === "object"
            ? (row.metadata as Record<string, unknown>)
            : {},
        createdAt: String(row.created_at),
      };
    })
    .toSorted((left, right) => left.sequence - right.sequence);
}

export function mapDetail(
  run: Record<string, unknown>,
  events: Record<string, unknown>[],
  steps: Record<string, unknown>[],
  usage: Record<string, unknown>[],
  messages: Record<string, unknown>[] = [],
): RunDetail {
  const task = run.tasks as { goal?: string } | { goal?: string }[] | null;
  const snapshot = run.config_snapshot as {
    agents?: { id: string; name: string }[];
    team?: { id?: string };
  } | null;
  const agents = new Map(
    (snapshot?.agents ?? []).map((agent) => [agent.id, agent.name]),
  );
  return {
    id: String(run.id),
    goal: Array.isArray(task)
      ? String(task[0]?.goal ?? "")
      : String(task?.goal ?? ""),
    status: run.status as RunStatus,
    version: Number(run.version),
    inputTokenBudget: Number(run.input_token_budget),
    memoryBudgetPercent: Number(run.memory_budget_percent),
    finalOutput: typeof run.final_output === "string" ? run.final_output : null,
    events: events.map((event) => ({
      sequence: Number(event.sequence),
      eventType: String(event.event_type),
      createdAt: String(event.created_at),
      payload: (event.payload ?? {}) as Record<string, unknown>,
    })),
    messages: mapCollaborationMessages(
      messages,
      run.config_snapshot as RunSnapshotView | null,
    ),
    steps: steps.map((step) => ({
      id: String(step.id),
      position: Number(step.position),
      objective: String(step.objective),
      status: step.status as TimelineStep["status"],
      output: typeof step.output === "string" ? step.output : null,
      assigneeName: agents.get(String(step.assignee_agent_id)) ?? null,
      attemptCount: Number(step.attempt_count ?? 0),
    })),
    usage: usage.map((record) => ({
      inputTokens: Number(record.input_tokens),
      cachedInputTokens: Number(record.cached_input_tokens),
      outputTokens: Number(record.output_tokens),
      ...(typeof record.outcome === "string"
        ? { outcome: record.outcome as PersistedUsageRecord["outcome"] }
        : {}),
    })),
    memoryScopes: [
      { type: "global" },
      ...(snapshot?.agents ?? []).map((agent) => ({
        type: "agent" as const,
        id: agent.id,
      })),
      ...(snapshot?.team?.id
        ? [{ type: "team" as const, id: snapshot.team.id }]
        : []),
    ],
  };
}
export async function loadRunDetail(
  ownerId: string,
  runId: string,
): Promise<RunDetail | null> {
  if (isDemoMode()) {
    const run = demoRuns.get(runId);
    return run?.ownerId === ownerId ? structuredClone(run) : null;
  }
  const client = await createClient();
  const [
    { data: run, error },
    { data: events, error: eventError },
    { data: steps, error: stepError },
    { data: usage, error: usageError },
    { data: messages, error: messageError },
  ] = await Promise.all([
    client
      .from("runs")
      .select(
        "id, status, version, input_token_budget, memory_budget_percent, final_output, config_snapshot, tasks!inner(goal)",
      )
      .eq("owner_id", ownerId)
      .eq("id", runId)
      .maybeSingle(),
    client
      .from("run_events")
      .select("sequence, event_type, created_at, payload")
      .eq("owner_id", ownerId)
      .eq("run_id", runId)
      .order("sequence"),
    client
      .from("run_steps")
      .select(
        "id, position, objective, status, output, assignee_agent_id, attempt_count",
      )
      .eq("owner_id", ownerId)
      .eq("run_id", runId)
      .order("position"),
    client
      .from("usage_records")
      .select("input_tokens, cached_input_tokens, output_tokens, outcome")
      .eq("owner_id", ownerId)
      .eq("run_id", runId),
    client
      .from("run_messages")
      .select(
        "sequence, message_key, step_id, sender_kind, sender_agent_id, recipient_agent_ids, message_type, content, summary, metadata, created_at",
      )
      .eq("owner_id", ownerId)
      .eq("run_id", runId)
      .order("sequence"),
  ]);
  if (error ?? eventError ?? stepError ?? usageError ?? messageError)
    throw new Error(
      (error ?? eventError ?? stepError ?? usageError ?? messageError)?.message,
    );
  return run
    ? mapDetail(
        run as Record<string, unknown>,
        (events ?? []) as Record<string, unknown>[],
        (steps ?? []) as Record<string, unknown>[],
        (usage ?? []) as Record<string, unknown>[],
        (messages ?? []) as Record<string, unknown>[],
      )
    : null;
}

function nextCursor(current: number, items: readonly { sequence: number }[]) {
  return items.reduce(
    (highest, item) => Math.max(highest, item.sequence),
    current,
  );
}

export async function loadRunActivity(
  ownerId: string,
  runId: string,
  eventCursor: number,
  messageCursor: number,
) {
  if (isDemoMode()) {
    const run = demoRuns.get(runId);
    if (!run || run.ownerId !== ownerId) return null;
    const events = run.events
      .filter((event) => event.sequence > eventCursor)
      .slice(0, 100);
    const messages = run.messages
      .filter((message) => message.sequence > messageCursor)
      .slice(0, 100);
    return {
      events,
      messages,
      eventCursor: nextCursor(eventCursor, events),
      messageCursor: nextCursor(messageCursor, messages),
    };
  }

  const client = await createClient();
  const [
    { data: run, error: runError },
    { data: events, error: eventError },
    { data: messages, error: messageError },
  ] = await Promise.all([
    client
      .from("runs")
      .select("config_snapshot")
      .eq("owner_id", ownerId)
      .eq("id", runId)
      .maybeSingle(),
    client
      .from("run_events")
      .select("sequence, event_type, created_at, payload")
      .eq("owner_id", ownerId)
      .eq("run_id", runId)
      .gt("sequence", eventCursor)
      .order("sequence")
      .limit(100),
    client
      .from("run_messages")
      .select(
        "sequence, message_key, step_id, sender_kind, sender_agent_id, recipient_agent_ids, message_type, content, summary, metadata, created_at",
      )
      .eq("owner_id", ownerId)
      .eq("run_id", runId)
      .gt("sequence", messageCursor)
      .order("sequence")
      .limit(100),
  ]);
  if (runError ?? eventError ?? messageError)
    throw new Error((runError ?? eventError ?? messageError)?.message);
  if (!run) return null;

  const mappedEvents: TimelineEvent[] = (events ?? []).map((event) => ({
    sequence: Number(event.sequence),
    eventType: String(event.event_type),
    createdAt: String(event.created_at),
    payload: (event.payload ?? {}) as Record<string, unknown>,
  }));
  const mappedMessages = mapCollaborationMessages(
    (messages ?? []) as Record<string, unknown>[],
    run.config_snapshot as RunSnapshotView | null,
  );
  return {
    events: mappedEvents,
    messages: mappedMessages,
    eventCursor: nextCursor(eventCursor, mappedEvents),
    messageCursor: nextCursor(messageCursor, mappedMessages),
  };
}

const RECENT_ACTIVITY_MS = 15 * 60 * 1_000;
const RECENT_FAILURE_MS = 60 * 60 * 1_000;

type HealthRun = { status: RunStatus; updatedAt: string };
type HealthQueueItem = {
  status: "queued" | "leased" | "completed" | "dead";
  leaseExpiresAt: string | null;
  updatedAt: string;
};

function isRecent(value: string, now: Date, windowMs: number) {
  const observedAt = new Date(value).getTime();
  return Number.isFinite(observedAt) && observedAt >= now.getTime() - windowMs;
}

export function deriveDashboardHealth(input: {
  runtime: DashboardHealth["runtime"];
  runs: HealthRun[];
  queueItems: HealthQueueItem[];
  usageCreatedAt: string[];
  successfulUsageCreatedAt: string[];
  now?: Date;
}): DashboardHealth {
  const now = input.now ?? new Date();
  const { runs, queueItems } = input;
  const terminal = new Set<RunStatus>(["completed", "failed", "cancelled"]);
  const staleLeaseCount = queueItems.filter(
    (item) =>
      item.status === "leased" &&
      item.leaseExpiresAt !== null &&
      new Date(item.leaseExpiresAt).getTime() <= now.getTime(),
  ).length;
  const recentFailureCount = runs.filter(
    (run) =>
      run.status === "failed" &&
      isRecent(run.updatedAt, now, RECENT_FAILURE_MS),
  ).length;
  const activeWorkerClaim = queueItems.some(
    (item) =>
      item.status === "leased" &&
      item.leaseExpiresAt !== null &&
      new Date(item.leaseExpiresAt).getTime() > now.getTime() &&
      isRecent(item.updatedAt, now, RECENT_ACTIVITY_MS),
  );
  const recentSuccessfulUsage = input.successfulUsageCreatedAt.some(
    (createdAt) => isRecent(createdAt, now, RECENT_ACTIVITY_MS),
  );
  const degraded = staleLeaseCount > 0 || recentFailureCount > 0;
  const workerEvidence = activeWorkerClaim || recentSuccessfulUsage;

  return {
    runtime: input.runtime,
    runtimeStatus: degraded
      ? "degraded"
      : workerEvidence
        ? "healthy"
        : "unknown",
    runtimeEvidence: degraded
      ? `${staleLeaseCount} stale leases · ${recentFailureCount} recent failures`
      : activeWorkerClaim && recentSuccessfulUsage
        ? "Observed an active worker claim and successful model usage"
        : activeWorkerClaim
          ? "Observed an active worker claim"
          : recentSuccessfulUsage
            ? "Observed successful model usage"
            : "No recent worker claim or successful model usage",
    queueStatus:
      staleLeaseCount > 0
        ? "degraded"
        : activeWorkerClaim
          ? "healthy"
          : "unknown",
    runStatus:
      recentFailureCount > 0
        ? "degraded"
        : recentSuccessfulUsage
          ? "healthy"
          : "unknown",
    staleLeaseCount,
    recentFailureCount,
    observedRuns: runs.length,
    activeRuns: runs.filter((run) => !terminal.has(run.status)).length,
    completedRuns: runs.filter((run) => run.status === "completed").length,
    failedRuns: runs.filter((run) => run.status === "failed").length,
    queuedItems: queueItems.filter((item) => item.status === "queued").length,
    usageRequests: input.usageCreatedAt.length,
  };
}

export async function loadDashboardHealth(
  ownerId: string,
): Promise<DashboardHealth> {
  if (isDemoMode()) {
    const runs = [...demoRuns.values()].filter(
      (run) => run.ownerId === ownerId,
    );
    return deriveDashboardHealth({
      runtime: "Fake runtime",
      runs: runs.map((run) => ({
        status: run.status,
        updatedAt: run.updatedAt,
      })),
      queueItems: runs.map((run) => ({
        status: run.queueStatus,
        leaseExpiresAt: null,
        updatedAt: run.updatedAt,
      })),
      usageCreatedAt: runs.flatMap((run) => run.usage.map(() => run.updatedAt)),
      successfulUsageCreatedAt: runs.flatMap((run) =>
        run.usage
          .filter((record) => record.outcome === "succeeded")
          .map(() => run.updatedAt),
      ),
    });
  }
  const client = await createClient();
  const [
    { data: runs, error: runError },
    { data: queueItems, error: queueError },
    { data: usage, error: usageError },
  ] = await Promise.all([
    client.from("runs").select("status, updated_at").eq("owner_id", ownerId),
    client
      .from("queue_items")
      .select("status, lease_expires_at, updated_at")
      .eq("owner_id", ownerId),
    client
      .from("usage_records")
      .select("created_at, outcome")
      .eq("owner_id", ownerId),
  ]);
  if (runError ?? queueError ?? usageError)
    throw new Error((runError ?? queueError ?? usageError)?.message);
  return deriveDashboardHealth({
    runtime: "Server runtime",
    runs: (runs ?? []).map((run) => ({
      status: run.status as RunStatus,
      updatedAt: String(run.updated_at),
    })),
    queueItems: (queueItems ?? []).map((item) => ({
      status: item.status as HealthQueueItem["status"],
      leaseExpiresAt:
        typeof item.lease_expires_at === "string"
          ? item.lease_expires_at
          : null,
      updatedAt: String(item.updated_at),
    })),
    usageCreatedAt: (usage ?? []).map((record) => String(record.created_at)),
    successfulUsageCreatedAt: (usage ?? [])
      .filter((record) => record.outcome === "succeeded")
      .map((record) => String(record.created_at)),
  });
}

export async function submitTaskRun(
  ownerId: string,
  input: {
    teamId: string;
    goal: string;
    inputTokenBudget: number;
    memoryBudgetPercent: number;
  },
) {
  if (isDemoMode()) {
    const snapshot = await snapshotDemoTeam(ownerId, input.teamId);
    const id = crypto.randomUUID();
    const updatedAt = new Date().toISOString();
    demoRuns.set(id, {
      id,
      ownerId,
      teamId: input.teamId,
      teamName: snapshot.team.name,
      goal: input.goal,
      status: "queued",
      version: 0,
      inputTokenBudget: input.inputTokenBudget,
      memoryBudgetPercent: input.memoryBudgetPercent,
      finalOutput: null,
      events: [
        {
          sequence: 1,
          eventType: "task_queued",
          createdAt: updatedAt,
          payload: {},
        },
      ],
      messages: [],
      steps: [],
      usage: [],
      memoryScopes: [
        { type: "global" },
        ...snapshot.agents.map((agent) => ({
          type: "agent" as const,
          id: agent.id,
        })),
        { type: "team", id: snapshot.team.id },
      ],
      snapshot,
      updatedAt,
      queueStatus: "queued",
    });
    return id;
  }
  const client = await createClient();
  const { data, error } = await client.rpc("create_task_run", {
    p_team_id: input.teamId,
    p_goal: input.goal,
    p_input_token_budget: input.inputTokenBudget,
    p_memory_budget_percent: input.memoryBudgetPercent,
  });
  if (error || typeof data !== "string")
    throw new Error(error?.message ?? "Run could not be created");
  return data;
}

export async function controlRun(
  ownerId: string,
  runId: string,
  action: "pause" | "resume" | "cancel",
  version: number,
) {
  if (isDemoMode()) {
    const run = demoRuns.get(runId);
    if (!run || run.ownerId !== ownerId) throw new Error("Run not found");
    if (run.version !== version) return { ok: false, stale: true };
    run.status =
      action === "pause"
        ? "pause_requested"
        : action === "cancel"
          ? "cancel_requested"
          : "queued";
    run.version += 1;
    run.updatedAt = new Date().toISOString();
    return { ok: true, stale: false };
  }
  const client = await createClient();
  const { error } = await client.rpc("control_run", {
    p_run_id: runId,
    p_expected_version: version,
    p_action: action,
  });
  if (error?.code === "40001") return { ok: false, stale: true };
  return error
    ? { ok: false, stale: false, message: error.message }
    : { ok: true, stale: false };
}

export async function completeDemoRun(
  ownerId: string,
  runId: string,
  mode: "normal" | "recovery" = "normal",
) {
  if (!isDemoMode()) throw new Error("Not found");
  const run = demoRuns.get(runId);
  if (!run || run.ownerId !== ownerId) throw new Error("Run not found");
  const snapshot = run.snapshot;
  const coordinator = snapshot.agents.find(
    (agent) => agent.id === snapshot.team.coordinatorAgentId,
  );
  const editor = snapshot.agents.find((agent) => agent.id !== coordinator?.id);
  if (!coordinator || !editor) {
    throw new Error("Demo collaboration requires a coordinator and an editor");
  }
  const recoveryPlan = {
    steps: [
      {
        id: "outline",
        agentId: coordinator.id,
        objective: "Outline the recovery check",
        completionCriteria: "Return an outline",
        dependsOn: [],
      },
      {
        id: "research",
        agentId: coordinator.id,
        objective: "Research the durable evidence",
        completionCriteria: "Return evidence",
        dependsOn: ["outline"],
      },
      {
        id: "review",
        agentId: coordinator.id,
        objective: "Review the recovered evidence",
        completionCriteria: "Review the evidence",
        dependsOn: ["research"],
      },
    ],
  };
  const recoveredOutlineMessage: ExecutionMessage = {
    messageKey: "step:outline:result:0",
    stepId: "outline",
    senderKind: "agent",
    senderAgentId: coordinator.id,
    recipientAgentIds: [coordinator.id],
    messageType: "result",
    content: "Durable outline",
    summary: "Durable outline summary",
    metadata: { attempt: 0 },
  };
  if (mode === "recovery") {
    run.status = "running";
    run.version = 4;
    run.steps = [
      {
        id: "outline",
        position: 0,
        objective: "Outline the recovery check",
        status: "completed",
        output: "Durable outline",
        assigneeName: coordinator.name,
        attemptCount: 1,
      },
      {
        id: "research",
        position: 1,
        objective: "Research the durable evidence",
        status: "running",
        output: "Partial research",
        assigneeName: coordinator.name,
        attemptCount: 1,
      },
      {
        id: "review",
        position: 2,
        objective: "Review the recovered evidence",
        status: "pending",
        output: null,
        assigneeName: coordinator.name,
        attemptCount: 0,
      },
    ];
    run.messages = mapCollaborationMessages(
      [
        {
          sequence: 1,
          message_key: recoveredOutlineMessage.messageKey,
          step_id: recoveredOutlineMessage.stepId,
          sender_kind: recoveredOutlineMessage.senderKind,
          sender_agent_id: recoveredOutlineMessage.senderAgentId,
          recipient_agent_ids: recoveredOutlineMessage.recipientAgentIds,
          message_type: recoveredOutlineMessage.messageType,
          content: recoveredOutlineMessage.content,
          summary: recoveredOutlineMessage.summary,
          metadata: recoveredOutlineMessage.metadata,
          created_at: new Date().toISOString(),
        },
      ],
      { agents: snapshot.agents },
    );
  }
  const record: RunExecutionRecord = {
    id: run.id,
    ownerId: run.ownerId,
    goal: run.goal,
    state: { status: run.status, version: run.version },
    durablePlan: mode === "recovery" ? recoveryPlan : null,
    inputTokenBudget: run.inputTokenBudget,
    memoryBudgetPercent: run.memoryBudgetPercent,
    snapshot,
  };
  const touch = () => {
    run.updatedAt = new Date().toISOString();
  };
  const appendCompletionEvent = (
    eventType: "step_completed" | "run_completed",
    payload: Record<string, unknown>,
  ) => {
    const duplicate = run.events.some(
      (event) =>
        event.eventType === eventType &&
        (eventType === "run_completed" ||
          event.payload.stepId === payload.stepId),
    );
    if (duplicate) return;
    touch();
    run.events.push({
      sequence: (run.events.at(-1)?.sequence ?? 0) + 1,
      eventType,
      createdAt: run.updatedAt,
      payload,
    });
  };
  const messages: ExecutionMessage[] =
    mode === "recovery" ? [recoveredOutlineMessage] : [];
  const recordMessage = (message: ExecutionMessage) => {
    if (!messages.some((item) => item.messageKey === message.messageKey)) {
      messages.push(message);
      const mapped = mapCollaborationMessages(
        [
          {
            sequence: (run.messages.at(-1)?.sequence ?? 0) + 1,
            message_key: message.messageKey,
            step_id: message.stepId,
            sender_kind: message.senderKind,
            sender_agent_id: message.senderAgentId,
            recipient_agent_ids: message.recipientAgentIds,
            message_type: message.messageType,
            content: message.content,
            summary: message.summary,
            metadata: message.metadata,
            created_at: new Date().toISOString(),
          },
        ],
        { agents: record.snapshot.agents },
      )[0];
      if (mapped) run.messages.push(mapped);
    }
  };
  const store: ExecuteRunStore = {
    async findRun(id) {
      return id === run.id ? record : null;
    },
    async isIdempotencyComplete() {
      return false;
    },
    async loadRecoveryState() {
      return {
        plan: record.durablePlan ?? recoveryPlan,
        steps: run.steps.map((step) => ({
          id: step.id,
          durableId: step.id,
          status: step.status,
          output: step.output,
          summary:
            run.messages
              .toSorted((left, right) => right.sequence - left.sequence)
              .find(
                (message) =>
                  message.stepId === step.id &&
                  (message.messageType === "result" ||
                    message.messageType === "revision"),
              )?.summary ?? null,
        })),
        messages,
      };
    },
    async transition(
      _fence,
      _runId,
      state: RunState,
      action: RunAction,
      eventType: string,
    ): Promise<RunState> {
      record.state = transitionRun(state, action);
      run.status = record.state.status;
      run.version = record.state.version;
      touch();
      run.events.push({
        sequence: run.events.length + 1,
        eventType,
        createdAt: run.updatedAt,
        payload: {},
      });
      return record.state;
    },
    async savePlan(_fence, _runId, plan) {
      run.steps = (
        plan as {
          steps: Array<{ id: string; objective: string; agentId: string }>;
        }
      ).steps.map((step, position) => ({
        id: step.id,
        position,
        objective: step.objective,
        status: "pending" as const,
        output: null,
        assigneeName:
          record.snapshot.agents.find((agent) => agent.id === step.agentId)
            ?.name ?? "Unknown agent",
        attemptCount: 0,
      }));
      touch();
    },
    async appendMessage(_fence, _runId, message) {
      recordMessage(message);
    },
    async completeStepWithMessage(_fence, _runId, id, output, message) {
      run.steps = run.steps.map((step) =>
        step.id === id ? { ...step, status: "completed", output } : step,
      );
      recordMessage(message);
      appendCompletionEvent("step_completed", { stepId: id });
    },
    async completeRunWithMessage(_fence, _runId, output, message) {
      run.finalOutput = output;
      recordMessage(message);
      record.state = transitionRun(record.state, { type: "COMPLETE" });
      run.status = record.state.status;
      run.version = record.state.version;
      appendCompletionEvent("run_completed", { status: "completed" });
    },
    async startStep(_fence, _runId, id) {
      run.steps = run.steps.map((step) =>
        step.id === id
          ? {
              ...step,
              status: "running",
              output: null,
              attemptCount: step.attemptCount + 1,
            }
          : step,
      );
      touch();
    },
    async completeStep(_fence, _runId, id, output) {
      run.steps = run.steps.map((step) =>
        step.id === id ? { ...step, status: "completed", output } : step,
      );
      touch();
    },
    async saveFinalOutput(_fence, _runId, output) {
      run.finalOutput = output;
      touch();
    },
    async settleRequestedControl() {
      return null;
    },
    async completeQueueItem() {
      run.queueStatus = "completed";
      touch();
    },
    async acknowledgeTerminalQueueItem(_fence, status) {
      run.queueStatus = status === "failed" ? "dead" : "completed";
      touch();
    },
  };
  const memory = {
    async listCandidates(): Promise<MemoryItem[]> {
      return listDemoMemories(run.ownerId).map((item) => ({
        ...item,
        tokenEstimate: estimateMemoryTokens(item.summary),
        lastAccessedAt: item.createdAt,
        archivedAt: null,
        version: 1,
      }));
    },
    async save<T>(item: T) {
      return item;
    },
  };
  const audits = {
    async saveAttemptAudit(
      _fence: unknown,
      audit: { retrieval: RetrievalLog; usage: PersistedUsageRecord },
    ) {
      touch();
      saveDemoRetrieval({ ...audit.retrieval, createdAt: run.updatedAt });
      run.usage.push(audit.usage);
    },
  };
  const queueItem = {
    id: `${run.id}:demo`,
    ownerId: run.ownerId,
    runId: run.id,
    stepId: null,
    idempotencyKey: `demo:${run.id}`,
    attemptCount: mode === "recovery" ? 2 : 1,
    leaseOwner: "demo",
    leaseToken: crypto.randomUUID(),
    executionId: crypto.randomUUID(),
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    leaseRemainingMs: 60_000,
    payload: {},
  };
  const responses =
    mode === "recovery"
      ? [
          { output: "Fresh research", summary: "Fresh research summary" },
          {
            decision: "accept",
            feedback: "Research is durable.",
            summary: "Research accepted",
          },
          {
            output: "Reviewed research",
            summary: "Reviewed research summary",
          },
          {
            decision: "accept",
            feedback: "Review is complete.",
            summary: "Review accepted",
          },
          { output: "Recovered final answer" },
        ]
      : [
          {
            steps: [
              {
                id: `${run.id}-research`,
                agentId: coordinator.id,
                objective: `Research evidence for: ${run.goal}`,
                completionCriteria:
                  "Return concise evidence and a handoff summary",
                dependsOn: [],
              },
              {
                id: `${run.id}-editorial`,
                agentId: editor.id,
                objective: "Turn the accepted research into an editorial brief",
                completionCriteria:
                  "Return a concise, evidence-led editorial brief",
                dependsOn: [`${run.id}-research`],
              },
            ],
          },
          {
            output: "Initial research notes lack a clear recommendation.",
            summary: "Initial evidence gathered",
          },
          {
            decision: "revise",
            feedback:
              "Add the recommendation and make the evidence actionable.",
            summary: "Research needs an actionable recommendation",
          },
          {
            output:
              "Revised research: evidence supports the recommended product direction.",
            summary: "Evidence and recommendation ready for editorial handoff",
          },
          {
            output:
              "Deterministic editorial brief based on the accepted research.",
            summary: "Editorial brief drafted from accepted research",
          },
          {
            decision: "accept",
            feedback: "The editorial brief is concise and evidence-led.",
            summary: "Editorial brief accepted",
          },
          { output: "Deterministic editorial brief" },
        ];
  await executeClaimedRun(
    { runtime: new FakeRuntime(responses), store, memory, audits },
    queueItem,
  );
}
