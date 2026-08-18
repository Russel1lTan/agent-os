import { describe, expect, it } from "vitest";

import { SupabaseMemoryRepository } from "./memory-repository.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const RUN_ID = "60000000-0000-4000-8000-000000000001";

describe("SupabaseMemoryRepository", () => {
  it("maps active scoped rows and persists reviewed source-run provenance through server SQL", async () => {
    const calls: Array<{ text: string; parameters: readonly unknown[] }> = [];
    const repository = new SupabaseMemoryRepository({
      async query<T extends Record<string, unknown>>(
        text: string,
        parameters: readonly unknown[] = [],
      ): Promise<readonly T[]> {
        calls.push({ text, parameters });
        return [
          {
            id: "80000000-0000-4000-8000-000000000001",
            owner_id: OWNER_ID,
            scope_type: "team",
            scope_id: "30000000-0000-4000-8000-000000000001",
            summary: "Reviewed evidence",
            tags: ["evidence"],
            source_run_id: RUN_ID,
            importance: "0.8",
            token_estimate: 12,
            created_at: "2026-08-17T00:00:00.000Z",
            last_accessed_at: "2026-08-17T00:00:00.000Z",
            archived_at: null,
            version: 1,
          },
        ] as unknown as T[];
      },
    });

    const listed = await repository.listCandidates(OWNER_ID);
    const saved = await repository.save({
      ...listed[0]!,
      summary: "Reviewed evidence",
      sourceRunId: RUN_ID,
    });

    expect(listed[0]).toMatchObject({
      scope: { type: "team", id: "30000000-0000-4000-8000-000000000001" },
      importance: 0.8,
    });
    expect(saved.sourceRunId).toBe(RUN_ID);
    expect(calls[0]!.text).toContain("from public.memory_items");
    expect(calls[1]!.parameters).toEqual(
      expect.arrayContaining([
        OWNER_ID,
        "team",
        "30000000-0000-4000-8000-000000000001",
        "Reviewed evidence",
        RUN_ID,
      ]),
    );
  });
});
