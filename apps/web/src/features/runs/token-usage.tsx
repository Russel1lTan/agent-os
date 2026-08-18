import type { UsageRecord } from "@/lib/run-data";

export function TokenUsage({
  usage,
  inputTokenBudget,
  memoryBudgetPercent,
}: {
  usage: UsageRecord[];
  inputTokenBudget: number;
  memoryBudgetPercent: number;
}) {
  const cached = usage.reduce(
    (total, record) => total + record.cachedInputTokens,
    0,
  );
  const output = usage.reduce(
    (total, record) => total + record.outputTokens,
    0,
  );
  const memory = Math.round((inputTokenBudget * memoryBudgetPercent) / 100);
  const task = inputTokenBudget - memory;
  return (
    <section aria-label="Token usage" className="token-usage">
      <div className="section-heading">
        <h2>Token budget</h2>
        <span className="count">{memoryBudgetPercent}% memory</span>
      </div>
      <dl>
        <div>
          <dt>Memory/history input</dt>
          <dd>{memory.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Remaining task input</dt>
          <dd>{task.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Cached input</dt>
          <dd>{cached.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Output</dt>
          <dd>{output.toLocaleString()}</dd>
        </div>
      </dl>
      {memoryBudgetPercent > 15 ? (
        <p className="form-error">
          Memory/history is above the 15% default, leaving less input budget for
          this task.
        </p>
      ) : null}
    </section>
  );
}
