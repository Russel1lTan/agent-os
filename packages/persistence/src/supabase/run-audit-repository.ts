import type { RetrievalLog, RunAuditRepository, UsageRecord } from "../ports.js";
import type { SqlExecutor } from "./sql-executor.js";

export class SupabaseRunAuditRepository implements RunAuditRepository {
  constructor(private readonly executor: SqlExecutor) {}

  async saveRetrievalLog(log: RetrievalLog): Promise<void> {
    await this.executor.query(
      `insert into public.retrieval_logs (
         owner_id, run_id, step_id, query_terms, candidate_count,
         selected_memory_ids, rejection_reasons, memory_tokens, task_tokens, duration_ms
       ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)`,
      [log.ownerId, log.runId, log.stepId, log.queryTerms, log.candidateCount, log.selectedMemoryIds, log.rejectionReasons, log.memoryTokens, log.taskTokens, log.durationMs],
    );
  }

  async saveUsageRecord(record: UsageRecord): Promise<void> {
    await this.executor.query(
      `insert into public.usage_records (
         owner_id, run_id, step_id, model, request_class,
         input_tokens, cached_input_tokens, output_tokens
       ) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [record.ownerId, record.runId, record.stepId, record.model, record.requestClass, record.inputTokens, record.cachedInputTokens, record.outputTokens],
    );
  }
}
