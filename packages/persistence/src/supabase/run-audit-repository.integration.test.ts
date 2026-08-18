import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SupabaseRunAuditRepository } from "./run-audit-repository.js";
import {
  createPostgresExecutor,
  type CloseableSqlExecutor,
} from "./sql-executor.js";

const DATABASE_URL = process.env.AGENT_OS_TEST_DATABASE_URL;
const OWNER_ID = "10000000-0000-4000-8000-000000000100";
const TEAM_ID = "30000000-0000-4000-8000-000000000100";
const TASK_ID = "50000000-0000-4000-8000-000000000298";
const RUN_ID = "60000000-0000-4000-8000-000000000298";
const QUEUE_ID = "70000000-0000-4000-8000-000000000298";
const LEASE_TOKEN = "90000000-0000-4000-8000-000000000298";
const FENCE = { queueItemId: QUEUE_ID, leaseToken: LEASE_TOKEN };

describe.skipIf(DATABASE_URL === undefined)(
  "SupabaseRunAuditRepository integration",
  () => {
    let executor: CloseableSqlExecutor;

    beforeAll(async () => {
      executor = createPostgresExecutor(DATABASE_URL!);
      await executor.query("delete from public.runs where id = $1", [RUN_ID]);
      await executor.query("delete from public.tasks where id = $1", [TASK_ID]);
      await executor.query(
        "insert into public.tasks (id, owner_id, team_id, goal) values ($1, $2, $3, $4)",
        [TASK_ID, OWNER_ID, TEAM_ID, "Persist JSONB audit reasons"],
      );
      await executor.query(
        "insert into public.runs (id, owner_id, task_id, config_snapshot, input_token_budget, memory_budget_percent) values ($1, $2, $3, $4::jsonb, $5, $6)",
        [
          RUN_ID,
          OWNER_ID,
          TASK_ID,
          JSON.stringify({ schemaVersion: 1 }),
          1_000,
          15,
        ],
      );
      await executor.query(
        "insert into public.queue_items (id, owner_id, run_id, status, lease_owner, lease_token, execution_id, lease_expires_at, idempotency_key) values ($1, $2, $3, 'leased', 'audit-worker', $4, $5, now() + interval '5 minutes', $6)",
        [
          QUEUE_ID,
          OWNER_ID,
          RUN_ID,
          LEASE_TOKEN,
          "a0000000-0000-4000-8000-000000000298",
          `run:${RUN_ID}:audit`,
        ],
      );
    });

    afterAll(async () => {
      await executor.query("delete from public.runs where id = $1", [RUN_ID]);
      await executor.query("delete from public.tasks where id = $1", [TASK_ID]);
      await executor.close();
    });

    it("persists empty and object-array rejection reasons as JSONB through postgres.js", async () => {
      const repository = new SupabaseRunAuditRepository(executor);
      const base = {
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        outcome: "succeeded" as const,
        queryTerms: ["evidence"],
        candidateCount: 1,
        selectedMemoryIds: [],
        memoryTokens: 0,
        taskTokens: 10,
        durationMs: 1,
      };
      const usage = {
        ownerId: OWNER_ID,
        runId: RUN_ID,
        stepId: null,
        outcome: "succeeded" as const,
        model: "gpt-5",
        requestClass: "planning" as const,
        inputTokens: 10,
        cachedInputTokens: 0,
        outputTokens: 1,
      };

      await repository.saveAttemptAudit(FENCE, {
        retrieval: {
          ...base,
          requestKey: "empty-reasons",
          attemptIndex: 0,
          rejectionReasons: [],
        },
        usage: { ...usage, requestKey: "empty-reasons", attemptIndex: 0 },
      });
      await repository.saveAttemptAudit(FENCE, {
        retrieval: {
          ...base,
          requestKey: "object-reasons",
          attemptIndex: 0,
          rejectionReasons: [
            {
              id: "80000000-0000-4000-8000-000000000298",
              reason: "irrelevant",
            },
          ],
        },
        usage: { ...usage, requestKey: "object-reasons", attemptIndex: 0 },
      });

      const rows = await executor.query<{
        request_key: string;
        reason_type: string;
        rejection_reasons: string;
      }>(
        "select request_key, pg_typeof(rejection_reasons)::text as reason_type, rejection_reasons::text from public.retrieval_logs where run_id = $1 order by request_key",
        [RUN_ID],
      );
      expect(rows).toEqual([
        {
          request_key: "empty-reasons",
          reason_type: "jsonb",
          rejection_reasons: "[]",
        },
        {
          request_key: "object-reasons",
          reason_type: "jsonb",
          rejection_reasons:
            '[{"id": "80000000-0000-4000-8000-000000000298", "reason": "irrelevant"}]',
        },
      ]);
    });
  },
);
