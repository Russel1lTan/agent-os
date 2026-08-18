import Link from "next/link";

import { requireOwnerId } from "@/lib/auth";
import { createSkillDefinitionRepository } from "@/lib/definition-repositories";
import { DefinitionList } from "@/features/definitions/definition-list";
import { SkillForm } from "@/features/skills/skill-form";
import {
  archiveSkillAction,
  createSkillAction,
  duplicateSkillAction,
  restoreSkillAction,
  updateSkillAction,
} from "@/features/skills/actions";

export const dynamic = "force-dynamic";

export default async function SkillsPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string; view?: string }>;
}) {
  const query = await searchParams;
  const [ownerId, repository] = await Promise.all([
    requireOwnerId(),
    createSkillDefinitionRepository(),
  ]);
  const [active, archived] = await Promise.all([
    repository.list(ownerId, false),
    repository.list(ownerId, true),
  ]);
  const showArchived = query.view === "archived";
  const initial = [...active, ...archived].find(
    (skill) => skill.id === query.edit,
  );

  return (
    <div className="page-frame">
      <header className="page-header">
        <div>
          <h1>Skills</h1>
          <p>
            Keep reusable instructions compact and explicit. Agents reference
            skills by ID, so long instruction text is loaded only when execution
            needs it.
          </p>
        </div>
        <div className="segmented-links">
          <Link href="/skills">Active</Link>
          <Link href="/skills?view=archived">Archived</Link>
        </div>
      </header>
      <div className="workspace-grid">
        <section>
          <div className="section-heading">
            <h2>{showArchived ? "Archived skills" : "Active skills"}</h2>
            <span className="count">
              {showArchived ? archived.length : active.length}
            </span>
          </div>
          <DefinitionList
            archived={showArchived}
            basePath="/skills"
            duplicateAction={duplicateSkillAction}
            items={showArchived ? archived : active}
            statusAction={
              showArchived ? restoreSkillAction : archiveSkillAction
            }
          />
        </section>
        <section className="editor-panel">
          <h2 className="editor-title">
            {initial ? `Edit ${initial.name}` : "Create a skill"}
          </h2>
          <SkillForm
            key={initial?.id ?? "new"}
            formAction={initial ? updateSkillAction : createSkillAction}
            initial={initial}
          />
        </section>
      </div>
    </div>
  );
}
