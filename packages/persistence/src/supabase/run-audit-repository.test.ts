import { describe, expect, it } from "vitest";

import { SupabaseRunAuditRepository } from "./run-audit-repository.js";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const RUN_ID = "60000000-0000-4000-8000-000000000001";

describe("SupabaseRunAuditRepository", () => {
  it("persists zero-selection retrieval reasons and a per-request usage row with owner/run/step fields", async () => {
    const calls: Array<{ text: string; parameters: readonly unknown[] }> = [];
    const repository = new SupabaseRunAuditRepository({ async query<T extends Record<string, unknown>>(text: string, parameters: readonly unknown[] = []): Promise<readonly T[]> { calls.push({ text, parameters }); return []; } });

    await repository.saveRetrievalLog({ ownerId: OWNER_ID, runId: RUN_ID, stepId: null, queryTerms: ["evidence"], candidateCount: 2, selectedMemoryIds: [], rejectionReasons: [{ id: "80000000-0000-4000-8000-000000000001", reason: "irrelevant" }], memoryTokens: 0, taskTokens: 44, durationMs: 3 });
    await repository.saveUsageRecord({ ownerId: OWNER_ID, runId: RUN_ID, stepId: "90000000-0000-4000-8000-000000000001", model: "gpt-5", requestClass: "repair", inputTokens: 7, cachedInputTokens: 1, outputTokens: 2 });

    expect(calls[0]).toMatchObject({ text: expect.stringContaining("insert into public.retrieval_logs"), parameters: [OWNER_ID, RUN_ID, null, ["evidence"], 2, [], [{ id: "80000000-0000-4000-8000-000000000001", reason: "irrelevant" }], 0, 44, 3] });
    expect(calls[1]).toMatchObject({ text: expect.stringContaining("insert into public.usage_records"), parameters: [OWNER_ID, RUN_ID, "90000000-0000-4000-8000-000000000001", "gpt-5", "repair", 7, 1, 2] });
  });
});
