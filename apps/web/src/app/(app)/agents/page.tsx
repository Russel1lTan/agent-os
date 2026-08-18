import Link from "next/link";

import { requireOwnerId } from "@/lib/auth";
import {
  createAgentDefinitionRepository,
  createSkillDefinitionRepository,
} from "@/lib/definition-repositories";
import { DefinitionList } from "@/features/definitions/definition-list";
import { AgentForm } from "@/features/agents/agent-form";
import {
  archiveAgentAction,
  createAgentAction,
  duplicateAgentAction,
  restoreAgentAction,
  updateAgentAction,
} from "@/features/agents/actions";

export const dynamic = "force-dynamic";

export default async function AgentsPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string; view?: string }>;
}) {
  const query = await searchParams;
  const [ownerId, agentRepository, skillRepository] = await Promise.all([
    requireOwnerId(),
    createAgentDefinitionRepository(),
    createSkillDefinitionRepository(),
  ]);
  const [active, archived, skills] = await Promise.all([
    agentRepository.list(ownerId, false),
    agentRepository.list(ownerId, true),
    skillRepository.list(ownerId, false),
  ]);
  const showArchived = query.view === "archived";
  const initial = [...active, ...archived].find(
    (agent) => agent.id === query.edit,
  );

  return (
    <div className="page-frame">
      <header className="page-header">
        <div>
          <h1>Agents</h1>
          <p>
            Define reusable OpenAI roles, attach ordered skills, and cap memory
            context so the task keeps most of the token budget.
          </p>
        </div>
        <div className="segmented-links">
          <Link href="/agents">Active</Link>
          <Link href="/agents?view=archived">Archived</Link>
        </div>
      </header>
      <div className="workspace-grid">
        <section>
          <div className="section-heading">
            <h2>{showArchived ? "Archived agents" : "Active agents"}</h2>
            <span className="count">
              {showArchived ? archived.length : active.length}
            </span>
          </div>
          <DefinitionList
            archived={showArchived}
            basePath="/agents"
            duplicateAction={duplicateAgentAction}
            items={showArchived ? archived : active}
            statusAction={
              showArchived ? restoreAgentAction : archiveAgentAction
            }
          />
        </section>
        <section className="editor-panel">
          <h2 className="editor-title">
            {initial ? `Edit ${initial.name}` : "Create an agent"}
          </h2>
          <AgentForm
            key={initial?.id ?? "new"}
            formAction={initial ? updateAgentAction : createAgentAction}
            initial={initial}
            skills={skills.map(({ id, name }) => ({ id, name }))}
          />
        </section>
      </div>
    </div>
  );
}
