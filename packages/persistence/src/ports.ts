import type {
  Agent,
  MemoryItem,
  RunSnapshot,
  RunState,
  Skill,
  Team,
} from "@agent-os/domain";

export type PersistedRun = {
  id: string;
  ownerId: string;
  taskId: string;
  state: RunState;
  configSnapshot: Readonly<RunSnapshot>;
  inputTokenBudget: number;
  memoryBudgetPercent: number;
};

export type ExecutionFence = Readonly<{
  queueItemId: string;
  leaseToken: string;
}>;

export type LeaseWindow = Readonly<{
  expiresAt: string;
  remainingMs: number;
}>;

export type QueueItem = {
  id: string;
  ownerId: string;
  runId: string;
  stepId: string | null;
  idempotencyKey: string;
  attemptCount: number;
  leaseOwner: string;
  leaseToken: string;
  executionId: string;
  leaseExpiresAt: string;
  leaseRemainingMs: number;
  payload: Record<string, unknown>;
};

export interface AgentRepository {
  findById(ownerId: string, agentId: string): Promise<Agent | null>;
  listActive(ownerId: string): Promise<Agent[]>;
  save(agent: Agent, expectedVersion: number | null): Promise<Agent>;
  archive(
    ownerId: string,
    agentId: string,
    expectedVersion: number,
  ): Promise<void>;
}

export interface SkillRepository {
  findById(ownerId: string, skillId: string): Promise<Skill | null>;
  listActive(ownerId: string): Promise<Skill[]>;
  save(skill: Skill, expectedVersion: number | null): Promise<Skill>;
  archive(
    ownerId: string,
    skillId: string,
    expectedVersion: number,
  ): Promise<void>;
}

export interface TeamRepository {
  findById(ownerId: string, teamId: string): Promise<Team | null>;
  listActive(ownerId: string): Promise<Team[]>;
  save(team: Team, expectedVersion: number | null): Promise<Team>;
  archive(
    ownerId: string,
    teamId: string,
    expectedVersion: number,
  ): Promise<void>;
}

export interface RunRepository {
  findById(runId: string): Promise<PersistedRun | null>;
}

export interface MemoryRepository {
  listCandidates(ownerId: string): Promise<MemoryItem[]>;
  save(item: MemoryItem): Promise<MemoryItem>;
}

export type RetrievalLog = {
  ownerId: string;
  runId: string;
  stepId: string | null;
  requestKey: string;
  attemptIndex: number;
  outcome: "succeeded" | "schema_invalid" | "policy" | "provider_error";
  queryTerms: string[];
  candidateCount: number;
  selectedMemoryIds: string[];
  rejectionReasons: Array<{ id: string; reason: string }>;
  memoryTokens: number;
  taskTokens: number;
  durationMs: number;
};

export type UsageRecord = {
  ownerId: string;
  runId: string;
  stepId: string | null;
  requestKey: string;
  attemptIndex: number;
  outcome: "succeeded" | "schema_invalid" | "policy" | "provider_error";
  model: string;
  requestClass: "planning" | "execution" | "synthesis" | "repair" | "review";
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
};

export interface RunAuditRepository {
  saveAttemptAudit(
    fence: ExecutionFence,
    audit: { retrieval: RetrievalLog; usage: UsageRecord },
  ): Promise<void>;
}

export interface QueueRepository {
  claim(workerId: string, leaseSeconds: number): Promise<QueueItem | null>;
  renew(
    queueItemId: string,
    leaseToken: string,
    leaseSeconds: number,
    signal?: AbortSignal,
  ): Promise<LeaseWindow>;
  complete(queueItemId: string, leaseToken: string): Promise<void>;
  reschedule(
    queueItemId: string,
    leaseToken: string,
    availableAt: string,
  ): Promise<void>;
  dead(queueItemId: string, leaseToken: string): Promise<void>;
}
