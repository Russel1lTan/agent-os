import type { MemoryAudit } from "@/lib/memory-data";

function scopeLabel(memory: MemoryAudit["memories"][number]) {
  return memory.scope.type === "global"
    ? "Global"
    : `${memory.scope.type} · ${memory.scope.id}`;
}

function RetrievalDetails({ log }: { log: MemoryAudit["retrievals"][number] }) {
  return (
    <details aria-label="Retrieval details" className="retrieval-details">
      <summary>Audit details</summary>
      <div>
        <strong>Selected memory IDs</strong>
        {log.selectedMemoryIds.length === 0 ? (
          <p>None selected.</p>
        ) : (
          <ul>
            {log.selectedMemoryIds.map((id) => (
              <li key={id}>{id}</li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <strong>Rejections</strong>
        {log.rejectionReasons.length === 0 ? (
          <p>No rejected candidates.</p>
        ) : (
          <ul>
            {log.rejectionReasons.map(({ id, reason }, index) => (
              <li key={`${id}:${reason}:${index}`}>
                {id} — {reason.replaceAll("_", " ")}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

export function MemoryList({ audit }: { audit: MemoryAudit }) {
  return (
    <div className="memory-audit">
      <section aria-label="Saved memory">
        <div className="section-heading">
          <h2>Saved memory</h2>
          <span className="count">{audit.memories.length}</span>
        </div>
        {audit.memories.length === 0 ? (
          <p className="empty-state">No saved memory yet.</p>
        ) : (
          <div className="memory-list">
            {audit.memories.map((memory) => (
              <article key={memory.id}>
                <div>
                  <strong>{memory.summary}</strong>
                  <span>
                    {scopeLabel(memory)} · importance{" "}
                    {memory.importance.toFixed(1)}
                  </span>
                </div>
                <p>{memory.tags.map((tag) => `#${tag}`).join(" ")}</p>
                <small>Source run: {memory.sourceRunId}</small>
              </article>
            ))}
          </div>
        )}
      </section>
      <section aria-label="Retrieval audit">
        <div className="section-heading">
          <h2>Retrieval audit</h2>
          <span className="count">{audit.retrievals.length} requests</span>
        </div>
        {audit.retrievals.length === 0 ? (
          <p className="empty-state">No retrieval requests recorded yet.</p>
        ) : (
          <div className="memory-list">
            {audit.retrievals.map((log, index) => (
              <article key={`${log.runId}:${log.createdAt}:${index}`}>
                <div>
                  <strong>
                    {log.selectedMemoryIds.length} selected of{" "}
                    {log.candidateCount} candidates
                  </strong>
                  <span>
                    {log.memoryTokens} memory tokens · {log.taskTokens} task
                    tokens · {log.durationMs} ms
                  </span>
                </div>
                <p>{log.queryTerms.join(", ") || "No query terms"}</p>
                <small>
                  Run: {log.runId}
                  {log.stepId ? ` · Step: ${log.stepId}` : ""}
                </small>
                <RetrievalDetails log={log} />
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
