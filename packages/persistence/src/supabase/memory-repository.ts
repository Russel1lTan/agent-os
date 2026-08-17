import type { MemoryItem, MemoryScopeRef } from "@agent-os/domain";

import type { MemoryRepository } from "../ports.js";
import type { SqlExecutor } from "./sql-executor.js";

type MemoryRow = {
  id: string;
  owner_id: string;
  scope_type: "global" | "agent" | "team";
  scope_id: string | null;
  summary: string;
  tags: string[];
  source_run_id: string;
  importance: number | string;
  token_estimate: number;
  created_at: string;
  last_accessed_at: string;
  archived_at: string | null;
  version: number;
};

function mapScope(row: MemoryRow): MemoryScopeRef {
  if (row.scope_type === "global") return { type: "global" };
  if (!row.scope_id) throw new Error(`Memory ${row.id} has no scope id`);
  return { type: row.scope_type, id: row.scope_id };
}

function mapMemory(row: MemoryRow): MemoryItem {
  return {
    id: row.id,
    ownerId: row.owner_id,
    scope: mapScope(row),
    summary: row.summary,
    tags: row.tags,
    sourceRunId: row.source_run_id,
    importance: Number(row.importance),
    tokenEstimate: row.token_estimate,
    createdAt: row.created_at,
    lastAccessedAt: row.last_accessed_at,
    archivedAt: row.archived_at,
    version: row.version,
  };
}

export class SupabaseMemoryRepository implements MemoryRepository {
  constructor(private readonly executor: SqlExecutor) {}

  async listCandidates(ownerId: string): Promise<MemoryItem[]> {
    const rows = await this.executor.query<MemoryRow>(
      `select id, owner_id, scope_type, scope_id, summary, tags, source_run_id,
              importance, token_estimate, created_at, last_accessed_at, archived_at, version
       from public.memory_items
       where owner_id = $1 and archived_at is null
       order by last_accessed_at desc, id`,
      [ownerId],
    );
    return rows.map(mapMemory);
  }

  async save(item: MemoryItem): Promise<MemoryItem> {
    const scopeId = item.scope.type === "global" ? null : item.scope.id;
    const rows = await this.executor.query<MemoryRow>(
      `insert into public.memory_items (
         id, owner_id, scope_type, scope_id, summary, tags, source_run_id,
         importance, token_estimate, version, last_accessed_at, archived_at
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       returning id, owner_id, scope_type, scope_id, summary, tags, source_run_id,
                 importance, token_estimate, created_at, last_accessed_at, archived_at, version`,
      [
        item.id,
        item.ownerId,
        item.scope.type,
        scopeId,
        item.summary,
        item.tags,
        item.sourceRunId,
        item.importance,
        item.tokenEstimate,
        item.version,
        item.lastAccessedAt,
        item.archivedAt,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error("Memory insert returned no row");
    return mapMemory(row);
  }
}
