import Link from "next/link";
import { notFound } from "next/navigation";

import { RunControls } from "@/features/runs/run-controls";
import { RunActivity } from "@/features/runs/run-activity";
import { TokenUsage } from "@/features/runs/token-usage";
import { saveMemoryAction } from "@/features/memory/actions";
import { SaveMemoryDialog } from "@/features/memory/save-memory-dialog";
import { controlRunAction } from "@/features/tasks/actions";
import { requireOwnerId } from "@/lib/auth";
import { loadRunDetail } from "@/lib/run-data";

export const dynamic = "force-dynamic";
export default async function RunPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  const { runId } = await params;
  const detail = await loadRunDetail(await requireOwnerId(), runId);
  if (!detail) notFound();
  return (
    <div className="page-frame">
      <header className="page-header">
        <div>
          <Link className="back-link" href="/tasks">
            Back to tasks
          </Link>
          <h1>Run</h1>
          <p>{detail.goal}</p>
        </div>
        <RunControls
          onControl={controlRunAction}
          runId={detail.id}
          status={detail.status}
          version={detail.version}
        />
      </header>
      <div className="run-detail-grid">
        <RunActivity
          initialEvents={detail.events}
          initialMessages={detail.messages}
          runId={detail.id}
          steps={detail.steps}
        />
        <div>
          <TokenUsage
            inputTokenBudget={detail.inputTokenBudget}
            memoryBudgetPercent={detail.memoryBudgetPercent}
            usage={detail.usage}
          />
          {detail.finalOutput ? (
            <>
              <section className="final-output">
                <h2>Final output</h2>
                <p>{detail.finalOutput}</p>
              </section>
              <SaveMemoryDialog
                initialSummary={detail.finalOutput}
                onSave={saveMemoryAction}
                scopeOptions={detail.memoryScopes.map((scope) =>
                  scope.type === "global"
                    ? { type: "global", label: "Global" }
                    : {
                        ...scope,
                        label: `${scope.type === "agent" ? "Agent" : "Team"} · ${scope.id}`,
                      },
                )}
                sourceRunId={detail.id}
              />
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
