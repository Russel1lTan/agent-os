import { requireOwnerId } from "@/lib/auth";
import { loadDashboardHealth } from "@/lib/run-data";

export const dynamic = "force-dynamic";

function statusLabel(status: "healthy" | "degraded" | "unknown") {
  return status[0]!.toUpperCase() + status.slice(1);
}

export default async function DashboardPage() {
  const health = await loadDashboardHealth(await requireOwnerId());
  return (
    <div className="page-frame">
      <header className="page-header">
        <div>
          <h1>Dashboard</h1>
          <p>
            Observable worker, queue, and run health for the current workspace.
          </p>
        </div>
      </header>
      <div className="health-grid">
        <section aria-label="Runtime health" className="health-panel">
          <div className="section-heading">
            <h2>Runtime health</h2>
            <span
              className={`health-status health-status-${health.runtimeStatus}`}
            >
              {statusLabel(health.runtimeStatus)}
            </span>
          </div>
          <strong>{statusLabel(health.runtimeStatus)}</strong>
          <p>Configuration: {health.runtime}</p>
          <p>Evidence: {health.runtimeEvidence}</p>
          <p>{health.usageRequests} recorded model requests</p>
        </section>
        <section aria-label="Run health" className="health-panel">
          <div className="section-heading">
            <h2>Run health</h2>
            <span className={`health-status health-status-${health.runStatus}`}>
              {statusLabel(health.runStatus)}
            </span>
          </div>
          <strong>{health.observedRuns} observed runs</strong>
          <p>
            {health.activeRuns} active · {health.completedRuns} completed ·{" "}
            {health.failedRuns} failed
          </p>
          <p>{health.recentFailureCount} recent terminal failures</p>
        </section>
        <section aria-label="Queue health" className="health-panel">
          <div className="section-heading">
            <h2>Queue health</h2>
            <span
              className={`health-status health-status-${health.queueStatus}`}
            >
              {statusLabel(health.queueStatus)}
            </span>
          </div>
          <strong>{health.queuedItems} queued items</strong>
          <p>{health.staleLeaseCount} stale leases observed for this owner</p>
        </section>
      </div>
    </div>
  );
}
