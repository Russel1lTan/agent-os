import type {
  ExecutionFence,
  RetrievalLog,
  RunAuditRepository,
  UsageRecord,
} from "../ports.js";
import { translateQueueLeaseError } from "./lease-error.js";
import type { SqlExecutor } from "./sql-executor.js";

export class SupabaseRunAuditRepository implements RunAuditRepository {
  constructor(private readonly executor: SqlExecutor) {}

  async saveAttemptAudit(
    fence: ExecutionFence,
    { retrieval, usage }: { retrieval: RetrievalLog; usage: UsageRecord },
  ): Promise<void> {
    if (
      retrieval.ownerId !== usage.ownerId ||
      retrieval.runId !== usage.runId ||
      retrieval.stepId !== usage.stepId ||
      retrieval.requestKey !== usage.requestKey ||
      retrieval.attemptIndex !== usage.attemptIndex ||
      retrieval.outcome !== usage.outcome
    )
      throw new Error("Attempt audit identities must match");
    try {
      await this.executor.query(
        "select private.save_execution_attempt_audit($1, $2, $3, $4, $5, $6, $7::text[], $8, $9::uuid[], $10::text::jsonb, $11, $12, $13, $14, $15, $16, $17, $18)",
        [
          fence.queueItemId,
          fence.leaseToken,
          retrieval.requestKey,
          retrieval.attemptIndex,
          retrieval.stepId,
          retrieval.outcome,
          retrieval.queryTerms,
          retrieval.candidateCount,
          retrieval.selectedMemoryIds,
          JSON.stringify(retrieval.rejectionReasons),
          retrieval.memoryTokens,
          retrieval.taskTokens,
          retrieval.durationMs,
          usage.model,
          usage.requestClass,
          usage.inputTokens,
          usage.cachedInputTokens,
          usage.outputTokens,
        ],
      );
    } catch (error) {
      translateQueueLeaseError(error);
    }
  }
}
