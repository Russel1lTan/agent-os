import {
  IdSchema,
  SkillDefinitionInputSchema,
  SkillSchema,
  type Skill,
  type SkillDefinitionInput,
} from "@agent-os/domain";

import type { SkillDefinitionRepository } from "@/lib/definition-repositories";
import {
  SUCCESS_ACTION_STATE,
  failureState,
  validationState,
  type DefinitionActionState,
} from "../definitions/action-state";

type Dependencies = {
  getOwnerId(): Promise<string>;
  repository: SkillDefinitionRepository;
  createId(): string;
  now(): string;
};

function parse(formData: FormData) {
  return SkillDefinitionInputSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description"),
    instructions: formData.get("instructions"),
    tags: formData.get("tags") ?? "",
  });
}

function toSkill(
  input: SkillDefinitionInput,
  identity: Pick<Skill, "id" | "ownerId" | "version" | "archivedAt">,
) {
  return SkillSchema.parse({ ...identity, ...input });
}

export function createSkillMutations(dependencies: Dependencies) {
  async function findOwned(idInput: string) {
    const id = IdSchema.safeParse(idInput);
    if (!id.success) return null;
    const ownerId = IdSchema.parse(await dependencies.getOwnerId());
    return dependencies.repository.findById(ownerId, id.data);
  }

  async function saveForm(
    formData: FormData,
    source?: Skill,
  ): Promise<DefinitionActionState> {
    const input = parse(formData);
    if (!input.success) return validationState(input.error);
    const ownerId =
      source?.ownerId ?? IdSchema.parse(await dependencies.getOwnerId());
    await dependencies.repository.save(
      toSkill(input.data, {
        id: source?.id ?? dependencies.createId(),
        ownerId,
        version: source ? source.version + 1 : 1,
        archivedAt: source?.archivedAt ?? null,
      }),
      source?.version ?? null,
    );
    return SUCCESS_ACTION_STATE;
  }

  return {
    create: (formData: FormData) => saveForm(formData),
    async update(formData: FormData) {
      const source = await findOwned(String(formData.get("id") ?? ""));
      return source
        ? saveForm(formData, source)
        : failureState("Skill not found");
    },
    async duplicate(id: string) {
      const source = await findOwned(id);
      if (!source) return failureState("Skill not found");
      await dependencies.repository.save(
        SkillSchema.parse({
          ...source,
          id: dependencies.createId(),
          name: `${source.name} Copy`,
          version: 1,
          archivedAt: null,
        }),
        null,
      );
      return SUCCESS_ACTION_STATE;
    },
    async archive(id: string) {
      const source = await findOwned(id);
      if (!source) return failureState("Skill not found");
      await dependencies.repository.save(
        SkillSchema.parse({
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
      if (!source) return failureState("Skill not found");
      await dependencies.repository.save(
        SkillSchema.parse({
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
