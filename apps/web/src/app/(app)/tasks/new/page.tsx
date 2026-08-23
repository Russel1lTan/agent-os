import Link from "next/link";

import { TaskForm } from "@/features/tasks/task-form";
import { requireOwnerId } from "@/lib/auth";
import { createTeamDefinitionRepository } from "@/lib/definition-repositories";

export const dynamic = "force-dynamic";
export default async function NewTaskPage() {
  const ownerId = await requireOwnerId();
  const teams = await (
    await createTeamDefinitionRepository()
  ).list(ownerId, false);
  return (
    <div className="page-frame">
      <header className="page-header">
        <div>
          <h1>New task</h1>
          <p>
            Queue a durable run with a frozen team configuration and an
            idempotent work item.
          </p>
        </div>
        <div className="segmented-links">
          <Link href="/tasks">Back to tasks</Link>
        </div>
      </header>
      <section className="editor-panel task-editor">
        <h2 className="editor-title">Describe the outcome</h2>
        <TaskForm
          teams={teams.map((team) => ({
            id: team.id,
            name: team.name,
            memoryBudgetPercent: team.memoryBudgetPercent,
          }))}
        />
      </section>
    </div>
  );
}
