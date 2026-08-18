import {
  estimateMemoryTokens,
  IdSchema,
  type MemoryScopeRef,
} from "@agent-os/domain";
import { z } from "zod";

import { isDemoMode } from "./demo-mode";
import { loadRunDetail } from "./run-data";
import { createClient } from "./supabase/server";
import {
  listDemoMemories,
  listDemoRetrievals,
  saveDemoMemory,
} from "./demo-memory-store";

export type SavedMemory = {
  id: string;
  summary: string;
  tags: string[];
  importance: number;
  scope: MemoryScopeRef;
  sourceRunId: string;
  createdAt: string;
};

export type RetrievalAuditItem = {
  runId: string;
  stepId: string | null;
  queryTerms: string[];
  candidateCount: number;
  selectedMemoryIds: string[];
  rejectionReasons: Array<{ id: string; reason: string }>;
  memoryTokens: number;
  taskTokens: number;
  durationMs: number;
  createdAt: string;
};

export type MemoryAudit = {
  memories: SavedMemory[];
  retrievals: RetrievalAuditItem[];
};
export type SaveMemoryPayload = {
  summary: string;
  scope: MemoryScopeRef;
  tags: string[];
  importance: number;
  sourceRunId: string;
};

export function estimateSavedMemoryTokens(summary: string): number {
  return estimateMemoryTokens(summary);
}

const RejectionReasonSchema = z.object({
  id: z.string().min(1),
  reason: z.string().min(1),
});

export function normalizeRejectionReasons(
  value: unknown,
): Array<{ id: string; reason: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => {
    const parsed = RejectionReasonSchema.safeParse(candidate);
    return parsed.success ? [parsed.data] : [];
  });
}

function normalizeStrings(value: unknown): string[] {
  const parsed = z.array(z.string()).safeParse(value);
  return parsed.success ? parsed.data : [];
}

function mapScope(
  type: "global" | "agent" | "team",
  id: string | null,
): MemoryScopeRef {
  if (type === "global") return { type };
  if (!id) throw new Error("Memory scope is invalid");
  return { type, id };
}

function mapMemory(row: Record<string, unknown>): SavedMemory {
  return {
    id: String(row.id),
    summary: String(row.summary),
    tags: (row.tags ?? []) as string[],
    importance: Number(row.importance),
    scope: mapScope(
      row.scope_type as "global" | "agent" | "team",
      typeof row.scope_id === "string" ? row.scope_id : null,
    ),
    sourceRunId: String(row.source_run_id),
    createdAt: String(row.created_at),
  };
}

export async function loadMemoryAudit(ownerId: string): Promise<MemoryAudit> {
  if (isDemoMode()) {
    return {
      memories: listDemoMemories(ownerId),
      retrievals: listDemoRetrievals(ownerId).map((log) => ({
        ...log,
        rejectionReasons: normalizeRejectionReasons(log.rejectionReasons),
      })),
    };
  }
  const client = await createClient();
  const [
    { data: memories, error: memoryError },
    { data: retrievals, error: retrievalError },
  ] = await Promise.all([
    client
      .from("memory_items")
      .select(
        "id, summary, tags, importance, scope_type, scope_id, source_run_id, created_at",
      )
      .eq("owner_id", ownerId)
      .is("archived_at", null)
      .order("created_at", { ascending: false }),
    client
      .from("retrieval_logs")
      .select(
        "run_id, step_id, query_terms, candidate_count, selected_memory_ids, rejection_reasons, memory_tokens, task_tokens, duration_ms, created_at",
      )
      .eq("owner_id", ownerId)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);
  if (memoryError ?? retrievalError)
    throw new Error((memoryError ?? retrievalError)?.message);
  return {
    memories: (memories ?? []).map((memory) =>
      mapMemory(memory as Record<string, unknown>),
    ),
    retrievals: (retrievals ?? []).map((log) => ({
      runId: String(log.run_id),
      stepId: typeof log.step_id === "string" ? log.step_id : null,
      queryTerms: normalizeStrings(log.query_terms),
      candidateCount: Number(log.candidate_count),
      selectedMemoryIds: normalizeStrings(log.selected_memory_ids),
      rejectionReasons: normalizeRejectionReasons(log.rejection_reasons),
      memoryTokens: Number(log.memory_tokens),
      taskTokens: Number(log.task_tokens),
      durationMs: Number(log.duration_ms),
      createdAt: String(log.created_at),
    })),
  };
}

function assertScopeAllowed(
  scope: MemoryScopeRef,
  scopes: Array<MemoryScopeRef>,
) {
  if (
    !scopes.some(
      (candidate) =>
        candidate.type === scope.type &&
        (scope.type === "global" ||
          ("id" in candidate && candidate.id === scope.id)),
    )
  )
    throw new Error("Memory scope is not part of the completed run");
}

export async function saveMemory(
  ownerId: string,
  input: SaveMemoryPayload,
): Promise<SavedMemory> {
  const parsed = z
    .object({
      summary: z.string().trim().min(1).max(20_000),
      scope: z.discriminatedUnion("type", [
        z.object({ type: z.literal("global") }),
        z.object({ type: z.literal("agent"), id: IdSchema }),
        z.object({ type: z.literal("team"), id: IdSchema }),
      ]),
      tags: z.array(z.string().trim().min(1).max(100)).min(1).max(20),
      importance: z.number().min(0).max(1),
      sourceRunId: IdSchema,
    })
    .parse(input);
  const source = await loadRunDetail(ownerId, parsed.sourceRunId);
  if (
    !source ||
    source.status !== "completed" ||
    (!source.finalOutput &&
      !source.steps.some((step) => step.status === "completed" && step.output))
  )
    throw new Error("Memory must come from a completed run output");
  assertScopeAllowed(parsed.scope, source.memoryScopes);

  const saved: SavedMemory = {
    id: `${ownerId}:${crypto.randomUUID()}`,
    summary: parsed.summary,
    tags: parsed.tags,
    importance: parsed.importance,
    scope: parsed.scope,
    sourceRunId: parsed.sourceRunId,
    createdAt: new Date().toISOString(),
  };
  if (isDemoMode()) {
    saveDemoMemory({ ...saved, ownerId });
    return structuredClone(saved);
  }

  const client = await createClient();
  const { data, error } = await client
    .from("memory_items")
    .insert({
      id: saved.id.slice(ownerId.length + 1),
      owner_id: ownerId,
      scope_type: parsed.scope.type,
      scope_id: parsed.scope.type === "global" ? null : parsed.scope.id,
      summary: parsed.summary,
      tags: parsed.tags,
      importance: parsed.importance,
      token_estimate: estimateSavedMemoryTokens(parsed.summary),
      source_run_id: parsed.sourceRunId,
    })
    .select(
      "id, summary, tags, importance, scope_type, scope_id, source_run_id, created_at",
    )
    .single();
  if (error || !data)
    throw new Error(error?.message ?? "Memory could not be saved");
  return mapMemory(data as Record<string, unknown>);
}
