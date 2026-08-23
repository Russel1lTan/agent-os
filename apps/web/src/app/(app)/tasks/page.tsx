import { RunHistory } from "@/features/tasks/run-history";
import { requireOwnerId } from "@/lib/auth";
import { loadRunHistory, parseRunHistoryFilters } from "@/lib/run-data";

export const dynamic = "force-dynamic";

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string | string[];
    team?: string | string[];
  }>;
}) {
  const [ownerId, rawFilters] = await Promise.all([
    requireOwnerId(),
    searchParams,
  ]);
  const filters = parseRunHistoryFilters(rawFilters);
  const items = await loadRunHistory(ownerId, filters);

  return (
    <div className="page-frame">
      <header className="page-header">
        <div>
          <h1>Tasks</h1>
          <p>
            Review every durable run, its frozen team, and the token use
            recorded while the work progressed.
          </p>
        </div>
      </header>
      <div className="workspace-grid">
        <RunHistory filters={filters} items={items} />
      </div>
    </div>
  );
}
