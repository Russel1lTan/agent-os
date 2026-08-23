import { describe, expect, it } from "vitest";

import {
  QueueLeaseLostError,
  SupabaseQueueRepository,
} from "./queue-repository.js";
import type { SqlExecutor, SqlQueryOptions } from "./sql-executor.js";

const CLAIMED_ROW = {
  id: "70000000-0000-4000-8000-000000000001",
  owner_id: "10000000-0000-4000-8000-000000000001",
  run_id: "60000000-0000-4000-8000-000000000001",
  step_id: null,
  idempotency_key: "run:60000000-0000-4000-8000-000000000001:execute",
  attempt_count: 2,
  lease_owner: "worker-a",
  lease_token: "90000000-0000-4000-8000-000000000001",
  execution_id: "a0000000-0000-4000-8000-000000000001",
  lease_expires_at: "2026-08-17T01:01:00.000Z",
  lease_remaining_ms: 59_800,
  payload: { source: "run" },
};

class ScriptedExecutor implements SqlExecutor {
  readonly statements: Array<{
    text: string;
    parameters: readonly unknown[];
    options?: SqlQueryOptions;
  }> = [];

  constructor(
    private readonly responses: Array<
      readonly Record<string, unknown>[] | Error
    >,
  ) {}

  async query<T extends Record<string, unknown>>(
    text: string,
    parameters: readonly unknown[] = [],
    options?: SqlQueryOptions,
  ): Promise<readonly T[]> {
    this.statements.push(
      options === undefined
        ? { text, parameters }
        : { text, parameters, options },
    );
    const response = this.responses.shift() ?? [];
    if (response instanceof Error) {
      throw response;
    }
    return response as readonly T[];
  }
}

describe("SupabaseQueueRepository", () => {
  it("maps a claimed Supabase queue row to the persistence contract", async () => {
    const executor = new ScriptedExecutor([[CLAIMED_ROW]]);
    const repository = new SupabaseQueueRepository(executor);

    const claimed = await repository.claim("worker-a", 60);

    expect(claimed).toEqual({
      id: CLAIMED_ROW.id,
      ownerId: CLAIMED_ROW.owner_id,
      runId: CLAIMED_ROW.run_id,
      stepId: null,
      idempotencyKey: CLAIMED_ROW.idempotency_key,
      attemptCount: 2,
      leaseOwner: "worker-a",
      leaseToken: CLAIMED_ROW.lease_token,
      executionId: CLAIMED_ROW.execution_id,
      leaseExpiresAt: "2026-08-17T01:01:00.000Z",
      leaseRemainingMs: 59_800,
      payload: { source: "run" },
    });
    expect(executor.statements[0]?.parameters).toEqual(["worker-a", 60]);
  });

  it("returns null when no queue item is available", async () => {
    const repository = new SupabaseQueueRepository(new ScriptedExecutor([[]]));

    await expect(repository.claim("worker-a", 60)).resolves.toBeNull();
  });

  it("renews an unexpired opaque lease and returns the authoritative lease window", async () => {
    const executor = new ScriptedExecutor([
      [
        {
          lease_expires_at: "2026-08-17T01:02:00.000Z",
          lease_remaining_ms: 59_700,
        },
      ],
    ]);
    const repository = new SupabaseQueueRepository(executor);
    const controller = new AbortController();

    await expect(
      repository.renew(
        CLAIMED_ROW.id,
        CLAIMED_ROW.lease_token,
        60,
        controller.signal,
      ),
    ).resolves.toEqual({
      expiresAt: "2026-08-17T01:02:00.000Z",
      remainingMs: 59_700,
    });
    expect(executor.statements[0]).toEqual({
      text: `with renewed as (
  select private.renew_queue_item($1, $2, $3) as lease_expires_at
)
select
  lease_expires_at,
  greatest(
    0,
    floor(extract(epoch from (lease_expires_at - clock_timestamp())) * 1000)
  )::integer as lease_remaining_ms
from renewed`,
      parameters: [CLAIMED_ROW.id, CLAIMED_ROW.lease_token, 60],
      options: { signal: controller.signal },
    });
  });

  it("turns a rejected renewal into the same typed lost-lease error", async () => {
    const databaseError = Object.assign(new Error("queue lease lost"), {
      code: "55000",
    });
    const repository = new SupabaseQueueRepository(
      new ScriptedExecutor([databaseError]),
    );

    await expect(
      repository.renew(CLAIMED_ROW.id, CLAIMED_ROW.lease_token, 60),
    ).rejects.toBeInstanceOf(QueueLeaseLostError);
  });

  it("turns the database lease guard into a typed lost-lease error", async () => {
    const databaseError = Object.assign(new Error("queue lease lost"), {
      code: "55000",
    });
    const repository = new SupabaseQueueRepository(
      new ScriptedExecutor([databaseError]),
    );

    await expect(
      repository.complete(CLAIMED_ROW.id, CLAIMED_ROW.lease_token),
    ).rejects.toBeInstanceOf(QueueLeaseLostError);
  });

  it("passes the next availability time to the guarded reschedule function", async () => {
    const executor = new ScriptedExecutor([[]]);
    const repository = new SupabaseQueueRepository(executor);

    await repository.reschedule(
      CLAIMED_ROW.id,
      CLAIMED_ROW.lease_token,
      "2026-08-17T01:05:00.000Z",
    );

    expect(executor.statements[0]?.parameters).toEqual([
      CLAIMED_ROW.id,
      CLAIMED_ROW.lease_token,
      "2026-08-17T01:05:00.000Z",
    ]);
  });

  it("passes the opaque lease token when dead-lettering an exhausted item", async () => {
    const executor = new ScriptedExecutor([[]]);
    const repository = new SupabaseQueueRepository(executor);

    await repository.dead(CLAIMED_ROW.id, CLAIMED_ROW.lease_token);

    expect(executor.statements[0]?.parameters).toEqual([
      CLAIMED_ROW.id,
      CLAIMED_ROW.lease_token,
    ]);
  });
});
