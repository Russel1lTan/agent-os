import Link from "next/link";

import type { RunHistoryFilters, RunHistoryItem } from "../../lib/run-data";

function historyHref(filters: RunHistoryFilters) {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.teamId) params.set("team", filters.teamId);
  const query = params.toString();
  return query ? `/tasks?${query}` : "/tasks";
}

function formatRunTime(value: string) {
  return `${new Date(value).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function RunHistory({
  filters,
  items,
}: {
  filters: RunHistoryFilters;
  items: readonly RunHistoryItem[];
}) {
  const statuses = [...new Set(items.map((item) => item.status))];
  const teams = [
    ...new Map(items.map((item) => [item.team.id, item.team])).values(),
  ];

  return (
    <section aria-label="Task history">
      <div className="section-heading">
        <h2>Task history</h2>
        <div className="row-actions">
          <span className="count">{items.length} runs</span>
          <Link href="/tasks/new">New task</Link>
        </div>
      </div>
      <nav aria-label="Task history filters" className="segmented-links">
        <Link href={historyHref({})}>All</Link>
        {statuses.map((status) => (
          <Link href={historyHref({ status })} key={status}>
            {status
              .replaceAll("_", " ")
              .replace(/^./, (letter) => letter.toUpperCase())}
          </Link>
        ))}
        {teams.map((team) => (
          <Link href={historyHref({ teamId: team.id })} key={team.id}>
            {team.name}
          </Link>
        ))}
      </nav>
      {items.length === 0 ? (
        <div className="empty-state">
          <p>No tasks yet. Create a task to start a durable run.</p>
        </div>
      ) : (
        <div className="definition-list">
          {items.map((item) => (
            <article className="definition-row" key={item.id}>
              <div className="definition-copy">
                <strong>{item.goal}</strong>
                <span>
                  {item.team.name} · Created {formatRunTime(item.createdAt)} ·
                  Updated {formatRunTime(item.updatedAt)}
                </span>
                <span>{`${item.inputTokens} input · ${item.cachedInputTokens} cached · ${item.outputTokens} output`}</span>
              </div>
              <span className={`run-status run-status-${item.status}`}>
                {item.status.replaceAll("_", " ")}
              </span>
              <div className="row-actions">
                <Link href={`/runs/${item.id}`}>View run</Link>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
