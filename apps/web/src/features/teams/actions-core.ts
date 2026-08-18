import {
  IdSchema,
  TeamDefinitionInputSchema,
  TeamSchema,
  validateTeam,
  type Team,
} from "@agent-os/domain";

import type {
  AgentDefinitionRepository,
  TeamDefinitionRepository,
} from "@/lib/definition-repositories";
import {
  SUCCESS_ACTION_STATE,
  failureState,
  validationState,
  type DefinitionActionState,
} from "../definitions/action-state";

type Dependencies = {
  getOwnerId(): Promise<string>;
  repository: TeamDefinitionRepository;
  agentRepository: AgentDefinitionRepository;
  createId(): string;
  now(): string;
};

function parse(formData: FormData) {
  return TeamDefinitionInputSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description"),
    instructions: formData.get("instructions"),
    coordinatorAgentId: formData.get("coordinatorAgentId"),
    memoryBudgetPercent: formData.get("memoryBudgetPercent"),
    members: formData.get("members") ?? "[]",
  });
}

export function createTeamMutations(dependencies: Dependencies) {
  async function ownerId() {
    return IdSchema.parse(await dependencies.getOwnerId());
  }
  async function findOwned(idInput: string) {
    const id = IdSchema.safeParse(idInput);
    return id.success
      ? dependencies.repository.findById(await ownerId(), id.data)
      : null;
  }
  async function validateAgainstActiveAgents(team: Team) {
    const agents = await dependencies.agentRepository.list(team.ownerId, false);
    validateTeam(team, agents);
  }
  async function saveForm(
    formData: FormData,
    source?: Team,
  ): Promise<DefinitionActionState> {
    const input = parse(formData);
    if (!input.success) return validationState(input.error);
    const owner = source?.ownerId ?? (await ownerId());
    const team = TeamSchema.parse({
      id: source?.id ?? dependencies.createId(),
      ownerId: owner,
      version: source ? source.version + 1 : 1,
      ...input.data,
      archivedAt: source?.archivedAt ?? null,
    });
    try {
      await validateAgainstActiveAgents(team);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Team is invalid";
      if (message === "Coordinator must be an eligible team member") {
        return {
          ok: false,
          fieldErrors: { coordinatorAgentId: [message] },
          formError: null,
        };
      }
      return failureState(message);
    }
    await dependencies.repository.save(team, source?.version ?? null);
    return SUCCESS_ACTION_STATE;
  }

  return {
    create: (formData: FormData) => saveForm(formData),
    async update(formData: FormData) {
      const source = await findOwned(String(formData.get("id") ?? ""));
      return source
        ? saveForm(formData, source)
        : failureState("Team not found");
    },
    async duplicate(id: string) {
      const source = await findOwned(id);
      if (!source) return failureState("Team not found");
      const copy = TeamSchema.parse({
        ...source,
        id: dependencies.createId(),
        name: `${source.name} Copy`,
        version: 1,
        archivedAt: null,
      });
      try {
        await validateAgainstActiveAgents(copy);
      } catch (error) {
        return failureState(
          error instanceof Error ? error.message : "Team is invalid",
        );
      }
      await dependencies.repository.save(copy, null);
      return SUCCESS_ACTION_STATE;
    },
    async archive(id: string) {
      const source = await findOwned(id);
      if (!source) return failureState("Team not found");
      await dependencies.repository.save(
        TeamSchema.parse({
          ...source,
          version: source.version + 1,
          archivedAt: dependencies.now(),
        }),
        source.version,
      );
      return SUCCESS_ACTION_STATE;
    },
    async restore(id: string) {
      const source = await findOwned(id);
      if (!source) return failureState("Team not found");
      await dependencies.repository.save(
        TeamSchema.parse({
          ...source,
          version: source.version + 1,
          archivedAt: null,
        }),
        source.version,
      );
      return SUCCESS_ACTION_STATE;
    },
  };
}
