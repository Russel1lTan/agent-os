import {
  AgentSchema,
  AgentDefinitionInputSchema,
  IdSchema,
  type AgentDefinitionInput,
  type Agent,
} from "@agent-os/domain";
import type { ZodError } from "zod";

export type DefinitionActionState = {
  ok: boolean;
  fieldErrors: Record<string, string[]>;
  formError: string | null;
};

export interface AgentDefinitionRepository {
  findById(ownerId: string, id: string): Promise<Agent | null>;
  list(ownerId: string, archived: boolean): Promise<Agent[]>;
  save(agent: Agent, expectedVersion: number | null): Promise<Agent>;
}

type AgentMutationDependencies = {
  getOwnerId(): Promise<string>;
  repository: AgentDefinitionRepository;
  createId(): string;
  now(): string;
};

const SUCCESS: DefinitionActionState = {
  ok: true,
  fieldErrors: {},
  formError: null,
};

const NOT_FOUND: DefinitionActionState = {
  ok: false,
  fieldErrors: {},
  formError: "Agent not found",
};

function fieldErrors(error: ZodError): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? "form");
    fields[field] = [...(fields[field] ?? []), issue.message];
  }
  return fields;
}

function parseFormData(formData: FormData) {
  return AgentDefinitionInputSchema.safeParse({
    name: formData.get("name"),
    avatar: formData.get("avatar"),
    description: formData.get("description"),
    systemPrompt: formData.get("systemPrompt"),
    model: formData.get("model"),
    temperature: formData.get("temperature"),
    maxOutputTokens: formData.get("maxOutputTokens"),
    memoryBudgetPercent: formData.get("memoryBudgetPercent"),
    allowedScopes: formData.get("allowedScopes") ?? "",
    skillLinks: formData.get("skillLinks") ?? "[]",
  });
}

function toAgent(
  input: AgentDefinitionInput,
  identity: Pick<Agent, "id" | "ownerId" | "version" | "archivedAt">,
) {
  return AgentSchema.parse({
    ...identity,
    name: input.name,
    avatar: input.avatar || null,
    description: input.description,
    systemPrompt: input.systemPrompt,
    model: {
      provider: "openai",
      model: input.model,
      temperature: input.temperature,
      maxOutputTokens: input.maxOutputTokens,
    },
    memoryPolicy: {
      allowedScopes: input.allowedScopes,
      budgetPercent: input.memoryBudgetPercent,
    },
    skillLinks: input.skillLinks,
  });
}

export function createAgentMutations(dependencies: AgentMutationDependencies) {
  async function findOwned(idInput: string) {
    const id = IdSchema.safeParse(idInput);
    if (!id.success) return null;
    const ownerId = IdSchema.parse(await dependencies.getOwnerId());
    return dependencies.repository.findById(ownerId, id.data);
  }

  return {
    async create(formData: FormData): Promise<DefinitionActionState> {
      const input = parseFormData(formData);
      if (!input.success) {
        return {
          ok: false,
          fieldErrors: fieldErrors(input.error),
          formError: null,
        };
      }

      const ownerId = IdSchema.parse(await dependencies.getOwnerId());
      const record = toAgent(input.data, {
        id: dependencies.createId(),
        ownerId,
        version: 1,
        archivedAt: null,
      });
      await dependencies.repository.save(record, null);
      return SUCCESS;
    },

    async update(formData: FormData): Promise<DefinitionActionState> {
      const input = parseFormData(formData);
      if (!input.success) {
        return {
          ok: false,
          fieldErrors: fieldErrors(input.error),
          formError: null,
        };
      }
      const source = await findOwned(String(formData.get("id") ?? ""));
      if (!source) return NOT_FOUND;

      await dependencies.repository.save(
        toAgent(input.data, {
          id: source.id,
          ownerId: source.ownerId,
          version: source.version + 1,
          archivedAt: source.archivedAt,
        }),
        source.version,
      );
      return SUCCESS;
    },

    async duplicate(id: string): Promise<DefinitionActionState> {
      const source = await findOwned(id);
      if (!source) return NOT_FOUND;

      const copy = AgentSchema.parse({
        ...source,
        id: dependencies.createId(),
        name: `${source.name} Copy`,
        version: 1,
        archivedAt: null,
      });
      await dependencies.repository.save(copy, null);
      return SUCCESS;
    },

    async archive(id: string): Promise<DefinitionActionState> {
      const source = await findOwned(id);
      if (!source) return NOT_FOUND;

      await dependencies.repository.save(
        AgentSchema.parse({
          ...source,
          version: source.version + 1,
          archivedAt: dependencies.now(),
        }),
        source.version,
      );
      return SUCCESS;
    },

    async restore(id: string): Promise<DefinitionActionState> {
      const source = await findOwned(id);
      if (!source) return NOT_FOUND;

      await dependencies.repository.save(
        AgentSchema.parse({
          ...source,
          version: source.version + 1,
          archivedAt: null,
        }),
        source.version,
      );
      return SUCCESS;
    },
  };
}
