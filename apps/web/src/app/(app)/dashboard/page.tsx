import { requireOwnerId } from "@/lib/auth";
import { loadDashboardHealth } from "@/lib/run-data";

export const dynamic = "force-dynamic";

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
            <span className="status-dot" />
          </div>
          <strong>{health.runtime}</strong>
          <p>{health.usageRequests} recorded model requests</p>
        </section>
        <section aria-label="Run health" className="health-panel">
          <div className="section-heading">
            <h2>Run health</h2>
            <span className="count">Current owner</span>
          </div>
          <strong>{health.observedRuns} observed runs</strong>
          <p>
            {health.activeRuns} active · {health.completedRuns} completed ·{" "}
            {health.failedRuns} failed
          </p>
        </section>
        <section aria-label="Queue health" className="health-panel">
          <div className="section-heading">
            <h2>Queue health</h2>
            <span className="count">Durable queue</span>
          </div>
          <strong>{health.queuedItems} queued items</strong>
          <p>Expired leases are reclaimed by the worker&apos;s atomic claim.</p>
        </section>
      </div>
    </div>
  );
}
