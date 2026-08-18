import Link from "next/link";

import { requireOwnerId } from "@/lib/auth";
import {
  createAgentDefinitionRepository,
  createTeamDefinitionRepository,
} from "@/lib/definition-repositories";
import { DefinitionList } from "@/features/definitions/definition-list";
import { TeamForm } from "@/features/teams/team-form";
import {
  archiveTeamAction,
  createTeamAction,
  duplicateTeamAction,
  restoreTeamAction,
  updateTeamAction,
} from "@/features/teams/actions";

export const dynamic = "force-dynamic";

export default async function TeamsPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string; view?: string }>;
}) {
  const query = await searchParams;
  const [ownerId, teamRepository, agentRepository] = await Promise.all([
    requireOwnerId(),
    createTeamDefinitionRepository(),
    createAgentDefinitionRepository(),
  ]);
  const [active, archived, agents] = await Promise.all([
    teamRepository.list(ownerId, false),
    teamRepository.list(ownerId, true),
    agentRepository.list(ownerId, false),
  ]);
  const showArchived = query.view === "archived";
  const initial = [...active, ...archived].find(
    (team) => team.id === query.edit,
  );

  return (
    <div className="page-frame">
      <header className="page-header">
        <div>
          <h1>Teams</h1>
          <p>
            Arrange members in execution order, choose one delegation-eligible
            Coordinator, and keep team memory inside a deliberate context
            budget.
          </p>
        </div>
        <div className="segmented-links">
          <Link href="/teams">Active</Link>
          <Link href="/teams?view=archived">Archived</Link>
        </div>
      </header>
      <div className="workspace-grid">
        <section>
          <div className="section-heading">
            <h2>{showArchived ? "Archived teams" : "Active teams"}</h2>
            <span className="count">
              {showArchived ? archived.length : active.length}
            </span>
          </div>
          <DefinitionList
            archived={showArchived}
            basePath="/teams"
            duplicateAction={duplicateTeamAction}
            items={showArchived ? archived : active}
            statusAction={showArchived ? restoreTeamAction : archiveTeamAction}
          />
        </section>
        <section className="editor-panel">
          <h2 className="editor-title">
            {initial ? `Edit ${initial.name}` : "Create a team"}
          </h2>
          <TeamForm
            key={initial?.id ?? "new"}
            agents={agents.map(({ id, name }) => ({ id, name }))}
            formAction={initial ? updateTeamAction : createTeamAction}
            initial={initial}
          />
        </section>
      </div>
    </div>
  );
}
