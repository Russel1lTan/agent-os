import type { LeaseWindow, QueueItem, QueueRepository } from "../ports.js";
import { translateQueueLeaseError } from "./lease-error.js";
import type { SqlExecutor } from "./sql-executor.js";

export { QueueLeaseLostError } from "./lease-error.js";

type QueueRow = {
  id: string;
  owner_id: string;
  run_id: string;
  step_id: string | null;
  idempotency_key: string;
  attempt_count: number;
  lease_owner: string | null;
  lease_token: string | null;
  execution_id: string | null;
  lease_expires_at: string | Date | null;
  lease_remaining_ms: number | null;
  payload: Record<string, unknown>;
};

type LeaseWindowRow = Readonly<{
  lease_expires_at: string | Date | null;
  lease_remaining_ms: number | null;
}>;

function mapLeaseWindow(row: LeaseWindowRow): LeaseWindow {
  const { lease_expires_at: leaseExpiresAt, lease_remaining_ms: remainingMs } =
    row;
  if (
    leaseExpiresAt === null ||
    remainingMs === null ||
    !Number.isFinite(remainingMs) ||
    remainingMs < 0
  ) {
    throw new Error("Lease window returned invalid database response");
  }

  return {
    expiresAt:
      leaseExpiresAt instanceof Date
        ? leaseExpiresAt.toISOString()
        : leaseExpiresAt,
    remainingMs,
  };
}

function mapClaimedRow(row: QueueRow): QueueItem {
  if (
    row.lease_owner === null ||
    row.lease_token === null ||
    row.execution_id === null ||
    row.lease_expires_at === null
  ) {
    throw new Error(`Claimed queue item ${row.id} is missing lease metadata`);
  }

  const leaseWindow = mapLeaseWindow(row);

  return {
    id: row.id,
    ownerId: row.owner_id,
    runId: row.run_id,
    stepId: row.step_id,
    idempotencyKey: row.idempotency_key,
    attemptCount: row.attempt_count,
    leaseOwner: row.lease_owner,
    leaseToken: row.lease_token,
    executionId: row.execution_id,
    leaseExpiresAt: leaseWindow.expiresAt,
    leaseRemainingMs: leaseWindow.remainingMs,
    payload: row.payload,
  };
}

export class SupabaseQueueRepository implements QueueRepository {
  constructor(private readonly executor: SqlExecutor) {}

  async claim(
    workerId: string,
    leaseSeconds: number,
  ): Promise<QueueItem | null> {
    const rows = await this.executor.query<QueueRow>(
      `select
  claimed.*,
  greatest(
    0,
    floor(extract(epoch from (claimed.lease_expires_at - clock_timestamp())) * 1000)
  )::integer as lease_remaining_ms
from private.claim_queue_item($1, $2) claimed`,
      [workerId, leaseSeconds],
    );
    const row = rows[0];
    return row === undefined ? null : mapClaimedRow(row);
  }

  async renew(
    queueItemId: string,
    leaseToken: string,
    leaseSeconds: number,
    signal?: AbortSignal,
  ): Promise<LeaseWindow> {
    try {
      const rows = await this.executor.query<LeaseWindowRow>(
        `with renewed as (
  select private.renew_queue_item($1, $2, $3) as lease_expires_at
)
select
  lease_expires_at,
  greatest(
    0,
    floor(extract(epoch from (lease_expires_at - clock_timestamp())) * 1000)
  )::integer as lease_remaining_ms
from renewed`,
        [queueItemId, leaseToken, leaseSeconds],
        signal === undefined ? {} : { signal },
      );
      const row = rows[0];
      if (row === undefined)
        throw new Error("Lease renewal returned no window");
      return mapLeaseWindow(row);
    } catch (error) {
      translateQueueLeaseError(error);
    }
  }

  async complete(queueItemId: string, leaseToken: string): Promise<void> {
    try {
      await this.executor.query("select private.complete_queue_item($1, $2)", [
        queueItemId,
        leaseToken,
      ]);
    } catch (error) {
      translateQueueLeaseError(error);
    }
  }

  async reschedule(
    queueItemId: string,
    leaseToken: string,
    availableAt: string,
  ): Promise<void> {
    try {
      await this.executor.query(
        "select private.reschedule_queue_item($1, $2, $3::timestamptz)",
        [queueItemId, leaseToken, availableAt],
      );
    } catch (error) {
      translateQueueLeaseError(error);
    }
  }

  async dead(queueItemId: string, leaseToken: string): Promise<void> {
    try {
      await this.executor.query("select private.dead_queue_item($1, $2)", [
        queueItemId,
        leaseToken,
      ]);
    } catch (error) {
      translateQueueLeaseError(error);
    }
  }
}
