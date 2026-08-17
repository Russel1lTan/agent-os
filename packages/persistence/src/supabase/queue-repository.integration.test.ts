import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  QueueLeaseLostError,
  SupabaseQueueRepository,
} from "./queue-repository.js";
import {
  createPostgresExecutor,
  type CloseableSqlExecutor,
} from "./sql-executor.js";

const DATABASE_URL = process.env.AGENT_OS_TEST_DATABASE_URL;
const OWNER_ID = "10000000-0000-4000-8000-000000000100";
const TEAM_ID = "30000000-0000-4000-8000-000000000100";
const TASK_ID = "50000000-0000-4000-8000-000000000199";
const RUN_ID = "60000000-0000-4000-8000-000000000199";
const QUEUE_ID = "70000000-0000-4000-8000-000000000199";

describe.skipIf(DATABASE_URL === undefined)(
  "SupabaseQueueRepository integration",
  () => {
    let executor: CloseableSqlExecutor;

    beforeAll(async () => {
      executor = createPostgresExecutor(DATABASE_URL!);
      await executor.query("delete from public.runs where id = $1", [RUN_ID]);
      await executor.query("delete from public.tasks where id = $1", [TASK_ID]);
      await executor.query(
        `insert into public.tasks (id, owner_id, team_id, goal)
         values ($1, $2, $3, $4)`,
        [TASK_ID, OWNER_ID, TEAM_ID, "Exercise the queue adapter"],
      );
      await executor.query(
        `insert into public.runs (
           id, owner_id, task_id, config_snapshot,
           input_token_budget, memory_budget_percent
         ) values ($1, $2, $3, $4::jsonb, $5, $6)`,
        [RUN_ID, OWNER_ID, TASK_ID, { schemaVersion: 1 }, 20_000, 15],
      );
      await executor.query(
        `insert into public.queue_items (
           id, owner_id, run_id, idempotency_key
         ) values ($1, $2, $3, $4)`,
        [QUEUE_ID, OWNER_ID, RUN_ID, `run:${RUN_ID}:integration`],
      );
    });

    afterAll(async () => {
      await executor.query("delete from public.runs where id = $1", [RUN_ID]);
      await executor.query("delete from public.tasks where id = $1", [TASK_ID]);
      await executor.close();
    });

    it("reclaims an expired lease and rejects the old token even for the same worker", async () => {
      const repository = new SupabaseQueueRepository(executor);

      const firstClaim = await repository.claim("integration-worker", 60);
      expect(firstClaim?.id).toBe(QUEUE_ID);
      expect(firstClaim?.attemptCount).toBe(1);

      await executor.query(
        "update public.queue_items set lease_expires_at = now() - interval '1 minute' where id = $1",
        [QUEUE_ID],
      );
      const secondClaim = await repository.claim("integration-worker", 60);
      expect(secondClaim?.id).toBe(QUEUE_ID);
      expect(secondClaim?.attemptCount).toBe(2);
      expect(secondClaim?.leaseToken).not.toBe(firstClaim?.leaseToken);
      expect(secondClaim?.executionId).not.toBe(firstClaim?.executionId);

      await expect(
        repository.complete(QUEUE_ID, firstClaim!.leaseToken),
      ).rejects.toBeInstanceOf(QueueLeaseLostError);

      await repository.complete(QUEUE_ID, secondClaim!.leaseToken);

      const rows = await executor.query<{ status: string }>(
        "select status from public.queue_items where id = $1",
        [QUEUE_ID],
      );
      expect(rows[0]?.status).toBe("completed");
    });
  },
);
