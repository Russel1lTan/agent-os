import type { QueueItem, QueueRepository } from "../ports.js";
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
  payload: Record<string, unknown>;
};

function mapClaimedRow(row: QueueRow): QueueItem {
  if (
    row.lease_owner === null ||
    row.lease_token === null ||
    row.execution_id === null ||
    row.lease_expires_at === null
  ) {
    throw new Error(`Claimed queue item ${row.id} is missing lease metadata`);
  }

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
    leaseExpiresAt:
      row.lease_expires_at instanceof Date
        ? row.lease_expires_at.toISOString()
        : row.lease_expires_at,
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
      "select * from private.claim_queue_item($1, $2)",
      [workerId, leaseSeconds],
    );
    const row = rows[0];
    return row === undefined ? null : mapClaimedRow(row);
  }

  async renew(
    queueItemId: string,
    leaseToken: string,
    leaseSeconds: number,
  ): Promise<string> {
    try {
      const rows = await this.executor.query<{
        lease_expires_at: string | Date;
      }>("select private.renew_queue_item($1, $2, $3) as lease_expires_at", [
        queueItemId,
        leaseToken,
        leaseSeconds,
      ]);
      const leaseExpiresAt = rows[0]?.lease_expires_at;
      if (leaseExpiresAt === undefined) {
        throw new Error("Lease renewal returned no deadline");
      }
      return leaseExpiresAt instanceof Date
        ? leaseExpiresAt.toISOString()
        : leaseExpiresAt;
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
